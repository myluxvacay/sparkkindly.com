// Card destinations (29 Nov 2026): the shared cardHref rule is pinned per content type.
// A card may only link to a page that exists: an item's page exists once the item is
// published and DUE (the database public read gates on published_at <= now), so a
// not-yet-due item — the file library holds future-scheduled quizzes and games, some
// dated years out — gets no link at all, whatever its type.
import { describe, expect, it } from 'vitest';
import { cardHref } from '@/lib/items/card-href';
import type { PublicItem } from '@/lib/items/repo';

const NOW = new Date('2026-11-29T12:00:00Z');
const DUE = new Date('2026-11-20T00:00:00Z');
const NOT_DUE = new Date('2029-07-20T00:00:00Z');

function item(over: Partial<PublicItem>): PublicItem {
  return {
    id: 'x', world: 'kids', kind: 'article', slug: 'some-item', title: 'Some item',
    summary: '', body: null, audience: 'kids', evergreen: false,
    publishedAt: DUE, updatedAt: DUE, sources: [], image: { origin: 'template' },
    topics: [], ageBands: [],
    ...over,
  };
}

describe('cardHref: due items keep their established destinations', () => {
  it('article → its item page, plain', () => {
    expect(cardHref(item({ kind: 'article', world: 'discover', slug: 'bats-listen-for-echoes-595' }), NOW))
      .toBe('/discover/bats-listen-for-echoes-595/');
  });

  it('printable → its sheet page in /printables/, whatever world it sits in', () => {
    expect(cardHref(item({ kind: 'article', slug: 'cartesian-diver-model', topics: ['printables'] }), NOW))
      .toBe('/printables/cartesian-diver-model/');
  });

  it('standalone quiz → its own item page at the play panel (the item page is the player)', () => {
    expect(cardHref(item({ kind: 'quiz', world: 'discover', slug: 'discover-quiz-moon-266' }), NOW))
      .toBe('/discover/discover-quiz-moon-266/#play-panel');
  });

  it('parented (set) quiz → its OWN item page, not the parent article — the parent page does not host the set', () => {
    const setQuiz = item({
      kind: 'quiz', slug: 'poster-cartesian-diver-model-q3',
      body: { mechanic: 'multiple_choice', setId: 'poster-set-cartesian-diver-model' },
    });
    expect(cardHref(setQuiz, NOW)).toBe('/kids/poster-cartesian-diver-model-q3/#play-panel');
  });

  it('game → its own item page at the play panel', () => {
    expect(cardHref(item({ kind: 'game', world: 'discover', slug: 'what-changed-012' }), NOW))
      .toBe('/discover/what-changed-012/#play-panel');
  });
});

describe('cardHref: a not-yet-due item has no page, so its card gets no link', () => {
  it('standalone quiz dated in the future → null', () => {
    expect(cardHref(item({ kind: 'quiz', slug: 'discover-quiz-moon-half-lit-729', publishedAt: NOT_DUE }), NOW))
      .toBeNull();
  });

  it('parented (poster) quiz dated in the future → null — the parent page is not a fallback destination', () => {
    const posterQuiz = item({
      kind: 'quiz', slug: 'poster-cartesian-diver-model-q3', publishedAt: NOT_DUE,
      body: { mechanic: 'multiple_choice', setId: 'poster-set-cartesian-diver-model' },
    });
    expect(cardHref(posterQuiz, NOW)).toBeNull();
  });

  it('game dated in the future → null', () => {
    expect(cardHref(item({ kind: 'game', world: 'grow', slug: 'spot-difference-056', publishedAt: NOT_DUE }), NOW))
      .toBeNull();
  });

  it('article and printable dated in the future → null', () => {
    expect(cardHref(item({ kind: 'article', slug: 'future-read', publishedAt: NOT_DUE }), NOW)).toBeNull();
    expect(cardHref(item({ kind: 'article', slug: 'future-sheet', topics: ['printables'], publishedAt: NOT_DUE }), NOW)).toBeNull();
  });

  it('an item due exactly now is linked (the gate is published_at <= now)', () => {
    expect(cardHref(item({ kind: 'quiz', slug: 'due-now' }), new Date(DUE.getTime()))).toBe('/kids/due-now/#play-panel');
  });
});
