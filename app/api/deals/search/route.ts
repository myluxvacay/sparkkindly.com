import { getDb } from '@/lib/db';
import { agentRoute, agentLimiter } from '@/lib/agents/http';
import { dealsSearchApi } from '@/lib/family-hub/deals-api';

export const dynamic = 'force-dynamic';

// GET /api/deals/search?item=apples&zip=17055&radius=10 — live partner deals
// ranked by distance. Deals Search API (Phase 2.10); key role: deals-reader.
export async function GET(request: Request) {
  const db = getDb();
  return agentRoute(request, async () => dealsSearchApi(db, new URL(request.url).searchParams), {
    db,
    limiter: agentLimiter,
    role: 'deals-reader',
  });
}
