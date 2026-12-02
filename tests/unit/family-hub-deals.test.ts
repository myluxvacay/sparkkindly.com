// @vitest-environment node
// Family Hub Phase 2.10 — partner commerce: the Deals Search API, the agent
// deal-hunting loop, the admin review gate, the grocery shelf data and
// celebration gift cards. The invariants under test:
//  - serving paths return LIVE, in-window offers only — a pending candidate is
//    invisible to search until an admin approves it;
//  - uncovered items are aggregate-only (item text + count, never a circle or
//    family identifier) and capped at 5;
//  - a rejected candidate's source is refused on resubmission;
//  - agent roles are enforced (reader cannot submit, submitter cannot read,
//    content keys get nothing);
//  - gift ideas reach a guest page only through the host's switch;
//  - no deals data path reaches the kid view (source scan of its modules).
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { newTestDb } from '../helpers/test-db';
import { signUp } from '@/lib/accounts/signup';
import { createCircle, createEvent } from '@/lib/family-hub/repo';
import { addGroceryItem } from '@/lib/family-hub/loops';
import { getCelebration, guestEventView, issueInvite, setShowGiftIdeas } from '@/lib/family-hub/celebrations';
import {
  createGiftCard, createPartnerOffer, dealsForItems, getDealSettings, giftCards, listPendingOffers,
  normaliseTerm, reviewOffer, searchDeals, setDealSettings, submitCandidate, termsMatch, uncoveredItems,
} from '@/lib/family-hub/deals';
import { dealsCandidateApi, dealsGiftCardsApi, dealsSearchApi, dealsUncoveredApi } from '@/lib/family-hub/deals-api';
import { knownZip, zipDistanceMiles } from '@/lib/family-hub/zip';
import { createAgent } from '@/lib/agents/admin';
import { agentRoute } from '@/lib/agents/http';
import { createLimiter } from '@/lib/agents/rate-limit';
import { runAction } from '@/lib/admin/actions';

type TestDb = Awaited<ReturnType<typeof newTestDb>>;
let db: TestDb;
const NOW = new Date('2026-12-02T12:00:00Z'); // a Wednesday
const TODAY = '2026-12-02';
let n = 0;

beforeAll(async () => {
  vi.stubEnv('ACCOUNTS_ENABLED', 'true');
  db = await newTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

async function adult(): Promise<{ id: string; email: string }> {
  const email = `deals${n++}@example.test`;
  const r = await signUp(db, { email, dateOfBirth: '1990-05-05' }, NOW);
  if (r.status !== 'created') throw new Error('sign-up failed');
  return { id: r.accountId, email };
}

async function family(): Promise<{ parent: { id: string; email: string }; circleId: string }> {
  const parent = await adult();
  const c = await createCircle(db, parent.id, 'The Deals Family', 'America/New_York');
  if (typeof c !== 'object' || c === null) throw new Error('circle failed');
  return { parent, circleId: c.id };
}

// A live partner offer near Mechanicsburg (17055) unless overridden.
const offer = (over: Record<string, unknown> = {}) => ({
  partner: 'Giant Food Stores',
  storeLabel: 'Carlisle Pike',
  storeZip: '17050',
  itemKeywords: ['apples'],
  rate: '$1 off a 3 lb bag',
  ...over,
});

describe('zip distances', () => {
  it('knows real ZIPs, rejects unknown and malformed ones, and measures distance', () => {
    expect(knownZip('17055')).toBe(true);
    expect(knownZip('00000')).toBe(false);
    expect(knownZip('1705')).toBe(false);
    expect(zipDistanceMiles('17055', '17055')).toBe(0);
    expect(zipDistanceMiles('17055', '17050')).toBe(2.6);
    expect(zipDistanceMiles('17055', '10001')).toBeGreaterThan(100);
    expect(zipDistanceMiles('17055', '00000')).toBeNull();
  });
});

describe('keyword matching', () => {
  it('is case-insensitive, singular/plural tolerant, and containment-based', () => {
    expect(termsMatch('apple', 'Apples')).toBe(true);
    expect(termsMatch('Gala apples', 'apples')).toBe(true);
    expect(termsMatch('apple', 'apple sauce')).toBe(true);
    expect(termsMatch('berries', 'Berry')).toBe(true);
    expect(termsMatch('eggs', 'egg')).toBe(true);
    expect(termsMatch('pineapple', 'apple')).toBe(false);
    expect(termsMatch('milk', 'oat milk')).toBe(true);
    expect(normaliseTerm('  Gala   APPLES ')).toBe('gala apple');
  });
});

describe('deal search', () => {
  it('ranks by distance and cuts off at the radius', async () => {
    await createPartnerOffer(db, 'admin@test', offer({ storeZip: '17013', rate: 'far deal' })); // 11.1 mi
    await createPartnerOffer(db, 'admin@test', offer({ storeZip: '17050', rate: 'nearest deal' })); // 2.6 mi
    await createPartnerOffer(db, 'admin@test', offer({ storeZip: '17011', rate: 'middle deal' })); // 5.5 mi
    await createPartnerOffer(db, 'admin@test', offer({ storeZip: '10001', rate: 'nyc deal' }));
    const r = await searchDeals(db, { item: 'apples', zip: '17055', radius: 10 }, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.results.map((d) => d.offer)).toEqual(['nearest deal', 'middle deal']);
    expect(r.results[0].distanceMiles).toBe(2.6);
    expect(r.results[0].partner).toBe('Giant Food Stores — Carlisle Pike');
    expect(r.results[0].source).toBe('partner');
    const wider = await searchDeals(db, { item: 'apples', zip: '17055', radius: 12 }, NOW);
    expect(wider.ok && wider.results.map((d) => d.offer)).toEqual(['nearest deal', 'middle deal', 'far deal']);
  });

  it('excludes expired and not-yet-started offers; no-expiry offers serve', async () => {
    await createPartnerOffer(db, 'admin@test', offer({ itemKeywords: ['pears'], rate: 'expired', expiresOn: '2026-12-01' }));
    await createPartnerOffer(db, 'admin@test', offer({ itemKeywords: ['pears'], rate: 'future', startsOn: '2026-12-03' }));
    await createPartnerOffer(db, 'admin@test', offer({ itemKeywords: ['pears'], rate: 'ends today', expiresOn: TODAY }));
    await createPartnerOffer(db, 'admin@test', offer({ itemKeywords: ['pears'], rate: 'open ended' }));
    const r = await searchDeals(db, { item: 'pears', zip: '17055', radius: 10 }, NOW);
    expect(r.ok && r.results.map((d) => d.offer).sort()).toEqual(['ends today', 'open ended']);
  });

  it('answers unknown_zip for a ZIP outside the table and invalid for a malformed one', async () => {
    expect(await searchDeals(db, { item: 'apples', zip: '00000' }, NOW)).toEqual({ ok: false, error: 'unknown_zip' });
    expect(await searchDeals(db, { item: 'apples', zip: '1705' }, NOW)).toEqual({ ok: false, error: 'invalid' });
    const api = await dealsSearchApi(db, new URLSearchParams('item=apples&zip=00000'));
    expect(api.status).toBe(400);
    expect((api.json as { error: string }).error).toBe('unknown_zip');
  });
});

describe('the review gate', () => {
  const candidate = (over: Record<string, unknown> = {}) => ({
    item: 'bananas',
    partner: 'Aldi',
    rate: '10c off per lb',
    storeZip: '17050',
    sourceUrl: 'https://example.test/aldi-bananas',
    couponCode: 'BANANA10',
    ...over,
  });

  it('a candidate is pending and invisible to search until approved', async () => {
    const sub = await submitCandidate(db, 'hunter', candidate());
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;
    const before = await searchDeals(db, { item: 'bananas', zip: '17055', radius: 10 }, NOW);
    expect(before.ok && before.results).toEqual([]);
    expect((await listPendingOffers(db)).map((o) => o.id)).toContain(sub.offerId);
    expect(await reviewOffer(db, sub.offerId, 'admin@test', 'live', NOW)).toBe(true);
    const after = await searchDeals(db, { item: 'bananas', zip: '17055', radius: 10 }, NOW);
    expect(after.ok && after.results.map((d) => d.offer)).toEqual(['10c off per lb']);
    expect(after.ok && after.results[0].source).toBe('agent');
    expect(after.ok && after.results[0].couponCode).toBe('BANANA10');
    // A settled offer cannot be re-decided.
    expect(await reviewOffer(db, sub.offerId, 'admin@test', 'rejected', NOW)).toBe(false);
  });

  it('validates candidates: source required and https, a code or a coupon image, a known store ZIP', async () => {
    expect(await submitCandidate(db, 'hunter', candidate({ sourceUrl: undefined }))).toEqual({ ok: false, error: 'invalid' });
    expect(await submitCandidate(db, 'hunter', candidate({ sourceUrl: 'http://example.test/x' }))).toEqual({ ok: false, error: 'invalid' });
    expect(await submitCandidate(db, 'hunter', candidate({ couponCode: undefined, sourceUrl: 'https://example.test/no-code' }))).toEqual({ ok: false, error: 'invalid' });
    expect(await submitCandidate(db, 'hunter', candidate({ couponCode: undefined, couponImageUrl: 'https://example.test/c.png', sourceUrl: 'https://example.test/img-only' })).then((r) => r.ok)).toBe(true);
    expect(await submitCandidate(db, 'hunter', candidate({ storeZip: '00000', sourceUrl: 'https://example.test/bad-zip' }))).toEqual({ ok: false, error: 'invalid' });
    expect(await submitCandidate(db, 'hunter', 'not an object')).toEqual({ ok: false, error: 'invalid' });
  });

  it('refuses a duplicate, and refuses a rejected deal forever', async () => {
    const first = await submitCandidate(db, 'hunter', candidate({ item: 'coffee', sourceUrl: 'https://example.test/coffee' }));
    expect(first.ok).toBe(true);
    expect(await submitCandidate(db, 'hunter', candidate({ item: 'coffee', sourceUrl: 'https://example.test/coffee' }))).toEqual({ ok: false, error: 'duplicate' });
    if (!first.ok) return;
    expect(await reviewOffer(db, first.offerId, 'admin@test', 'rejected', NOW)).toBe(true);
    expect(await submitCandidate(db, 'hunter', candidate({ item: 'coffee', sourceUrl: 'https://example.test/coffee' }))).toEqual({ ok: false, error: 'rejected_deal' });
    // The same source for a DIFFERENT item is a different deal and is allowed.
    expect((await submitCandidate(db, 'hunter', candidate({ item: 'tea', sourceUrl: 'https://example.test/coffee' }))).ok).toBe(true);
    // The API shapes the refusal as a 409 with the reason.
    const api = await dealsCandidateApi(db, { id: 1, name: 'hunter', worldId: null, worldSlug: null, role: 'deals-submitter' }, candidate({ item: 'coffee', sourceUrl: 'https://example.test/coffee' }));
    expect(api.status).toBe(409);
    expect((api.json as { error: string }).error).toBe('rejected_deal');
  });
});

describe('uncovered items (the agent loop)', () => {
  it('aggregates demand across circles, caps at 5, and drops covered items', async () => {
    const a = await family();
    const b = await family();
    // 'Quinoa' is the tracked item: no other suite in this file covers it, and
    // it sits on two circles' lists, so its aggregate count is 2.
    for (const [circleId, userId] of [[a.circleId, a.parent.id], [b.circleId, b.parent.id]] as const) {
      await addGroceryItem(db, circleId, userId, { itemText: 'Quinoa' });
    }
    await addGroceryItem(db, a.circleId, a.parent.id, { itemText: 'Eggs' });
    await addGroceryItem(db, a.circleId, a.parent.id, { itemText: 'Milk' });
    await addGroceryItem(db, a.circleId, a.parent.id, { itemText: 'Rice' });
    await addGroceryItem(db, a.circleId, a.parent.id, { itemText: 'Pasta' });
    await addGroceryItem(db, a.circleId, a.parent.id, { itemText: 'Flour' });
    await addGroceryItem(db, a.circleId, a.parent.id, { itemText: 'Sugar' });
    const r = await uncoveredItems(db, { zip: '17055', radius: 10 }, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items.length).toBe(5); // the cap, though 7 items are uncovered
    expect(r.items[0]).toEqual({ item: 'Quinoa', count: 2 });
    // Aggregate-only: the payload carries nothing but item + count.
    for (const item of r.items) expect(Object.keys(item).sort()).toEqual(['count', 'item']);
    expect(JSON.stringify(r)).not.toContain(a.circleId);
    expect(JSON.stringify(r)).not.toContain(b.circleId);
    // Once a live deal covers quinoa nearby, quinoa leaves the list.
    await createPartnerOffer(db, 'admin@test', offer({ itemKeywords: ['quinoa'], rate: 'cover' }));
    const after = await uncoveredItems(db, { zip: '17055', radius: 10 }, NOW);
    expect(after.ok && after.items.map((i) => i.item)).not.toContain('Quinoa');
    // …but that Mechanicsburg deal does not cover New York's list.
    const nyc = await uncoveredItems(db, { zip: '10001', radius: 10 }, NOW);
    expect(nyc.ok && nyc.items.map((i) => i.item)).toContain('Quinoa');
    const api = await dealsUncoveredApi(db, new URLSearchParams('zip=17055&radius=10'));
    expect(api.status).toBe(200);
    expect((api.json as { items: unknown[] }).items.length).toBeLessThanOrEqual(5);
  });
});

describe('agent roles', () => {
  it('deals keys are world-less, and each role reaches only its own routes', async () => {
    await expect(createAgent(db, 'bad-deals', 'play', 'deals-reader')).rejects.toThrow();
    const reader = await createAgent(db, 'deals-reader-1', null, 'deals-reader');
    const submitter = await createAgent(db, 'deals-submitter-1', null, 'deals-submitter');
    const content = await createAgent(db, 'deals-content-1', null, 'content');
    const limiter = () => createLimiter({ perMinute: 60 });
    const req = (key: string) => new Request('https://example.test/api/deals/', { headers: { 'x-agent-key': key } });
    const search = (key: string) =>
      agentRoute(req(key), async () => dealsSearchApi(db, new URLSearchParams('item=apples&zip=17055')), { db, limiter: limiter(), role: 'deals-reader' });
    const submit = (key: string) =>
      agentRoute(
        req(key),
        async (agent) =>
          dealsCandidateApi(db, agent, {
            item: 'lemons', partner: 'Aldi', rate: '2 for 1', storeZip: '17050',
            sourceUrl: 'https://example.test/lemons', couponCode: 'LEMON2',
          }),
        { db, limiter: limiter(), role: 'deals-submitter' },
      );
    expect((await search(reader.key)).status).toBe(200);
    expect((await search(submitter.key)).status).toBe(403);
    expect((await search(content.key)).status).toBe(403);
    expect((await submit(submitter.key)).status).toBe(201);
    expect((await submit(reader.key)).status).toBe(403);
    expect((await submit(content.key)).status).toBe(403);
    expect((await search('skagt_00000000_' + '0'.repeat(48))).status).toBe(401);
  });
});

describe('admin actions', () => {
  const form = (fields: Record<string, string | string[]>) => {
    const f = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
    return f;
  };

  it('stocks a partner offer live, adds a gift card, and decides the queue', async () => {
    const created = await runAction(db, { email: 'admin@test' }, 'deal.offer_create', form({
      partner: 'Weis Markets', store_label: '', store_zip: '17055', keywords: 'oats, oat milk',
      rate: '50c off', price_note: '', image_url: '', coupon_code: '', coupon_image_url: '', source_url: '', starts_on: '', expires_on: '',
    }), NOW);
    expect(created.ok).toBe(true);
    const found = await searchDeals(db, { item: 'oats', zip: '17055', radius: 10 }, NOW);
    expect(found.ok && found.results.map((d) => d.offer)).toEqual(['50c off']);

    const card = await runAction(db, { email: 'admin@test' }, 'deal.giftcard_create', form({
      partner: 'Blooms & Books', card_name: 'Gift card', denominations: '$10 · $25', purchase_url: 'https://example.test/cards',
      occasions: ['birthday'], store_zip: '', expires_on: '',
    }), NOW);
    expect(card.ok).toBe(true);

    const sub = await submitCandidate(db, 'hunter', {
      item: 'honey', partner: 'Farm Stand', rate: '$2 off a jar', storeZip: '17050',
      sourceUrl: 'https://example.test/honey', couponImageUrl: 'https://example.test/honey.png',
    });
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;
    const decided = await runAction(db, { email: 'admin@test' }, 'deal.approve', form({ id: sub.offerId }), NOW);
    expect(decided.ok).toBe(true);
    const honey = await searchDeals(db, { item: 'honey', zip: '17055', radius: 10 }, NOW);
    expect(honey.ok && honey.results).toHaveLength(1);
    const again = await runAction(db, { email: 'admin@test' }, 'deal.reject', form({ id: sub.offerId }), NOW);
    expect(again.ok).toBe(false); // already settled — no re-deciding
  });
});

describe('gift cards', () => {
  it('matches occasion (general always), local first, and skips expired or inactive cards', async () => {
    await createGiftCard(db, { partner: 'Far Toys', cardName: 'Toy card', purchaseUrl: 'https://example.test/far', occasionTags: ['birthday'], storeZip: '90210' });
    await createGiftCard(db, { partner: 'Near Toys', cardName: 'Toy card', purchaseUrl: 'https://example.test/near', occasionTags: ['birthday'], storeZip: '17050' });
    await createGiftCard(db, { partner: 'Anywhere', cardName: 'Any card', purchaseUrl: 'https://example.test/any', occasionTags: ['general'] });
    await createGiftCard(db, { partner: 'Grad Gifts', cardName: 'Grad card', purchaseUrl: 'https://example.test/grad', occasionTags: ['graduation'] });
    await createGiftCard(db, { partner: 'Old Toys', cardName: 'Expired card', purchaseUrl: 'https://example.test/old', occasionTags: ['birthday'], expiresOn: '2026-12-01' });
    const dead = await createGiftCard(db, { partner: 'Dead Toys', cardName: 'Off card', purchaseUrl: 'https://example.test/off', occasionTags: ['birthday'] });
    await db.query('UPDATE hub_partner_gift_cards SET active = false WHERE id = $1', [dead]);
    const cards = await giftCards(db, { occasion: 'birthday', zip: '17055' }, NOW);
    const partners = cards?.map((c) => c.partner) ?? [];
    // Local (same ZIP area) first, then the rest; expired, inactive and
    // other-occasion cards never appear. (Other suites share this database, so
    // assert on this suite's own cards and their relative order.)
    expect(partners.indexOf('Near Toys')).toBeLessThan(partners.indexOf('Far Toys'));
    expect(partners).toContain('Anywhere'); // 'general' matches every occasion
    expect(partners).not.toContain('Old Toys'); // expired
    expect(partners).not.toContain('Dead Toys'); // inactive
    expect(partners).not.toContain('Grad Gifts'); // graduation only
    const grads = await giftCards(db, { occasion: 'graduation' }, NOW);
    const gradPartners = grads?.map((c) => c.partner) ?? [];
    expect(gradPartners).toContain('Grad Gifts');
    expect(gradPartners).toContain('Anywhere');
    expect(gradPartners).not.toContain('Near Toys'); // birthday only
    expect(await giftCards(db, { occasion: 'bogus' }, NOW)).toBeNull();
    const api = await dealsGiftCardsApi(db, new URLSearchParams('occasion=bogus'));
    expect(api.status).toBe(400);
  });
});

describe('circle deal settings + the shelf data', () => {
  it('round-trips, validates, clears, and stays member-scoped', async () => {
    const { parent, circleId } = await family();
    const stranger = await adult();
    expect(await getDealSettings(db, circleId, stranger.id)).toBeNull();
    expect(await setDealSettings(db, circleId, stranger.id, { homeZip: '17055' })).toBeNull();
    expect(await setDealSettings(db, circleId, parent.id, { homeZip: '00000' })).toBe('invalid');
    expect(await setDealSettings(db, circleId, parent.id, { homeZip: '17055', radiusMiles: 25 })).toBe('ok');
    expect(await getDealSettings(db, circleId, parent.id)).toEqual({ homeZip: '17055', radiusMiles: 25 });
    expect(await setDealSettings(db, circleId, parent.id, { radiusMiles: 99 })).toBe('invalid');
    expect(await setDealSettings(db, circleId, parent.id, { homeZip: '' })).toBe('ok');
    expect((await getDealSettings(db, circleId, parent.id))?.homeZip).toBeNull();
  });

  it('dealsForItems ranks per item and returns empty lists where no deal exists', async () => {
    await createPartnerOffer(db, 'admin@test', offer({ itemKeywords: ['yogurt'], rate: 'yogurt deal' }));
    const map = await dealsForItems(db, '17055', 10, ['Yogurt', 'Caviar'], NOW);
    expect(map.get('Yogurt')?.map((d) => d.offer)).toEqual(['yogurt deal']);
    expect(map.get('Caviar')).toEqual([]);
  });
});

describe('gift ideas on celebrations', () => {
  const celebInput = (over: Record<string, unknown> = {}) => ({
    title: "Maya's 7th birthday",
    startsAt: new Date('2026-12-20T15:00:00Z'),
    endsAt: new Date('2026-12-20T18:00:00Z'),
    recurrence: null,
    recurrenceUntil: null,
    location: 'The garden',
    notes: 'PRIVATE',
    isRun: false,
    driverUserId: null,
    memberIds: [],
    kidIds: [],
    celebrationType: 'birthday',
    guestNote: 'Join us for cake!',
    autoRemind: false,
    ...over,
  });

  it('the guest view carries the flag only; the host switch flips it; strangers cannot', async () => {
    const host = await adult();
    const stranger = await adult();
    const circle = await createCircle(db, host.id, 'Gift Family', 'UTC');
    if (typeof circle !== 'object' || circle === null) throw new Error('circle failed');
    const ev = await createEvent(db, circle.id, host.id, celebInput());
    if (typeof ev !== 'object' || ev === null) throw new Error('event failed');
    const inv = await issueInvite(db, circle.id, host.id, ev.id, false);
    const before = await guestEventView(db, inv!.token, NOW);
    expect(before?.showGiftIdeas).toBe(false);
    expect((await getCelebration(db, circle.id, host.id, ev.id))?.showGiftIdeas).toBe(false);
    expect(await setShowGiftIdeas(db, circle.id, stranger.id, ev.id, true)).toBe(false);
    expect(await setShowGiftIdeas(db, circle.id, host.id, ev.id, true)).toBe(true);
    const after = await guestEventView(db, inv!.token, NOW);
    expect(after?.showGiftIdeas).toBe(true);
    expect(JSON.stringify(after)).not.toContain('PRIVATE');
  });
});

describe('kid-view isolation', () => {
  it('no kid-view module imports the deals layer or touches partner tables', () => {
    const kidModules = [
      'app/family/[circleId]/kid/[kidProfileId]/page.tsx',
      'app/family/[circleId]/kid/[kidProfileId]/act/route.ts',
      'app/family/[circleId]/kid/[kidProfileId]/enter/route.ts',
      'lib/family-hub/kid-session.ts',
      'lib/family-hub/web-kid.ts',
    ];
    for (const path of kidModules) {
      const src = readFileSync(path, 'utf8');
      expect(src, path).not.toContain('family-hub/deals');
      expect(src, path).not.toContain('hub_partner');
    }
    // The guest component renders its gift block only under the host's flag.
    const rsvp = readFileSync('components/family-hub/RsvpPage.tsx', 'utf8');
    expect(rsvp).toContain('view.showGiftIdeas && giftCards');
  });
});
