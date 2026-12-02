// The deal admin actions, merged into lib/admin/actions.ts, which runs each inside one transaction with its
// audit_log row. The review queue is the Deals Search API's quality gate (Phase 2.10): an agent-submitted
// candidate is invisible to search and to every grocery list until 'deal.approve' makes it live here, and
// 'deal.reject' records the refusal the candidate endpoint enforces against resubmission. Partner offers and
// gift cards are stocked from the same page — the v1 route for partner agreements. `fail` builds that module's
// action error, so a refusal reaches the owner as a fixed message code. No Next.js imports.
import type { Queryable } from '@/lib/db';
import type { ErrorCode } from '@/lib/admin/messages';
import { createGiftCard, createPartnerOffer, reviewOffer } from '@/lib/family-hub/deals';

type Ctx = { tx: Queryable; admin: { email: string }; form: URLSearchParams; now: Date };
type Done = {
  code: 'deal_approved' | 'deal_rejected' | 'deal_offer_created' | 'deal_giftcard_created';
  target: string;
  detail?: Record<string, unknown>;
};
type Fail = (status: 400 | 404 | 409, code: ErrorCode) => Error;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const field = (f: URLSearchParams, name: string) => (f.get(name) ?? '').trim();

// Form fields → the library's input shape. Keywords and occasion tags arrive
// comma-separated from the admin form's single-line inputs.
function offerInput(form: URLSearchParams): Record<string, unknown> {
  return {
    partner: field(form, 'partner'),
    storeLabel: field(form, 'store_label'),
    storeZip: field(form, 'store_zip'),
    itemKeywords: field(form, 'keywords').split(',').map((s) => s.trim()).filter(Boolean),
    rate: field(form, 'rate'),
    priceNote: field(form, 'price_note'),
    imageUrl: field(form, 'image_url'),
    couponCode: field(form, 'coupon_code'),
    couponImageUrl: field(form, 'coupon_image_url'),
    sourceUrl: field(form, 'source_url'),
    startsOn: field(form, 'starts_on'),
    expiresOn: field(form, 'expires_on'),
  };
}

function giftCardInput(form: URLSearchParams): Record<string, unknown> {
  return {
    partner: field(form, 'partner'),
    cardName: field(form, 'card_name'),
    denominations: field(form, 'denominations'),
    purchaseUrl: field(form, 'purchase_url'),
    occasionTags: form.getAll('occasions'),
    storeZip: field(form, 'store_zip'),
    expiresOn: field(form, 'expires_on'),
  };
}

export function dealHandlers(fail: Fail): Record<string, (c: Ctx) => Promise<Done>> {
  const decide = (decision: 'live' | 'rejected', code: Done['code']) =>
    async ({ tx, admin, form, now }: Ctx): Promise<Done> => {
      const id = field(form, 'id');
      if (!UUID.test(id)) throw fail(404, 'not_found');
      if (!(await reviewOffer(tx, id, admin.email, decision, now))) throw fail(404, 'not_found');
      return { code, target: `deal:${id}`, detail: { decision } };
    };
  return {
    'deal.approve': decide('live', 'deal_approved'),
    'deal.reject': decide('rejected', 'deal_rejected'),

    async 'deal.offer_create'({ tx, admin, form }: Ctx) {
      const id = await createPartnerOffer(tx, admin.email, offerInput(form));
      if (!id) throw fail(400, 'bad_input');
      return { code: 'deal_offer_created', target: `deal:${id}` };
    },

    async 'deal.giftcard_create'({ tx, form }: Ctx) {
      const id = await createGiftCard(tx, giftCardInput(form));
      if (!id) throw fail(400, 'bad_input');
      return { code: 'deal_giftcard_created', target: `giftcard:${id}` };
    },
  };
}
