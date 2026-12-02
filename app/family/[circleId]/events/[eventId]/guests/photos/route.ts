import { getDb } from '@/lib/db';
import { hostPhotoUploadRequest } from '@/lib/family-hub/celebration-web';

export const dynamic = 'force-dynamic';

// Host photo upload (multipart). The 50-photo cap, image re-encoding and storage
// rules live in lib/family-hub/photos.ts + celebrations.ts.
export async function POST(request: Request, { params }: { params: Promise<{ circleId: string; eventId: string }> }) {
  const { circleId, eventId } = await params;
  return hostPhotoUploadRequest(request, { db: getDb(), now: new Date(), env: process.env }, circleId, eventId);
}
