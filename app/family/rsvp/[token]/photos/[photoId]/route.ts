import { getDb } from '@/lib/db';
import { guestEventView, photoForGuest } from '@/lib/family-hub/celebrations';
import { hubMediaDir, readPhoto } from '@/lib/family-hub/photos';

export const dynamic = 'force-dynamic';

// Serves one album photo's bytes to whoever holds the invite link. Hidden photos
// are never served here; nothing is cacheable or indexable.
export async function GET(_request: Request, { params }: { params: Promise<{ token: string; photoId: string }> }) {
  const { token, photoId } = await params;
  const database = getDb();
  const view = await guestEventView(database, token, new Date());
  if (!view) return new Response('Not found', { status: 404 });
  const photo = await photoForGuest(database, view.eventId, photoId);
  if (!photo) return new Response('Not found', { status: 404 });
  const bytes = await readPhoto(hubMediaDir(process.env), photo.id);
  if (!bytes) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Disposition': 'inline',
    },
  });
}
