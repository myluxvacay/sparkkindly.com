import { getDb } from '@/lib/db';
import { dealSettingsRequest } from '@/lib/family-hub/web-deals';

export const dynamic = 'force-dynamic';

// The grocery shelf's opt-in: the circle's home ZIP + deal radius (Phase 2.10).
export async function POST(request: Request, { params }: { params: Promise<{ circleId: string }> }) {
  const { circleId } = await params;
  return dealSettingsRequest(request, { db: getDb(), now: new Date() }, circleId);
}
