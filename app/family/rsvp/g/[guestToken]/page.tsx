// The personal invite-link page: the link from a guest's invitation or reminder
// email (or the keep-this-link shown after a first reply). It identifies exactly
// one guest, so the form is prefilled with their current answer. The token is
// checked in the data layer on every render and action; dead links are a plain 404.
import { notFound } from 'next/navigation';
import RsvpPage from '@/components/family-hub/RsvpPage';
import { getDb } from '@/lib/db';
import { guestByToken, listPhotosForGuest } from '@/lib/family-hub/celebrations';

export const metadata = { robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

export default async function PersonalRsvpPage({
  params,
  searchParams,
}: {
  params: Promise<{ guestToken: string }>;
  searchParams: Promise<{ r?: string }>;
}) {
  const { guestToken } = await params;
  const { r } = await searchParams;
  const database = getDb();
  const resolved = await guestByToken(database, guestToken);
  if (!resolved) notFound();
  const photos = await listPhotosForGuest(database, resolved.view.eventId);
  return <RsvpPage view={resolved.view} me={resolved.guest} photos={photos} base={`/family/rsvp/g/${guestToken}/`} r={r} />;
}
