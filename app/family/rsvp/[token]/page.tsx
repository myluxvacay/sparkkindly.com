// The shared invite-link page: anyone holding the link can see the celebration,
// reply, and share photos — no account, no session. The token in the path is the
// credential and is checked in the data layer on every render and action; a dead
// or unknown link is a plain 404. A guest who already replied from this browser
// is recognised by their binding cookie and sees their own answer to change.
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import RsvpPage from '@/components/family-hub/RsvpPage';
import { getDb } from '@/lib/db';
import { guestByCookieToken, guestEventView, listPhotosForGuest } from '@/lib/family-hub/celebrations';
import { circleHomeZip, giftCards, occasionForCelebration } from '@/lib/family-hub/deals';
import { GUEST_COOKIE } from '@/lib/family-hub/celebration-web';

export const metadata = { robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function SharedRsvpPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ r?: string }>;
}) {
  const { token } = await params;
  const { r } = await searchParams;
  const database = getDb();
  const view = await guestEventView(database, token, new Date());
  if (!view) notFound();
  const cookieToken = (await cookies()).get(GUEST_COOKIE)?.value;
  const me = cookieToken ? await guestByCookieToken(database, view.eventId, cookieToken) : null;
  const photos = await listPhotosForGuest(database, view.eventId);
  // Gift cards reach a guest ONLY when the host switched them on for this
  // event; with the flag off nothing is fetched and nothing is passed down.
  const cards = view.showGiftIdeas
    ? ((await giftCards(database, {
        occasion: occasionForCelebration(view.celebrationType),
        zip: (await circleHomeZip(database, view.circleId)) ?? undefined,
      })) ?? [])
    : [];
  return <RsvpPage view={view} me={me} photos={photos} base={`/family/rsvp/${token}/`} r={r} giftCards={cards} />;
}
