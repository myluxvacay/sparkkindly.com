import { getDb } from '@/lib/db';
import { respondPersonalRequest } from '@/lib/family-hub/celebration-web';

export const dynamic = 'force-dynamic';

// RSVP submit from a guest's personal link (invitation/reminder email). The token
// identifies the one guest row it may update.
export async function POST(request: Request, { params }: { params: Promise<{ guestToken: string }> }) {
  const { guestToken } = await params;
  return respondPersonalRequest(request, { db: getDb(), now: new Date(), env: process.env }, guestToken);
}
