import { getDb } from '@/lib/db';
import { agentRoute, agentLimiter, readJson } from '@/lib/agents/http';
import { dealsCandidateApi } from '@/lib/family-hub/deals-api';

export const dynamic = 'force-dynamic';

// POST /api/deals/candidates — an agent submits a found deal. It lands
// 'pending' and is never served until an admin approves it in /admin/deals/.
// Key role: deals-submitter.
export async function POST(request: Request) {
  const db = getDb();
  return agentRoute(
    request,
    async (agent) => {
      const body = await readJson(request);
      if (!body.ok) return { status: body.response.status, json: await body.response.json() };
      return dealsCandidateApi(db, agent, body.value);
    },
    { db, limiter: agentLimiter, role: 'deals-submitter' },
  );
}
