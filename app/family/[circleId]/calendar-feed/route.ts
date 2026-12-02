import { getDb } from '@/lib/db';
import { calendarFeedRequest } from '@/lib/family-hub/calendar-web';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ circleId: string }> }) {
  const { circleId } = await params;
  return calendarFeedRequest(request, { db: getDb(), now: new Date() }, circleId);
}
