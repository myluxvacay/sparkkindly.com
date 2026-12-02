import { getDb } from '@/lib/db';
import { familyHubEnabled } from '@/lib/config';
import { buildCalendarFeed } from '@/lib/family-hub/calendar';

export const dynamic = 'force-dynamic';

// The phone-calendar feed (Phase 2.7). Calendar apps fetch this URL with no session —
// the token in the path is the credential, and lib/family-hub/calendar.ts resolves it
// only while its owner is still a circle member. Every failure is the same plain 404,
// so a fetch never reveals whether a token or a circle exists. The path segment
// arrives as "<token>.ics"; the site's trailing-slash canonical form is
// /family/calendar/<token>.ics/ and subscription links are generated that way.
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const notFound = () =>
    new Response('Not found', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  if (!familyHubEnabled()) return notFound();
  const { token: segment } = await params;
  const token = segment.endsWith('.ics') ? segment.slice(0, -'.ics'.length) : '';
  if (!token) return notFound();
  const feed = await buildCalendarFeed(getDb(), token, new Date());
  if (!feed) return notFound();
  return new Response(feed.ics, {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'private, max-age=900',
      'X-Published-TTL': 'PT1H',
      'Content-Disposition': 'inline; filename="sparkkindly.ics"',
    },
  });
}
