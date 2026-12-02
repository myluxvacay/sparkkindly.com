import ActionForm from '@/components/admin/ActionForm';
import StatusNote from '@/components/admin/StatusNote';
import { requireAdmin } from '@/lib/admin/next';
import { getDb } from '@/lib/db';
import { listGiftCards, listPendingOffers, listRecentOffers, type OfferRecord } from '@/lib/family-hub/deals';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<{ done?: string; error?: string }> };
const BACK = '/admin/deals/';

const OfferFacts = ({ o }: { o: OfferRecord }) => (
  <>
    <p>
      <strong>{o.partnerName}</strong>
      {o.storeLabel ? ` — ${o.storeLabel}` : ''} · ZIP {o.storeZip} · for: {o.itemKeywords.join(', ')}
    </p>
    <p>
      {o.rate}
      {o.priceNote ? ` (${o.priceNote})` : ''}
      {o.expiresOn ? ` · expires ${o.expiresOn}` : ''}
      {o.startsOn ? ` · from ${o.startsOn}` : ''}
    </p>
    <p className="muted">
      {o.source === 'agent' ? `Found by ${o.createdBy ?? 'an agent'}` : o.source === 'network' ? 'Coupon network feed' : `Partner offer, entered by ${o.createdBy ?? 'admin'}`}
      {o.couponCode ? ` · code: ${o.couponCode}` : ''}
      {o.sourceUrl ? (
        <>
          {' · '}
          <a href={o.sourceUrl} target="_blank" rel="noreferrer">
            source
          </a>
        </>
      ) : null}
    </p>
    {o.imageUrl ? (
      <p>
        <img src={o.imageUrl} alt="" width={160} />
      </p>
    ) : null}
    {o.couponImageUrl ? (
      <p>
        <img src={o.couponImageUrl} alt="Coupon" width={220} />
      </p>
    ) : null}
  </>
);

export default async function AdminDealsPage({ searchParams }: Props) {
  const admin = await requireAdmin();
  const { done, error } = await searchParams;
  const db = getDb();
  const [pending, recent, cards] = await Promise.all([listPendingOffers(db), listRecentOffers(db), listGiftCards(db)]);
  const settled = recent.filter((o) => o.status !== 'pending');
  return (
    <>
      <h1>Deals — review queue &amp; partner stock</h1>
      <StatusNote done={done} error={error} />
      <p>
        Agent-found deals wait here. Nothing an agent submits is visible in deal search or on a family&rsquo;s
        grocery list until you approve it. Rejecting records the source, so the same dead deal is refused if it is
        submitted again.
      </p>

      <h2>Waiting for review ({pending.length})</h2>
      {pending.length === 0 ? (
        <p>Nothing waiting.</p>
      ) : (
        <ul className="admin-list">
          {pending.map((o) => (
            <li key={o.id}>
              <OfferFacts o={o} />
              <div className="admin-actions">
                <ActionForm csrf={admin.csrf} action="deal.approve" returnTo={BACK} label="Approve — go live" ariaLabel={`Approve deal: ${o.partnerName}`} fields={{ id: o.id }} />
                <ActionForm csrf={admin.csrf} action="deal.reject" returnTo={BACK} label="Reject" ariaLabel={`Reject deal: ${o.partnerName}`} fields={{ id: o.id }} plain />
              </div>
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="new-offer">
        <h2 id="new-offer">Add a partner offer (goes live at once)</h2>
        <form method="post" action="/admin/act/" className="admin-form">
          <input type="hidden" name="csrf" value={admin.csrf} />
          <input type="hidden" name="action" value="deal.offer_create" />
          <input type="hidden" name="return" value={BACK} />
          <p>
            <label htmlFor="offer-partner">Partner name</label>
            <input id="offer-partner" name="partner" required maxLength={120} />
          </p>
          <p>
            <label htmlFor="offer-store">Store label (e.g. Carlisle Pike)</label>
            <input id="offer-store" name="store_label" maxLength={120} />
          </p>
          <p>
            <label htmlFor="offer-zip">Store ZIP (5 digits)</label>
            <input id="offer-zip" name="store_zip" required pattern="\d{5}" maxLength={5} />
          </p>
          <p>
            <label htmlFor="offer-keywords">Items it covers (comma-separated, e.g. apples, gala apples)</label>
            <input id="offer-keywords" name="keywords" required maxLength={400} />
          </p>
          <p>
            <label htmlFor="offer-rate">The deal (e.g. $1 off a 3 lb bag)</label>
            <input id="offer-rate" name="rate" required maxLength={200} />
          </p>
          <p>
            <label htmlFor="offer-price-note">Price note (optional — the shelf price it beats)</label>
            <input id="offer-price-note" name="price_note" maxLength={200} />
          </p>
          <p>
            <label htmlFor="offer-code">Coupon code (optional)</label>
            <input id="offer-code" name="coupon_code" maxLength={80} />
          </p>
          <p>
            <label htmlFor="offer-image">Image URL (optional, https)</label>
            <input id="offer-image" name="image_url" type="url" maxLength={1000} />
          </p>
          <p>
            <label htmlFor="offer-coupon-image">Coupon image URL (optional, https)</label>
            <input id="offer-coupon-image" name="coupon_image_url" type="url" maxLength={1000} />
          </p>
          <p>
            <label htmlFor="offer-source">Source URL (optional, https — where the deal can be verified)</label>
            <input id="offer-source" name="source_url" type="url" maxLength={1000} />
          </p>
          <p>
            <label htmlFor="offer-starts">Starts (optional)</label>
            <input id="offer-starts" name="starts_on" type="date" />{' '}
            <label htmlFor="offer-expires">Expires (optional)</label>
            <input id="offer-expires" name="expires_on" type="date" />
          </p>
          <button type="submit" className="button">
            Add partner offer
          </button>
        </form>
      </section>

      <section aria-labelledby="new-card">
        <h2 id="new-card">Add a partner gift card</h2>
        <form method="post" action="/admin/act/" className="admin-form">
          <input type="hidden" name="csrf" value={admin.csrf} />
          <input type="hidden" name="action" value="deal.giftcard_create" />
          <input type="hidden" name="return" value={BACK} />
          <p>
            <label htmlFor="card-partner">Partner name</label>
            <input id="card-partner" name="partner" required maxLength={120} />
          </p>
          <p>
            <label htmlFor="card-name">Card name</label>
            <input id="card-name" name="card_name" required maxLength={120} />
          </p>
          <p>
            <label htmlFor="card-denominations">Denominations (optional, e.g. $10 · $25 · $50)</label>
            <input id="card-denominations" name="denominations" maxLength={120} />
          </p>
          <p>
            <label htmlFor="card-url">Purchase URL (https — the partner&rsquo;s own checkout)</label>
            <input id="card-url" name="purchase_url" type="url" required maxLength={1000} />
          </p>
          <fieldset>
            <legend>Occasions</legend>
            <label>
              <input type="checkbox" name="occasions" value="birthday" /> Birthday
            </label>{' '}
            <label>
              <input type="checkbox" name="occasions" value="graduation" /> Graduation
            </label>{' '}
            <label>
              <input type="checkbox" name="occasions" value="thank_you" /> Thank you
            </label>{' '}
            <label>
              <input type="checkbox" name="occasions" value="general" /> General (every occasion)
            </label>
          </fieldset>
          <p>
            <label htmlFor="card-zip">Store ZIP (optional — local cards rank first nearby)</label>
            <input id="card-zip" name="store_zip" pattern="\d{5}" maxLength={5} />{' '}
            <label htmlFor="card-expires">Expires (optional)</label>
            <input id="card-expires" name="expires_on" type="date" />
          </p>
          <button type="submit" className="button">
            Add gift card
          </button>
        </form>
      </section>

      <h2>Gift cards ({cards.length})</h2>
      {cards.length === 0 ? (
        <p>None yet.</p>
      ) : (
        <ul className="admin-list">
          {cards.map((c) => (
            <li key={c.cardId}>
              <strong>{c.partner}</strong> — {c.cardName}
              {c.denominations ? ` · ${c.denominations}` : ''} · {c.occasions.join(', ')}
              {c.storeZip ? ` · ZIP ${c.storeZip}` : ''}
              {c.expires ? ` · expires ${c.expires}` : ''}
              {c.active ? '' : ' · inactive'}{' '}
              <a href={c.purchaseUrl} target="_blank" rel="noreferrer">
                purchase page
              </a>
            </li>
          ))}
        </ul>
      )}

      <h2>Decided offers ({settled.length})</h2>
      {settled.length === 0 ? (
        <p>None yet.</p>
      ) : (
        <ul className="admin-list">
          {settled.map((o) => (
            <li key={o.id}>
              <OfferFacts o={o} />
              <p className="muted">
                {o.status === 'live' ? 'Live' : 'Rejected'}
                {o.reviewedBy ? ` · decided by ${o.reviewedBy}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
