import type { PublicItem } from '@/lib/items/repo';

// The one place a card's destination is decided, so no surface can link a card to a page
// that does not exist. An item's page exists only once the item is published AND due —
// the database public read gates on published_at <= now (lib/public/reads.ts) — so a
// not-yet-due item gets NO link (null) and the card renders its title as plain text.
// That state is real: the file library holds future-scheduled quizzes and games (the
// daily flow's inventory, some dated years out) and file-fed surfaces such as the topic
// hubs can be handed one; the hub matcher now filters them out upstream as well
// (lib/topics-hub/match.ts), and this is the component-level guarantee behind it.
//
// Destinations for due items (unchanged from the card's original rules):
// - a printable (22 Nov 2026) links to its sheet page in /printables/ — the sheet view
//   is the printable experience, wherever the card appears;
// - an article links to its item page, plain — reading starts at the top;
// - a quiz or game links to its own item page with the play panel's fragment — the item
//   page IS the player surface (PlayPanel), and a play-intent arrival should land on the
//   question, not the header (owner phone report, 17 Nov 2026). There is no per-quiz
//   deep link into /quiz/ — that page serves today's question only — and a set quiz
//   (poster/passage sets, body.setId) is a standalone item with its own page: its parent
//   article page renders the article body and does not host the set's questions, so a
//   parented quiz follows the same rule as any other quiz.
export function cardHref(
  item: Pick<PublicItem, 'world' | 'slug' | 'kind' | 'topics' | 'publishedAt'>,
  now: Date = new Date(),
): string | null {
  if (item.publishedAt.getTime() > now.getTime()) return null;
  if (item.topics.includes('printables')) return `/printables/${item.slug}/`;
  return item.kind === 'article'
    ? `/${item.world}/${item.slug}/`
    : `/${item.world}/${item.slug}/#play-panel`;
}
