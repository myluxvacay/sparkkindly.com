import { getDb } from '@/lib/db';
import { guestPhotoUploadRequest } from '@/lib/family-hub/celebration-web';

export const dynamic = 'force-dynamic';

// Guest photo upload via a personal link (multipart).
export async function POST(request: Request, { params }: { params: Promise<{ guestToken: string }> }) {
  const { guestToken } = await params;
  return guestPhotoUploadRequest(request, { db: getDb(), now: new Date(), env: process.env }, guestToken, true);
}
