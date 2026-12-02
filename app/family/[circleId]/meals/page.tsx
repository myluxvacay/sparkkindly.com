import Link from 'next/link';
import { getDb } from '@/lib/db';
import { circleOr404, requireHubAdult } from '@/lib/family-hub/next';
import { getCircle, listKids } from '@/lib/family-hub/repo';
import {
  ensureStarterMeals, listFavourites, listGroceries, listMealRequests, listPlan, openGroceryItemTexts,
} from '@/lib/family-hub/loops';
import { dealsForItems, getDealSettings } from '@/lib/family-hub/deals';
import { DEFAULT_DECLINE_MESSAGE, addDays, localDateString, mondayOf, weekOf } from '@/lib/family-hub/rules';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ circleId: string }>; searchParams: Promise<{ r?: string; w?: string }> };

const RESULTS: Record<string, { text: string; ok: boolean }> = {
  'meal-accepted': { text: 'On the plan — add its groceries below if you shop from the list.', ok: true },
  'meal-declined': { text: 'Sent back with your note.', ok: true },
  'plan-added': { text: 'Added to the board.', ok: true },
  'plan-deleted': { text: 'Removed from the board.', ok: true },
  'fav-added': { text: 'Favourite added.', ok: true },
  'fav-updated': { text: 'Favourite updated.', ok: true },
  'fav-deleted': { text: 'Favourite removed.', ok: true },
  'grocery-added': { text: 'On the grocery list.', ok: true },
  'grocery-ok': { text: 'Grocery list updated.', ok: true },
  'deals-ok': { text: 'Deal settings saved.', ok: true },
  invalid: { text: 'Please check the form.', ok: false },
  limit: { text: 'That list is full.', ok: false },
  no: { text: 'That could not be done.', ok: false },
};

const dayName = (dateStr: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${dateStr}T12:00:00Z`));

export default async function MealsPage({ params, searchParams }: Props) {
  const ctx = await requireHubAdult();
  const [{ circleId }, { r, w }] = await Promise.all([params, searchParams]);
  const db = getDb();
  const circle = circleOr404(await getCircle(db, circleId, ctx.account.id));
  const kids = (await listKids(db, circleId, ctx.account.id)) ?? [];
  const today = localDateString(new Date(), circle.timeZone);
  const monday = w && /^\d{4}-\d{2}-\d{2}$/.test(w) ? mondayOf(w) : mondayOf(today);
  const days = weekOf(monday);
  const plan = (await listPlan(db, circleId, ctx.account.id, monday, days[6])) ?? [];
  const groceries = (await listGroceries(db, circleId, ctx.account.id, plan.map((p) => p.id))) ?? [];
  const pending = (await listMealRequests(db, circleId, ctx.account.id, 'pending')) ?? [];
  // The starter pack lands on the first parent visit (Phase 2.9) — lazy and
  // stamped, so it happens exactly once per circle however often this page loads.
  await ensureStarterMeals(db, circleId, ctx.account.id);
  const favourites = (await listFavourites(db, circleId, ctx.account.id)) ?? [];
  const favouritesById = new Map(favourites.map((fv) => [fv.id, fv]));
  const openGroceries = new Set((await openGroceryItemTexts(db, circleId, ctx.account.id)) ?? []);
  const noted = kids.filter((k) => k.dietaryNotes);
  // The deals shelf (Phase 2.10): only with the circle's home ZIP set, and
  // only for items still to buy — a ticked-off item shows no deal.
  const dealSettings = await getDealSettings(db, circleId, ctx.account.id);
  const openTexts = [...new Set(groceries.filter((g) => !g.checked).map((g) => g.itemText))];
  const dealsByItem = dealSettings?.homeZip
    ? await dealsForItems(db, dealSettings.homeZip, dealSettings.radiusMiles, openTexts)
    : new Map<string, never[]>();
  const dealFor = new Map(groceries.map((g) => [g.id, g.checked ? [] : (dealsByItem.get(g.itemText) ?? [])]));

  return (
    <>
      <h1>Meal planner — {circle.name}</h1>
      <p>
        <Link href={`/family/${circle.id}/`}>Circle</Link> · <Link href={`/family/${circle.id}/chores/`}>Chores &amp; points</Link> ·{' '}
        <Link href={`/family/${circle.id}/rewards/`}>Rewards</Link> · <Link href={`/family/${circle.id}/kids/`}>Kids</Link>
      </p>
      <p>
        Kids request dinners from their kid view; accepting puts the meal on the board, and the board builds the grocery list.
      </p>
      {r && RESULTS[r] && (
        <p id="result" role={RESULTS[r].ok ? undefined : 'alert'}>
          {RESULTS[r].text}
        </p>
      )}

      {noted.length > 0 && (
        <>
          <h2>Good to know at planning time</h2>
          <ul className="admin-list">
            {noted.map((k) => (
              <li key={k.id}>
                <strong>{k.firstName}:</strong> {k.dietaryNotes}
              </li>
            ))}
          </ul>
          <p>
            <small>Notes you wrote on each kid&rsquo;s profile — shown only inside this circle.</small>
          </p>
        </>
      )}

      <h2>Dinner requests waiting ({pending.length})</h2>
      {pending.length === 0 ? (
        <p>No requests waiting.</p>
      ) : (
        <ul className="admin-list">
          {pending.map((m) => {
            const fav = m.favouriteId ? favouritesById.get(m.favouriteId) : undefined;
            return (
              <li key={m.id} style={{ marginBottom: 12 }}>
                <strong>{m.kidName}</strong> would love “{m.requestedText}”{m.desiredDay ? ` (hoping for ${dayName(m.desiredDay)})` : ''}
                <form method="post" action={`/family/${circle.id}/meals/decide/`}>
                  <input type="hidden" name="request_id" value={m.id} />
                  <input type="hidden" name="action" value="accept" />
                  <label>
                    Put it on <input name="plan_date" type="date" defaultValue={m.desiredDay ?? today} required />
                  </label>{' '}
                  <button type="submit">Accept</button>
                  {fav && fav.ingredients.length > 0 && (
                    <fieldset>
                      <legend>Add to the grocery list — untick anything you already have</legend>
                      {fav.ingredients.map((ing) => {
                        const listed = openGroceries.has(ing.toLowerCase());
                        return (
                          <label key={ing} style={{ display: 'block' }}>
                            <input type="checkbox" name="grocery" value={ing} defaultChecked={!listed} /> {ing}
                            {listed ? ' (already on your list)' : ''}
                          </label>
                        );
                      })}
                    </fieldset>
                  )}
                  {!fav && (
                    <>
                      <p>
                        <label>
                          Its ingredients, one per line (optional) — they go on the grocery list, skipping anything already on it
                          <br />
                          <textarea name="custom_ingredients" rows={4} cols={36} placeholder={'Basmati rice\nChicken thighs\nBiryani masala'} />
                        </label>
                      </p>
                      <p>
                        <label>
                          <input type="checkbox" name="save_favourite" defaultChecked /> Save as a favourite with these ingredients
                        </label>
                      </p>
                    </>
                  )}
                </form>
                <form method="post" action={`/family/${circle.id}/meals/decide/`}>
                  <input type="hidden" name="request_id" value={m.id} />
                  <input type="hidden" name="action" value="decline" />
                  <label>
                    A kind note back{' '}
                    <input name="decline_message" defaultValue={DEFAULT_DECLINE_MESSAGE} maxLength={300} size={42} />
                  </label>{' '}
                  <button type="submit">Send back</button>
                </form>
              </li>
            );
          })}
        </ul>
      )}

      <h2>
        The week of {dayName(monday)}{' '}
        <small>
          (<Link href={`/family/${circle.id}/meals/?w=${addDays(monday, -7)}`}>previous week</Link> ·{' '}
          <Link href={`/family/${circle.id}/meals/`}>this week</Link> ·{' '}
          <Link href={`/family/${circle.id}/meals/?w=${addDays(monday, 7)}`}>next week</Link>)
        </small>
      </h2>
      {days.map((day) => (
        <section key={day}>
          <h3>
            {dayName(day)}
            {day === today ? ' — today' : ''}
          </h3>
          {plan.filter((p) => p.planDate === day).length === 0 ? (
            <p>Nothing planned.</p>
          ) : (
            <ul className="admin-list">
              {plan
                .filter((p) => p.planDate === day)
                .map((p) => (
                  <li key={p.id}>
                    {p.mealText}
                    {p.kidName ? ` (for ${p.kidName})` : ''}{' '}
                    <form method="post" action={`/family/${circle.id}/meals/plan-delete/`} style={{ display: 'inline' }}>
                      <input type="hidden" name="plan_id" value={p.id} />
                      <button type="submit">Remove</button>
                    </form>
                    <form method="post" action={`/family/${circle.id}/meals/grocery-add/`}>
                      <input type="hidden" name="plan_id" value={p.id} />
                      <label>
                        Needs <input name="item_text" required maxLength={80} size={18} />
                      </label>{' '}
                      <label>
                        How much <input name="quantity_text" maxLength={40} size={8} />
                      </label>{' '}
                      <button type="submit">Add to groceries</button>
                    </form>
                  </li>
                ))}
            </ul>
          )}
        </section>
      ))}
      <details>
        <summary>Plan a meal directly</summary>
        <form method="post" action={`/family/${circle.id}/meals/plan-create/`}>
          <p>
            <label>
              Day <input name="plan_date" type="date" defaultValue={today} required />
            </label>
          </p>
          <p>
            <label>
              Meal
              <br />
              <input name="meal_text" required maxLength={80} />
            </label>
          </p>
          <p>
            <label>
              For{' '}
              <select name="kid_id" defaultValue="">
                <option value="">The whole family</option>
                {kids.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.firstName}
                  </option>
                ))}
              </select>
            </label>
          </p>
          <button type="submit">Add to the board</button>
        </form>
      </details>

      <h2>Deals near you</h2>
      {dealSettings?.homeZip ? (
        <p>
          Showing partner deals within {dealSettings.radiusMiles} miles of {dealSettings.homeZip}, on the items
          below that you still have to buy.
        </p>
      ) : (
        <p>
          Add your home ZIP and we will show partner deals for the things on your list, closest first. It is just a
          ZIP — never your address — and deals only ever show here, never in the kids&rsquo; view.
        </p>
      )}
      <form method="post" action={`/family/${circle.id}/meals/deals/`}>
        <p>
          <label>
            Home ZIP <input name="home_zip" defaultValue={dealSettings?.homeZip ?? ''} pattern="\d{5}" maxLength={5} size={6} placeholder="17055" />
          </label>{' '}
          <label>
            Within <input name="radius" type="number" min={1} max={50} defaultValue={dealSettings?.radiusMiles ?? 10} size={3} /> miles
          </label>{' '}
          <button type="submit">Save</button>
        </p>
        <p>
          <small>Leave the ZIP blank and save to switch deals off for this circle.</small>
        </p>
      </form>

      <h2>Grocery list (this week)</h2>
      {groceries.length === 0 ? (
        <p>Nothing on the list yet — add ingredients from a planned meal above, or a one-off item here.</p>
      ) : (
        <ul className="admin-list">
          {groceries.map((g) => {
            const forPlan = plan.find((p) => p.id === g.mealPlanId);
            const deals = dealFor.get(g.id) ?? [];
            const best = deals[0];
            return (
              <li key={g.id}>
                {g.checked ? <s>{g.itemText}</s> : g.itemText}
                {g.quantityText ? ` — ${g.quantityText}` : ''}
                {forPlan ? ` (for ${forPlan.mealText}, ${dayName(forPlan.planDate)})` : ' (one-off)'}{' '}
                <form method="post" action={`/family/${circle.id}/meals/grocery-act/`} style={{ display: 'inline' }}>
                  <input type="hidden" name="item_id" value={g.id} />
                  <input type="hidden" name="action" value={g.checked ? 'uncheck' : 'check'} />
                  <button type="submit">{g.checked ? 'Put back' : 'Got it'}</button>
                </form>{' '}
                <form method="post" action={`/family/${circle.id}/meals/grocery-act/`} style={{ display: 'inline' }}>
                  <input type="hidden" name="item_id" value={g.id} />
                  <input type="hidden" name="action" value="delete" />
                  <button type="submit">Remove</button>
                </form>
                {best ? (
                  <>
                    <br />
                    <small>
                      🏷️ {best.partner}: {best.offer} · {best.distanceMiles} mi away
                      {best.couponCode ? (
                        <>
                          {' '}
                          · code <strong>{best.couponCode}</strong>
                        </>
                      ) : null}
                      {best.couponImageUrl ? (
                        <>
                          {' '}
                          ·{' '}
                          <a href={best.couponImageUrl} target="_blank" rel="noreferrer">
                            coupon
                          </a>
                        </>
                      ) : null}
                      {best.expires ? ` · until ${best.expires}` : ''}
                      {deals.length > 1 ? ` · +${deals.length - 1} more deal${deals.length > 2 ? 's' : ''} nearby` : ''}
                    </small>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <form method="post" action={`/family/${circle.id}/meals/grocery-add/`}>
        <p>
          <label>
            One-off item <input name="item_text" required maxLength={80} />
          </label>{' '}
          <label>
            How much <input name="quantity_text" maxLength={40} size={8} />
          </label>{' '}
          <button type="submit">Add</button>
        </p>
      </form>

      <h2>Family favourites</h2>
      <p>
        Kids pick requests from this list in their kid view (they can also type their own idea). A favourite&rsquo;s
        ingredients become the shopping checklist when you accept a request for it — untick what you already have.
      </p>
      {favourites.length === 0 ? (
        <p>No favourites yet.</p>
      ) : (
        <ul className="admin-list">
          {favourites.map((fv) => (
            <li key={fv.id} style={{ marginBottom: 12 }}>
              {fv.title}{' '}
              <form method="post" action={`/family/${circle.id}/meals/favourite-delete/`} style={{ display: 'inline' }}>
                <input type="hidden" name="favourite_id" value={fv.id} />
                <button type="submit">Remove</button>
              </form>
              {fv.ingredients.length > 0 && (
                <>
                  <br />
                  <small>Needs: {fv.ingredients.join(', ')}</small>
                </>
              )}
              <details>
                <summary>Edit</summary>
                <form method="post" action={`/family/${circle.id}/meals/favourite-update/`}>
                  <input type="hidden" name="favourite_id" value={fv.id} />
                  <p>
                    <label>
                      Name <input name="title" required maxLength={80} defaultValue={fv.title} />
                    </label>
                  </p>
                  <p>
                    <label>
                      Ingredients, one per line
                      <br />
                      <textarea name="ingredients" rows={5} cols={36} defaultValue={fv.ingredients.join('\n')} />
                    </label>
                  </p>
                  <button type="submit">Save favourite</button>
                </form>
              </details>
            </li>
          ))}
        </ul>
      )}
      <form method="post" action={`/family/${circle.id}/meals/favourite-create/`}>
        <p>
          <label>
            New favourite <input name="title" required maxLength={80} />
          </label>
        </p>
        <p>
          <label>
            Its ingredients, one per line (optional)
            <br />
            <textarea name="ingredients" rows={4} cols={36} placeholder={'Eggs\nMilk\nPlain flour'} />
          </label>
        </p>
        <p>
          <button type="submit">Add favourite</button>
        </p>
      </form>
    </>
  );
}
