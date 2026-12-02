// Family Hub Phase 2.10 POSTs: the circle's deal settings (home ZIP + radius)
// behind the grocery shelf. Same discipline as web.ts / web-loops.ts: Origin
// first, the account only from the session, membership re-checked inside
// lib/family-hub/deals.ts on every call.
import { asAdult, back, f, type HubDeps } from './web';
import { setDealSettings } from './deals';

export const dealSettingsRequest = (request: Request, d: HubDeps, circleId: string) =>
  asAdult(request, d, async (ctx, form) => {
    const r = await setDealSettings(d.db, circleId, ctx.account.id, {
      homeZip: f(form, 'home_zip'),
      radiusMiles: f(form, 'radius'),
    });
    return back(circleId, 'meals/', r === 'ok' ? 'deals-ok' : r === 'invalid' ? 'invalid' : 'no');
  });
