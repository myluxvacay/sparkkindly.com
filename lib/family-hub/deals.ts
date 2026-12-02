// Family Hub Phase 2.10 — partner commerce data layer: the Deals Search API's
// engine (files/deals-search-api-spec-2026-12-02.md), the agent deal-hunting
// loop, the admin review queue, the grocery shelf and celebration gift cards.
//
// The gates that matter, all enforced HERE so every consumer inherits them:
//  - Serving (searchDeals / dealsForItems / giftCards) returns LIVE, in-window
//    offers only. Agent candidates are born 'pending' and are invisible to
//    every serving path until an admin approves them in /admin/deals/.
//  - uncoveredItems reports AGGREGATE grocery demand: item text + a count of
//    lists it sits on. No circle id, account id or family identifier is ever
//    selected, let alone returned.
//  - Locations are ZIP codes only — the searcher's ZIP is a parameter, never
//    stored against a query; distances come from the bundled centroid table
//    (lib/family-hub/zip.ts), never from a geocoding service.
// Nothing in this module is imported by the kid view: deals are an adult
// surface (the grocery page, the host pages, the admin, the agent API).
import type { Db, Queryable } from '@/lib/db';
import { distanceMiles, isZip, knownZip, zipCentroid } from './zip';

export type DealSource = 'partner' | 'agent' | 'network';
export type OfferStatus = 'pending' | 'live' | 'rejected';
export type Occasion = 'birthday' | 'graduation' | 'thank_you' | 'general';
export const OCCASIONS: readonly Occasion[] = ['birthday', 'graduation', 'thank_you', 'general'];
export const isOccasion = (v: unknown): v is Occasion => typeof v === 'string' && (OCCASIONS as readonly string[]).includes(v);

// A celebration kind picks its gift-card shelf: birthdays and graduations have
// their own tags; parties and everything else draw on 'general' (and every
// search also returns 'general' cards — see giftCards).
export const occasionForCelebration = (celebrationType: string): Occasion =>
  celebrationType === 'birthday' ? 'birthday' : celebrationType === 'graduation' ? 'graduation' : 'general';

export type Deal = {
  offerId: string;
  partner: string; // display name: "Partner — Store label" (store label omitted when unset)
  partnerName: string;
  storeLabel: string | null;
  offer: string; // the rate text ("$1 off a 3 lb bag")
  priceNote: string | null;
  imageUrl: string | null;
  couponCode: string | null;
  couponImageUrl: string | null;
  storeZip: string;
  distanceMiles: number;
  expires: string | null; // YYYY-MM-DD
  source: DealSource;
};

export type GiftCard = {
  cardId: string;
  partner: string;
  cardName: string;
  denominations: string | null;
  purchaseUrl: string;
  storeZip: string | null;
  expires: string | null;
  occasions: string[];
};

// ---------- matching ----------

// One token, singularised conservatively: berries→berry, glasses→glass,
// apples→apple, eggs→egg. Words ending in -ss/-us are left alone (glass,
// hummus), as are short words.
function singular(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (/(?:ses|xes|zes|ches|shes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us')) return token.slice(0, -1);
  return token;
}

export function normaliseTerm(v: string): string {
  return v
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(singular)
    .join(' ');
}

// Does an offer keyword cover a searched item? Token-subset containment in
// both directions on the normalised forms: "apple" covers "gala apples" and
// "apples" covers "apple sauce", but "apple" does NOT cover "pineapple"
// (different token, not a subset).
export function termsMatch(item: string, keyword: string): boolean {
  const a = normaliseTerm(item);
  const b = normaliseTerm(keyword);
  if (!a || !b) return false;
  if (a === b) return true;
  const at = new Set(a.split(' '));
  const bt = new Set(b.split(' '));
  const subset = (small: Set<string>, big: Set<string>) => [...small].every((t) => big.has(t));
  return subset(at, bt) || subset(bt, at);
}

// ---------- rows ----------

type OfferRow = {
  id: string;
  partner_name: string;
  store_label: string | null;
  store_zip: string;
  item_keywords: string[];
  rate: string;
  price_note: string | null;
  image_url: string | null;
  coupon_code: string | null;
  coupon_image_url: string | null;
  source_url: string | null;
  source: DealSource;
  status: OfferStatus;
  starts_on: string | Date | null;
  expires_on: string | Date | null;
  created_by: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
};

const dateStr = (v: string | Date | null): string | null => {
  if (v === null) return null;
  return typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10);
};

const OFFER_COLS = `id, partner_name, store_label, store_zip, item_keywords, rate, price_note, image_url,
  coupon_code, coupon_image_url, source_url, source, status, starts_on, expires_on, created_by, reviewed_by,
  reviewed_at, created_at`;

// The ONLY offer query any serving path may use: live and in window today.
async function liveOffers(db: Queryable, today: string): Promise<OfferRow[]> {
  const r = await db.query<OfferRow>(
    `SELECT ${OFFER_COLS} FROM hub_partner_offers
     WHERE status = 'live' AND (starts_on IS NULL OR starts_on <= $1::date) AND (expires_on IS NULL OR expires_on >= $1::date)`,
    [today],
  );
  return r.rows;
}

function rankOffers(offers: OfferRow[], item: string, centreZip: string, radius: number): Deal[] {
  const centre = zipCentroid(centreZip);
  if (!centre) return [];
  const out: Deal[] = [];
  for (const o of offers) {
    if (!o.item_keywords.some((kw) => termsMatch(item, kw))) continue;
    const store = zipCentroid(o.store_zip);
    if (!store) continue; // a store ZIP outside the centroid table can never be ranked — skip, never guess
    const d = distanceMiles(centre, store);
    if (d > radius) continue;
    out.push({
      offerId: o.id,
      partner: o.store_label ? `${o.partner_name} — ${o.store_label}` : o.partner_name,
      partnerName: o.partner_name,
      storeLabel: o.store_label,
      offer: o.rate,
      priceNote: o.price_note,
      imageUrl: o.image_url,
      couponCode: o.coupon_code,
      couponImageUrl: o.coupon_image_url,
      storeZip: o.store_zip,
      distanceMiles: d,
      expires: dateStr(o.expires_on),
      source: o.source,
    });
  }
  // Closest first; ties go to the soonest expiry (use it before it lapses),
  // no-expiry last, then partner name so the order is stable.
  return out.sort(
    (a, b) =>
      a.distanceMiles - b.distanceMiles ||
      (a.expires ?? '9999-12-31').localeCompare(b.expires ?? '9999-12-31') ||
      a.partner.localeCompare(b.partner),
  );
}

const clampRadius = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return 10;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 1 && n <= 50 ? Math.floor(n) : null;
};
const clampLimit = (v: unknown, fallback: number, max: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : fallback;
};

export type SearchInput = { item?: unknown; zip?: unknown; radius?: unknown; limit?: unknown };
export type SearchResult =
  | { ok: true; item: string; zip: string; radius: number; results: Deal[] }
  | { ok: false; error: 'invalid' | 'unknown_zip' };

// GET /api/deals/search and the grocery shelf share this one function, so the
// two can never drift (the spec's API-first rule).
export async function searchDeals(db: Queryable, input: SearchInput, now: Date = new Date()): Promise<SearchResult> {
  const item = typeof input.item === 'string' ? input.item.trim() : '';
  if (!item || item.length > 80) return { ok: false, error: 'invalid' };
  if (!isZip(input.zip)) return { ok: false, error: 'invalid' };
  if (!knownZip(input.zip)) return { ok: false, error: 'unknown_zip' };
  const radius = clampRadius(input.radius);
  if (radius === null) return { ok: false, error: 'invalid' };
  const limit = clampLimit(input.limit, 10, 25);
  const offers = await liveOffers(db, now.toISOString().slice(0, 10));
  return { ok: true, item, zip: input.zip, radius, results: rankOffers(offers, item, input.zip, radius).slice(0, limit) };
}

// The grocery shelf: ranked deals for each of a circle's open items, from one
// offers fetch. Keys of the returned map are the item texts as passed in.
export async function dealsForItems(
  db: Queryable,
  zip: string,
  radius: number,
  items: string[],
  now: Date = new Date(),
): Promise<Map<string, Deal[]>> {
  const out = new Map<string, Deal[]>();
  if (!knownZip(zip) || items.length === 0) return out;
  const offers = await liveOffers(db, now.toISOString().slice(0, 10));
  for (const item of items) out.set(item, rankOffers(offers, item, zip, radius));
  return out;
}

// ---------- the agent deal-hunting loop ----------

export type UncoveredResult =
  | { ok: true; zip: string; radius: number; items: { item: string; count: number }[] }
  | { ok: false; error: 'invalid' | 'unknown_zip' };

// GET /api/deals/uncovered: the shopping items with no live deal covering this
// area, most-wanted first, AT MOST 5 per call (the owner's cap — the agent
// works in batches of five). Demand is aggregated across every circle's OPEN
// grocery items; the query selects item text only, and this function returns
// text + count, so no circle or family identifier can leak through it.
export async function uncoveredItems(db: Queryable, input: SearchInput, now: Date = new Date()): Promise<UncoveredResult> {
  if (!isZip(input.zip)) return { ok: false, error: 'invalid' };
  if (!knownZip(input.zip)) return { ok: false, error: 'unknown_zip' };
  const radius = clampRadius(input.radius);
  if (radius === null) return { ok: false, error: 'invalid' };
  const limit = Math.min(clampLimit(input.limit, 5, 5), 5);
  const rows = await db.query<{ item_text: string }>('SELECT item_text FROM hub_grocery_items WHERE checked = false');
  const demand = new Map<string, { count: number; forms: Map<string, number> }>();
  for (const { item_text } of rows.rows) {
    const norm = normaliseTerm(item_text);
    if (!norm) continue;
    const entry = demand.get(norm) ?? { count: 0, forms: new Map<string, number>() };
    entry.count += 1;
    const display = item_text.trim().replace(/\s+/g, ' ');
    entry.forms.set(display, (entry.forms.get(display) ?? 0) + 1);
    demand.set(norm, entry);
  }
  const offers = await liveOffers(db, now.toISOString().slice(0, 10));
  const centre = zipCentroid(input.zip)!;
  const inRadius = offers.filter((o) => {
    const store = zipCentroid(o.store_zip);
    return store !== null && distanceMiles(centre, store) <= radius;
  });
  const items = [...demand.entries()]
    .filter(([norm]) => !inRadius.some((o) => o.item_keywords.some((kw) => normaliseTerm(kw) === norm || termsMatch(norm, kw))))
    .map(([, e]) => ({
      item: [...e.forms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
      count: e.count,
    }))
    .sort((a, b) => b.count - a.count || a.item.localeCompare(b.item))
    .slice(0, limit);
  return { ok: true, zip: input.zip, radius, items };
}

// ---------- candidates (agent submissions) ----------

const httpsUrl = (v: unknown, max = 1000): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > max) return null;
  try {
    return new URL(s).protocol === 'https:' ? s : null;
  } catch {
    return null;
  }
};
const optHttpsUrl = (v: unknown): string | null | 'bad' => {
  if (v === undefined || v === null || v === '') return null;
  return httpsUrl(v) ?? 'bad';
};
const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/\s+/g, ' ');
  return s.length >= 1 && s.length <= max ? s : null;
};
const optText = (v: unknown, max: number): string | null | 'bad' => {
  if (v === undefined || v === null || v === '') return null;
  const s = cleanText(v, max);
  return s ?? 'bad';
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const optDate = (v: unknown): string | null | 'bad' => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return 'bad';
  return v;
};

export type OfferFields = {
  partnerName: string;
  storeLabel: string | null;
  storeZip: string;
  itemKeywords: string[];
  rate: string;
  priceNote: string | null;
  imageUrl: string | null;
  couponCode: string | null;
  couponImageUrl: string | null;
  sourceUrl: string | null;
  startsOn: string | null;
  expiresOn: string | null;
};

// Shared field validation for the candidate endpoint and the admin partner
// form. `agent` submissions additionally REQUIRE a source URL (the verifier's
// trail) and at least one of a coupon code / coupon image (the spec's rule).
export function validateOfferFields(input: Record<string, unknown>, agent: boolean): OfferFields | null {
  const partnerName = cleanText(input.partner ?? input.partnerName, 120);
  const rate = cleanText(input.rate, 200);
  const storeZip = typeof input.storeZip === 'string' ? input.storeZip.trim() : '';
  if (!partnerName || !rate || !knownZip(storeZip)) return null;
  const rawKeywords = Array.isArray(input.itemKeywords)
    ? input.itemKeywords
    : typeof input.item === 'string'
      ? [input.item]
      : [];
  const itemKeywords = rawKeywords.map((k) => cleanText(k, 80)).filter((k): k is string => k !== null);
  if (itemKeywords.length < 1 || itemKeywords.length > 12) return null;
  const storeLabel = optText(input.storeLabel, 120);
  const priceNote = optText(input.priceNote, 200);
  const couponCode = optText(input.couponCode, 80);
  const imageUrl = optHttpsUrl(input.imageUrl);
  const couponImageUrl = optHttpsUrl(input.couponImageUrl);
  const sourceUrl = agent ? httpsUrl(input.sourceUrl) : optHttpsUrl(input.sourceUrl);
  const startsOn = optDate(input.startsOn ?? input.starts);
  const expiresOn = optDate(input.expiresOn ?? input.expires);
  if (storeLabel === 'bad' || priceNote === 'bad' || couponCode === 'bad') return null;
  if (imageUrl === 'bad' || couponImageUrl === 'bad' || sourceUrl === 'bad') return null;
  if (agent && !sourceUrl) return null; // an agent find without its source trail is unverifiable
  if (startsOn === 'bad' || expiresOn === 'bad') return null;
  if (startsOn && expiresOn && expiresOn < startsOn) return null;
  if (agent && !couponCode && !couponImageUrl) return null;
  return {
    partnerName,
    storeLabel: storeLabel ?? null,
    storeZip,
    itemKeywords,
    rate,
    priceNote: priceNote ?? null,
    imageUrl: imageUrl ?? null,
    couponCode: couponCode ?? null,
    couponImageUrl: couponImageUrl ?? null,
    sourceUrl: sourceUrl ?? null,
    startsOn: startsOn ?? null,
    expiresOn: expiresOn ?? null,
  };
}

async function insertOffer(db: Queryable, f: OfferFields, source: DealSource, status: OfferStatus, createdBy: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO hub_partner_offers (partner_name, store_label, store_zip, item_keywords, rate, price_note,
       image_url, coupon_code, coupon_image_url, source_url, source, status, starts_on, expires_on, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
    [
      f.partnerName, f.storeLabel, f.storeZip, f.itemKeywords, f.rate, f.priceNote, f.imageUrl, f.couponCode,
      f.couponImageUrl, f.sourceUrl, source, status, f.startsOn, f.expiresOn, createdBy,
    ],
  );
  return r.rows[0].id;
}

export type CandidateResult =
  | { ok: true; offerId: string }
  | { ok: false; error: 'invalid' | 'duplicate' | 'rejected_deal' };

// POST /api/deals/candidates: an agent's found deal. Born 'pending' — search
// and the shelf cannot see it until an admin approves it. A resubmission of a
// REJECTED source URL for the same item is refused outright (the dead deal is
// not re-found forever), and an exact repeat of a pending/live find is a
// duplicate, not a second row.
export async function submitCandidate(db: Queryable, agentName: string, payload: unknown): Promise<CandidateResult> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'invalid' };
  const f = validateOfferFields(payload as Record<string, unknown>, true);
  if (!f) return { ok: false, error: 'invalid' };
  const sameSource = await db.query<OfferRow>(
    `SELECT ${OFFER_COLS} FROM hub_partner_offers WHERE source_url IS NOT NULL AND lower(source_url) = lower($1)`,
    [f.sourceUrl],
  );
  const overlaps = (o: OfferRow) => o.item_keywords.some((kw) => f.itemKeywords.some((mine) => termsMatch(mine, kw)));
  if (sameSource.rows.some((o) => o.status === 'rejected' && overlaps(o))) return { ok: false, error: 'rejected_deal' };
  if (sameSource.rows.some((o) => o.status !== 'rejected' && overlaps(o))) return { ok: false, error: 'duplicate' };
  const offerId = await insertOffer(db, f, 'agent', 'pending', `agent:${agentName}`);
  return { ok: true, offerId };
}

// ---------- gift cards ----------

export async function giftCards(
  db: Queryable,
  input: { occasion?: unknown; zip?: unknown },
  now: Date = new Date(),
): Promise<GiftCard[] | null> {
  if (!isOccasion(input.occasion)) return null;
  const today = now.toISOString().slice(0, 10);
  const r = await db.query<{
    id: string; partner_name: string; card_name: string; denominations: string | null;
    purchase_url: string; occasion_tags: string[]; store_zip: string | null; expires_on: string | Date | null;
  }>(
    `SELECT id, partner_name, card_name, denominations, purchase_url, occasion_tags, store_zip, expires_on
     FROM hub_partner_gift_cards
     WHERE active = true AND (expires_on IS NULL OR expires_on >= $1::date)
       AND ($2 = ANY(occasion_tags) OR 'general' = ANY(occasion_tags))`,
    [today, input.occasion],
  );
  const prefix = isZip(input.zip) ? input.zip.slice(0, 3) : null;
  const ranked = r.rows.map((c) => ({
    card: {
      cardId: c.id,
      partner: c.partner_name,
      cardName: c.card_name,
      denominations: c.denominations,
      purchaseUrl: c.purchase_url,
      storeZip: c.store_zip,
      expires: dateStr(c.expires_on),
      occasions: c.occasion_tags,
    } satisfies GiftCard,
    local: prefix !== null && c.store_zip !== null && c.store_zip.slice(0, 3) === prefix ? 0 : 1,
  }));
  return ranked
    .sort((a, b) => a.local - b.local || a.card.partner.localeCompare(b.card.partner) || a.card.cardName.localeCompare(b.card.cardName))
    .map((x) => x.card);
}

// ---------- admin: review queue + stocking ----------

export type OfferRecord = {
  id: string;
  partnerName: string;
  storeLabel: string | null;
  storeZip: string;
  itemKeywords: string[];
  rate: string;
  priceNote: string | null;
  imageUrl: string | null;
  couponCode: string | null;
  couponImageUrl: string | null;
  sourceUrl: string | null;
  source: DealSource;
  status: OfferStatus;
  startsOn: string | null;
  expiresOn: string | null;
  createdBy: string | null;
  reviewedBy: string | null;
  createdAt: Date;
};

const toRecord = (o: OfferRow): OfferRecord => ({
  id: o.id,
  partnerName: o.partner_name,
  storeLabel: o.store_label,
  storeZip: o.store_zip,
  itemKeywords: o.item_keywords,
  rate: o.rate,
  priceNote: o.price_note,
  imageUrl: o.image_url,
  couponCode: o.coupon_code,
  couponImageUrl: o.coupon_image_url,
  sourceUrl: o.source_url,
  source: o.source,
  status: o.status,
  startsOn: dateStr(o.starts_on),
  expiresOn: dateStr(o.expires_on),
  createdBy: o.created_by,
  reviewedBy: o.reviewed_by,
  createdAt: o.created_at,
});

export async function listPendingOffers(db: Queryable): Promise<OfferRecord[]> {
  const r = await db.query<OfferRow>(
    `SELECT ${OFFER_COLS} FROM hub_partner_offers WHERE status = 'pending' ORDER BY created_at ASC`,
  );
  return r.rows.map(toRecord);
}

export async function listRecentOffers(db: Queryable, limit = 50): Promise<OfferRecord[]> {
  const r = await db.query<OfferRow>(`SELECT ${OFFER_COLS} FROM hub_partner_offers ORDER BY created_at DESC LIMIT $1`, [limit]);
  return r.rows.map(toRecord);
}

// Approve → live, reject → rejected. Only a pending row can be decided; the
// status guard is in the UPDATE so a double-click or a stale page cannot
// re-decide a settled offer.
export async function reviewOffer(
  db: Queryable,
  id: string,
  reviewer: string,
  decision: 'live' | 'rejected',
  now: Date = new Date(),
): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
  const r = await db.query(
    `UPDATE hub_partner_offers SET status = $2, reviewed_by = $3, reviewed_at = $4 WHERE id = $1 AND status = 'pending'`,
    [id, decision, reviewer, now.toISOString()],
  );
  return (r.rowCount ?? 0) === 1;
}

// The v1 stocking route for partner agreements: born live, source 'partner'.
export async function createPartnerOffer(db: Queryable, createdBy: string, input: Record<string, unknown>): Promise<string | null> {
  const f = validateOfferFields(input, false);
  if (!f) return null;
  return insertOffer(db, f, 'partner', 'live', createdBy);
}

export type GiftCardFields = {
  partnerName: string;
  cardName: string;
  denominations: string | null;
  purchaseUrl: string;
  occasionTags: Occasion[];
  storeZip: string | null;
  expiresOn: string | null;
};

export function validateGiftCardFields(input: Record<string, unknown>): GiftCardFields | null {
  const partnerName = cleanText(input.partner ?? input.partnerName, 120);
  const cardName = cleanText(input.cardName ?? input.card_name, 120);
  const purchaseUrl = httpsUrl(input.purchaseUrl ?? input.purchase_url);
  if (!partnerName || !cardName || !purchaseUrl) return null;
  const rawTags = Array.isArray(input.occasionTags) ? input.occasionTags : Array.isArray(input.occasions) ? input.occasions : [];
  const tags = [...new Set(rawTags.filter(isOccasion))];
  if (tags.length < 1) return null;
  const denominations = optText(input.denominations, 120);
  if (denominations === 'bad') return null;
  const storeZipRaw = typeof input.storeZip === 'string' ? input.storeZip.trim() : '';
  if (storeZipRaw && !isZip(storeZipRaw)) return null;
  const expiresOn = optDate(input.expiresOn ?? input.expires);
  if (expiresOn === 'bad') return null;
  return {
    partnerName,
    cardName,
    denominations: denominations ?? null,
    purchaseUrl,
    occasionTags: tags,
    storeZip: storeZipRaw || null,
    expiresOn: expiresOn ?? null,
  };
}

export async function createGiftCard(db: Queryable, input: Record<string, unknown>): Promise<string | null> {
  const f = validateGiftCardFields(input);
  if (!f) return null;
  const r = await db.query<{ id: string }>(
    `INSERT INTO hub_partner_gift_cards (partner_name, card_name, denominations, purchase_url, occasion_tags, store_zip, expires_on)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [f.partnerName, f.cardName, f.denominations, f.purchaseUrl, f.occasionTags, f.storeZip, f.expiresOn],
  );
  return r.rows[0].id;
}

export async function listGiftCards(db: Queryable): Promise<(GiftCard & { active: boolean })[]> {
  const r = await db.query<{
    id: string; partner_name: string; card_name: string; denominations: string | null;
    purchase_url: string; occasion_tags: string[]; store_zip: string | null; expires_on: string | Date | null; active: boolean;
  }>(
    `SELECT id, partner_name, card_name, denominations, purchase_url, occasion_tags, store_zip, expires_on, active
     FROM hub_partner_gift_cards ORDER BY partner_name, card_name`,
  );
  return r.rows.map((c) => ({
    cardId: c.id,
    partner: c.partner_name,
    cardName: c.card_name,
    denominations: c.denominations,
    purchaseUrl: c.purchase_url,
    storeZip: c.store_zip,
    expires: dateStr(c.expires_on),
    occasions: c.occasion_tags,
    active: c.active,
  }));
}

// ---------- circle deal settings (the shelf's opt-in) ----------

export type DealSettings = { homeZip: string | null; radiusMiles: number };

export async function getDealSettings(db: Queryable, circleId: string, userId: string): Promise<DealSettings | null> {
  const r = await db.query<{ home_zip: string | null; deals_radius_miles: number }>(
    `SELECT c.home_zip, c.deals_radius_miles FROM hub_circles c
     JOIN hub_circle_members m ON m.circle_id = c.id AND m.user_id = $2
     WHERE c.id = $1`,
    [circleId, userId],
  );
  const row = r.rows[0];
  return row ? { homeZip: row.home_zip, radiusMiles: row.deals_radius_miles } : null;
}

export async function setDealSettings(
  db: Db,
  circleId: string,
  userId: string,
  input: { homeZip?: unknown; radiusMiles?: unknown },
): Promise<'ok' | 'invalid' | null> {
  const current = await getDealSettings(db, circleId, userId);
  if (!current) return null;
  let homeZip = current.homeZip;
  if (input.homeZip !== undefined) {
    if (input.homeZip === null || input.homeZip === '') homeZip = null;
    else if (knownZip(input.homeZip)) homeZip = input.homeZip;
    else return 'invalid';
  }
  let radius = current.radiusMiles;
  if (input.radiusMiles !== undefined) {
    const n = typeof input.radiusMiles === 'number' ? input.radiusMiles : Number(input.radiusMiles);
    if (!Number.isFinite(n) || n < 1 || n > 50) return 'invalid';
    radius = Math.floor(n);
  }
  await db.query('UPDATE hub_circles SET home_zip = $2, deals_radius_miles = $3 WHERE id = $1', [circleId, homeZip, radius]);
  return 'ok';
}

// Server-side only (the guest gift-ideas ranking): a circle's home ZIP is
// never exposed to guests — it only orders public partner cards.
export async function circleHomeZip(db: Queryable, circleId: string): Promise<string | null> {
  const r = await db.query<{ home_zip: string | null }>('SELECT home_zip FROM hub_circles WHERE id = $1', [circleId]);
  return r.rows[0]?.home_zip ?? null;
}
