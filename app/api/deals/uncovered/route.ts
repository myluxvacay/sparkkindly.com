import { getDb } from '@/lib/db';
import { agentRoute, agentLimiter } from '@/lib/agents/http';
import { dealsUncoveredApi } from '@/lib/family-hub/deals-api';

export const dynamic = 'force-dynamic';

// GET /api/deals/uncovered?zip=17055&radius=10 — the shopping items with no
// live deal covering the area (aggregate demand only, at most 5). The first
// step of the agent deal-hunting loop; key role: deals-reader.
export async function GET(request: Request) {
  const db = getDb();
  return agentRoute(request, async () => dealsUncoveredApi(db, new URL(request.url).searchParams), {
    db,
    limiter: agentLimiter,
    role: 'deals-reader',
  });
}
