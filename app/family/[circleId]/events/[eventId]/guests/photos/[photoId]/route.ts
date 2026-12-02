import { readCookie } from '@/lib/admin/guard';
import { getContext, requireAdultContext } from '@/lib/accounts/context';
import { ACCOUNT_COOKIE } from '@/lib/accounts/web';
import { familyHubEnabled } from '@/lib/config';
import { getDb } from '@/lib/db';
import { photoForMember } from '@/lib/family-hub/celebrations';
import { hubMediaDir, readPhoto } from '@/lib/family-hub/photos';

export const dynamic = 'force-dynamic';

// Serves one album photo's bytes to a signed-in adult member of the circle. The
// photo id alone is never enough: session + membership are checked on every fetch,
// and nothing here is cacheable or indexable.
export async function GET(request: Request, { params }: { params: Promise<{ circleId: string; eventId: string; photoId: string }> }) {
  if (!familyHubEnabled()) return new Response('Not found', { status: 404 });
  const { circleId, eventId, photoId } = await params;
  const database = getDb();
  const ctx = await getContext(database, readCookie(request, ACCOUNT_COOKIE), new Date());
  if (!ctx || !requireAdultContext(ctx)) return new Response('Not found', { status: 404 });
  const photo = await photoForMember(database, circleId, ctx.account.id, eventId, photoId);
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
