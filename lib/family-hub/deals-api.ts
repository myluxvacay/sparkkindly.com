// The Deals Search API handlers (Phase 2.10; files/deals-search-api-spec-2026-12-02.md).
// Thin HTTP shaping over lib/family-hub/deals.ts: the routes under app/api/deals/
// authenticate via agentRoute with a deals role, and these functions own the
// parameter parsing and the response shapes. Error vocabulary mirrors the
// agent API's: { error: 'invalid_params' | 'unknown_zip' | ... }.
import type { Queryable } from '@/lib/db';
import type { ApiResult } from '@/lib/agents/api';
import type { Agent } from '@/lib/agents/auth';
import { giftCards, searchDeals, submitCandidate, uncoveredItems } from './deals';

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): ApiResult => ({
  status,
  json: { error, ...extra },
});

function libFailure(error: 'invalid' | 'unknown_zip'): ApiResult {
  return error === 'unknown_zip'
    ? fail(400, 'unknown_zip', { message: 'That ZIP code is not in the US ZIP table. Deals are ranked by ZIP, so the search needs a ZIP we know.' })
    : fail(400, 'invalid_params', { message: 'The search needs an item (up to 80 characters), a 5-digit ZIP, and a radius between 1 and 50 miles.' });
}

// GET /api/deals/search?item=&zip=&radius=&limit=  (role: deals-reader)
export async function dealsSearchApi(db: Queryable, params: URLSearchParams): Promise<ApiResult> {
  const r = await searchDeals(db, {
    item: params.get('item') ?? undefined,
    zip: params.get('zip') ?? undefined,
    radius: params.get('radius') ?? undefined,
    limit: params.get('limit') ?? undefined,
  });
  if (!r.ok) return libFailure(r.error);
  return { status: 200, json: { item: r.item, zip: r.zip, radius: r.radius, results: r.results } };
}

// GET /api/deals/uncovered?zip=&radius=  (role: deals-reader) — at most 5 items.
export async function dealsUncoveredApi(db: Queryable, params: URLSearchParams): Promise<ApiResult> {
  const r = await uncoveredItems(db, { zip: params.get('zip') ?? undefined, radius: params.get('radius') ?? undefined });
  if (!r.ok) return libFailure(r.error);
  return { status: 200, json: { zip: r.zip, radius: r.radius, items: r.items } };
}

// GET /api/deals/giftcards?occasion=&zip=  (role: deals-reader)
export async function dealsGiftCardsApi(db: Queryable, params: URLSearchParams): Promise<ApiResult> {
  const cards = await giftCards(db, { occasion: params.get('occasion') ?? undefined, zip: params.get('zip') ?? undefined });
  if (cards === null) {
    return fail(400, 'invalid_params', { message: 'occasion must be one of birthday, graduation, thank_you, general.' });
  }
  return { status: 200, json: { occasion: params.get('occasion'), results: cards } };
}

// POST /api/deals/candidates  (role: deals-submitter) — lands pending, never live.
export async function dealsCandidateApi(db: Queryable, agent: Agent, body: unknown): Promise<ApiResult> {
  const r = await submitCandidate(db, agent.name, body);
  if (!r.ok) {
    if (r.error === 'rejected_deal') {
      return fail(409, 'rejected_deal', { message: 'That deal was already reviewed and rejected for this item. Do not resubmit it.' });
    }
    if (r.error === 'duplicate') {
      return fail(409, 'duplicate', { message: 'That source already has a pending or live deal for this item.' });
    }
    return fail(400, 'invalid_params', {
      message:
        'A candidate needs item, partner, rate, a known 5-digit storeZip, an https sourceUrl, and at least one of couponCode or couponImageUrl.',
    });
  }
  return { status: 201, json: { offerId: r.offerId, status: 'pending' } };
}
