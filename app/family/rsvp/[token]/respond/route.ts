import { getDb } from '@/lib/db';
import { respondSharedRequest } from '@/lib/family-hub/celebration-web';

export const dynamic = 'force-dynamic';

// RSVP submit from the shared invite link. No session: the link token is the
// credential; a returning guest is recognised by their binding cookie.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return respondSharedRequest(request, { db: getDb(), now: new Date(), env: process.env }, token);
}
