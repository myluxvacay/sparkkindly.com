import { getDb } from '@/lib/db';
import { guestPhotoUploadRequest } from '@/lib/family-hub/celebration-web';

export const dynamic = 'force-dynamic';

// Guest photo upload via the shared invite link (multipart). The 50-photo cap and
// image re-encoding rules live in lib/family-hub/photos.ts + celebrations.ts.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return guestPhotoUploadRequest(request, { db: getDb(), now: new Date(), env: process.env }, token, false);
}
