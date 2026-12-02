import { getDb } from '@/lib/db';
import { guestByToken, photoForGuest } from '@/lib/family-hub/celebrations';
import { hubMediaDir, readPhoto } from '@/lib/family-hub/photos';

export const dynamic = 'force-dynamic';

// Serves one album photo's bytes to the holder of a personal guest link.
export async function GET(_request: Request, { params }: { params: Promise<{ guestToken: string; photoId: string }> }) {
  const { guestToken, photoId } = await params;
  const database = getDb();
  const resolved = await guestByToken(database, guestToken);
  if (!resolved) return new Response('Not found', { status: 404 });
  const photo = await photoForGuest(database, resolved.view.eventId, photoId);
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
