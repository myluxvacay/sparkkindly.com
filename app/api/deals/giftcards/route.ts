import { getDb } from '@/lib/db';
import { agentRoute, agentLimiter } from '@/lib/agents/http';
import { dealsGiftCardsApi } from '@/lib/family-hub/deals-api';

export const dynamic = 'force-dynamic';

// GET /api/deals/giftcards?occasion=birthday&zip=17055 — partner gift cards
// matched to an occasion, local first. Key role: deals-reader.
export async function GET(request: Request) {
  const db = getDb();
  return agentRoute(request, async () => dealsGiftCardsApi(db, new URL(request.url).searchParams), {
    db,
    limiter: agentLimiter,
    role: 'deals-reader',
  });
}
