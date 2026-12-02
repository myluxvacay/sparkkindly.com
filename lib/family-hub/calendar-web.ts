// Family Hub phone-calendar feed POSTs (Phase 2.7): create / regenerate the signed-in
// member's feed link for one circle. Same shape as every Hub action (lib/family-hub/web.ts
// asAdult): Origin checked, account from the session only, membership re-checked inside
// lib/family-hub/calendar.ts. The plaintext token leaves exactly once, in the redirect's
// URL fragment (#c=…) — the browser never sends a fragment to a server or a log, and the
// circle page's client island turns it into the subscribe buttons exactly once.
//
// Create and regenerate are deliberately NOT the same action here: create refuses when
// a feed already exists, so a replayed create form (back button, double submit) can
// never silently kill the link already on the member's phone — only the explicit,
// confirmed regenerate may rotate it.
import { seeOther } from '@/lib/admin/guard';
import { asAdult, back, f, type HubDeps } from './web';
import { getCalendarFeed, issueCalendarFeed } from './calendar';

export const calendarFeedRequest = (request: Request, d: HubDeps, circleId: string) =>
  asAdult(request, d, async (ctx, form) => {
    const action = f(form, 'action');
    if (action !== 'create' && action !== 'regenerate') return back(circleId, '', 'cal-no');
    if (action === 'create' && (await getCalendarFeed(d.db, circleId, ctx.account.id)) !== null) {
      return back(circleId, '', 'cal-exists');
    }
    const r = await issueCalendarFeed(d.db, circleId, ctx.account.id);
    if (!r) return back(circleId, '', 'cal-no');
    return seeOther(`/family/${circleId}/?r=${action === 'create' ? 'cal-created' : 'cal-regenerated'}#c=${r.token}`);
  });
