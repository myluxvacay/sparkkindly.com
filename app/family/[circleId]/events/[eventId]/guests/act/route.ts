import { getDb } from '@/lib/db';
import { guestsActRequest } from '@/lib/family-hub/celebration-web';

export const dynamic = 'force-dynamic';

// The celebration host actions: invite link create/regenerate/revoke, email
// invitations, the one-tap reminder, and photo hide/unhide/delete. Session and
// membership are derived server-side in the handler.
export async function POST(request: Request, { params }: { params: Promise<{ circleId: string; eventId: string }> }) {
  const { circleId, eventId } = await params;
  return guestsActRequest(request, { db: getDb(), now: new Date(), env: process.env }, circleId, eventId);
}
