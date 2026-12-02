// @vitest-environment node
// Family Hub Phase 2.9 — the meal-planner upgrade: ingredients on favourites, the
// 50-meal starter pack (lazy, stamped, never resurrecting), the accept-time grocery
// checklist with open-list de-duplication, custom-meal capture, and the meal buzz.
// The privacy invariants under test: push payloads carry a kid first name, a meal
// and a weekday ONLY; the kid view's favourite list never carries ingredients.
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { newTestDb } from '../helpers/test-db';
import { signUp } from '@/lib/accounts/signup';
import { consumeAccountLink, requestAccountLink } from '@/lib/accounts/sessions';
import { acceptInvite, createCircle, createInvite, createKid } from '@/lib/family-hub/repo';
import {
  addGroceryItem, createFavourite, decideMealRequest, deleteFavourite, ensureStarterMeals, kidFavourites,
  kidMealRequest, listFavourites, listGroceries, listMealRequests, listPlan, openGroceryItemTexts,
  setGroceryChecked, updateFavourite,
} from '@/lib/family-hub/loops';
import {
  createKidViewSession, resolveKidView, setKidPin, verifyKidPin, type KidViewContext,
} from '@/lib/family-hub/kid-session';
import { STARTER_MEALS } from '@/lib/family-hub/starter-meals';
import { saveSubscription, setPushSenderForTests, type PushPayload, type StoredSubscription } from '@/lib/family-hub/push';
import { createFavouriteRequest, mealDecideRequest, updateFavouriteRequest } from '@/lib/family-hub/web-loops';

type TestDb = Awaited<ReturnType<typeof newTestDb>>;
let db: TestDb;
const T0 = new Date('2026-12-02T12:00:00Z'); // Wednesday; 2026-12-07 is the Monday after
let n = 0;

beforeAll(async () => {
  vi.stubEnv('ACCOUNTS_ENABLED', 'true');
  db = await newTestDb();
});
afterAll(async () => {
  setPushSenderForTests(null);
  vi.unstubAllEnvs();
  await db.close();
});

async function adult(): Promise<{ id: string; email: string; session: string }> {
  const email = `meals29-${n++}@example.test`;
  const r = await signUp(db, { email, dateOfBirth: '1990-05-05' }, T0);
  if (r.status !== 'created') throw new Error('sign-up failed');
  const session = (await consumeAccountLink(db, (await requestAccountLink(db, email, {}, T0))!, T0))!;
  return { id: r.accountId, email, session };
}

async function family(): Promise<{ parent: { id: string }; circleId: string; kidId: string }> {
  const parent = await adult();
  const c = await createCircle(db, parent.id, 'The Meals Family', 'America/New_York');
  if (typeof c !== 'object') throw new Error('circle failed');
  const kid = await createKid(db, c.id, parent.id, { firstName: 'Sam', ageGroup: '6-8', avatarId: 'dog', colour: 'teal', phone: null });
  if (typeof kid !== 'object' || kid === null || !('id' in kid)) throw new Error('kid failed');
  return { parent, circleId: c.id, kidId: kid.id };
}

async function kidCtx(circleId: string, kidId: string, parentId: string, pin = '2468'): Promise<KidViewContext> {
  if (!(await setKidPin(db, circleId, parentId, kidId, pin))) throw new Error('pin set failed');
  if ((await verifyKidPin(db, circleId, kidId, pin, T0)) !== 'ok') throw new Error('pin verify failed');
  const token = await createKidViewSession(db, circleId, kidId, T0);
  const ctx = await resolveKidView(db, token, T0);
  if (!ctx) throw new Error('kid session failed');
  return ctx;
}

const mustId = (r: unknown): string => {
  if (typeof r !== 'object' || r === null || !('id' in r)) throw new Error('expected an id result');
  return (r as { id: string }).id;
};

const groceryTexts = async (circleId: string): Promise<string[]> => {
  const r = await db.query<{ item_text: string }>('SELECT item_text FROM hub_grocery_items WHERE circle_id = $1 ORDER BY created_at', [circleId]);
  return r.rows.map((x) => x.item_text);
};

const pendingId = async (circleId: string, parentId: string): Promise<string> => {
  const pending = (await listMealRequests(db, circleId, parentId, 'pending'))!;
  expect(pending.length).toBe(1);
  return pending[0].id;
};

describe('the starter pack catalogue', () => {
  it('holds exactly 50 meals with unique titles and real shopping lists', () => {
    expect(STARTER_MEALS).toHaveLength(50);
    const titles = STARTER_MEALS.map((m) => m.title.toLowerCase());
    expect(new Set(titles).size).toBe(50);
    for (const meal of STARTER_MEALS) {
      expect(meal.ingredients.length, meal.title).toBeGreaterThanOrEqual(3);
      expect(meal.ingredients.length, meal.title).toBeLessThanOrEqual(10);
      expect(new Set(meal.ingredients.map((i) => i.toLowerCase())).size, meal.title).toBe(meal.ingredients.length);
    }
    expect(titles).toContain('pancakes');
    expect(titles).toContain('chicken biryani'); // the owner's own example
  });
});

describe('starter pack seeding', () => {
  it('seeds once on the first parent touch; a deleted starter never resurrects', async () => {
    const { parent, circleId } = await family();
    expect(await ensureStarterMeals(db, circleId, parent.id)).toBe(true);
    const seeded = (await listFavourites(db, circleId, parent.id))!;
    expect(seeded).toHaveLength(50);
    const pancakes = seeded.find((f) => f.title === 'Pancakes')!;
    expect(pancakes.ingredients).toContain('Eggs');

    expect(await ensureStarterMeals(db, circleId, parent.id)).toBe(false);
    expect((await listFavourites(db, circleId, parent.id))!).toHaveLength(50);

    expect(await deleteFavourite(db, circleId, parent.id, pancakes.id)).toBe(true);
    expect(await ensureStarterMeals(db, circleId, parent.id)).toBe(false);
    const after = (await listFavourites(db, circleId, parent.id))!;
    expect(after).toHaveLength(49);
    expect(after.some((f) => f.title === 'Pancakes')).toBe(false);
  });

  it('seeded meals are ordinary favourites: editable in place', async () => {
    const { parent, circleId } = await family();
    await ensureStarterMeals(db, circleId, parent.id);
    const tacos = (await listFavourites(db, circleId, parent.id))!.find((f) => f.title === 'Beef Tacos')!;
    expect(await updateFavourite(db, circleId, parent.id, tacos.id, { title: 'Beef Tacos', ingredients: ['Beef mince', 'Taco shells'] })).toBe('ok');
    const edited = (await listFavourites(db, circleId, parent.id))!.find((f) => f.id === tacos.id)!;
    expect(edited.ingredients).toEqual(['Beef mince', 'Taco shells']);
  });

  it('two circles seed independently; a stranger seeds nothing', async () => {
    const a = await family();
    const b = await family();
    const stranger = await adult();
    expect(await ensureStarterMeals(db, a.circleId, stranger.id)).toBe(false);
    expect(await listFavourites(db, a.circleId, stranger.id)).toBeNull();
    expect(await ensureStarterMeals(db, a.circleId, a.parent.id)).toBe(true);
    expect(await ensureStarterMeals(db, b.circleId, b.parent.id)).toBe(true);
    expect((await listFavourites(db, a.circleId, a.parent.id))!).toHaveLength(50);
    expect((await listFavourites(db, b.circleId, b.parent.id))!).toHaveLength(50);
  });

  it("seeding fills gaps only: a family's own same-title favourite is kept, not duplicated", async () => {
    const { parent, circleId } = await family();
    const own = await createFavourite(db, circleId, parent.id, 'pancakes', ['Our family recipe mix']); // lower-case on purpose
    expect(await ensureStarterMeals(db, circleId, parent.id)).toBe(true);
    const favs = (await listFavourites(db, circleId, parent.id))!;
    expect(favs).toHaveLength(50); // 49 starters + the family's own row
    const matches = favs.filter((f) => f.title.toLowerCase() === 'pancakes');
    expect(matches).toHaveLength(1);
    expect(matches[0].id).toBe(mustId(own));
    expect(matches[0].ingredients).toEqual(['Our family recipe mix']);
  });
});

describe('ingredients on favourites', () => {
  it('create parses the textarea form: trims, drops blanks, de-duplicates by case', async () => {
    const { parent, circleId } = await family();
    const fav = await createFavourite(db, circleId, parent.id, 'Pancakes', 'Eggs\n Milk \n\neggs\nPlain flour');
    expect(fav).toMatchObject({ title: 'Pancakes', ingredients: ['Eggs', 'Milk', 'Plain flour'] });
    const listed = (await listFavourites(db, circleId, parent.id))!;
    expect(listed[0].ingredients).toEqual(['Eggs', 'Milk', 'Plain flour']);
  });

  it('an over-long ingredient line is invalid; an absent list stays empty', async () => {
    const { parent, circleId } = await family();
    expect(await createFavourite(db, circleId, parent.id, 'Bad', ['x'.repeat(81)])).toBe('invalid');
    const plain = await createFavourite(db, circleId, parent.id, 'Pasta night');
    expect(plain).toMatchObject({ ingredients: [] });
  });

  it('a title-only edit keeps the stored ingredients', async () => {
    const { parent, circleId } = await family();
    const favId = mustId(await createFavourite(db, circleId, parent.id, 'Pancakes', ['Eggs', 'Milk']));
    expect(await updateFavourite(db, circleId, parent.id, favId, { title: 'Pancakes (fluffy)' })).toBe('ok');
    const after = (await listFavourites(db, circleId, parent.id))!.find((f) => f.id === favId)!;
    expect(after.title).toBe('Pancakes (fluffy)');
    expect(after.ingredients).toEqual(['Eggs', 'Milk']);
  });

  it('the kid pick list carries titles only — never ingredients', async () => {
    const { parent, circleId, kidId } = await family();
    await createFavourite(db, circleId, parent.id, 'Pancakes', ['Eggs', 'Milk']);
    const ctx = await kidCtx(circleId, kidId, parent.id);
    const picks = await kidFavourites(db, ctx);
    expect(picks).toHaveLength(1);
    expect(Object.keys(picks[0]).sort()).toEqual(['id', 'title']);
  });
});

describe('accept with the grocery checklist', () => {
  it('adds only the ticked items, skipping what is already open on the list — across accepts too', async () => {
    const { parent, circleId, kidId } = await family();
    const favId = mustId(await createFavourite(db, circleId, parent.id, 'Pancakes', ['Eggs', 'Milk', 'Plain flour', 'Maple syrup']));
    await addGroceryItem(db, circleId, parent.id, { itemText: 'eggs' }); // already listed, lower case
    const ctx = await kidCtx(circleId, kidId, parent.id);

    expect(await kidMealRequest(db, ctx, { favouriteId: favId, desiredDay: '2026-12-07' })).toBe('ok');
    // The parent unticks Milk (already in the fridge) and confirms the rest.
    const first = await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), {
      accept: true, groceryItems: ['Eggs', 'Plain flour', 'Maple syrup'],
    }, T0);
    expect(first).toBe('accepted');
    const plan = (await listPlan(db, circleId, parent.id, '2026-12-07', '2026-12-07'))!;
    expect(plan).toHaveLength(1);
    expect(plan[0].mealText).toBe('Pancakes');
    // 'eggs' was already open, so the ticked 'Eggs' is NOT duplicated; Milk was unticked.
    expect(await groceryTexts(circleId)).toEqual(['eggs', 'Plain flour', 'Maple syrup']);

    // A second accept for another day: Plain flour is still open, so it is not listed twice.
    expect(await kidMealRequest(db, ctx, { favouriteId: favId, desiredDay: '2026-12-08' })).toBe('ok');
    const second = await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), {
      accept: true, groceryItems: ['Plain flour', 'Butter'],
    }, T0);
    expect(second).toBe('accepted');
    expect(await groceryTexts(circleId)).toEqual(['eggs', 'Plain flour', 'Maple syrup', 'Butter']);

    // Once Plain flour is checked off (bought), a later accept may list it again.
    const open = (await listGroceries(db, circleId, parent.id, plan.map((p) => p.id)))!;
    const flour = open.find((g) => g.itemText === 'Plain flour')!;
    expect(await setGroceryChecked(db, circleId, parent.id, flour.id, true)).toBe(true);
    expect(await kidMealRequest(db, ctx, { favouriteId: favId, desiredDay: '2026-12-09' })).toBe('ok');
    await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), {
      accept: true, groceryItems: ['Plain flour'],
    }, T0);
    const texts = await groceryTexts(circleId);
    expect(texts.filter((t) => t === 'Plain flour')).toHaveLength(2); // the bought one + the fresh one
    expect((await openGroceryItemTexts(db, circleId, parent.id))!).toContain('plain flour');
  });

  it('an accept with no grocery fields is the Phase 2 behaviour exactly: plan only, no groceries, no favourite', async () => {
    const { parent, circleId, kidId } = await family();
    const favId = mustId(await createFavourite(db, circleId, parent.id, 'Pasta night'));
    const ctx = await kidCtx(circleId, kidId, parent.id);
    expect(await kidMealRequest(db, ctx, { favouriteId: favId, desiredDay: '2026-12-07' })).toBe('ok');
    expect(await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), { accept: true }, T0)).toBe('accepted');
    expect((await listPlan(db, circleId, parent.id, '2026-12-07', '2026-12-07'))!).toHaveLength(1);
    expect(await groceryTexts(circleId)).toEqual([]);

    expect(await kidMealRequest(db, ctx, { text: 'Soup night' })).toBe('ok');
    expect(await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), { accept: true }, T0)).toBe('accepted');
    expect(await groceryTexts(circleId)).toEqual([]);
    expect((await listFavourites(db, circleId, parent.id))!.some((f) => f.title === 'Soup night')).toBe(false);
  });
});

describe('custom meals become favourites', () => {
  it('accepting a typed request with ingredients saves the favourite; groceries take the typed list only', async () => {
    const { parent, circleId, kidId } = await family();
    const ctx = await kidCtx(circleId, kidId, parent.id);
    expect(await kidMealRequest(db, ctx, { text: 'Biryani', desiredDay: '2026-12-08' })).toBe('ok');
    const r = await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), {
      accept: true,
      groceryItems: ['Basmati rice', 'Chicken thighs'],
      newFavouriteIngredients: ['Basmati rice', 'Chicken thighs', 'Biryani masala'],
    }, T0);
    expect(r).toBe('accepted');
    const favs = (await listFavourites(db, circleId, parent.id))!;
    const biryani = favs.find((f) => f.title === 'Biryani')!;
    expect(biryani.ingredients).toEqual(['Basmati rice', 'Chicken thighs', 'Biryani masala']);
    expect(await groceryTexts(circleId)).toEqual(['Basmati rice', 'Chicken thighs']); // the masala stayed off the list

    // Next time the kid picks it from the list like any favourite.
    expect(await kidMealRequest(db, ctx, { favouriteId: biryani.id, desiredDay: '2026-12-09' })).toBe('ok');
  });

  it('saving never duplicates an existing favourite of the same name', async () => {
    const { parent, circleId, kidId } = await family();
    await createFavourite(db, circleId, parent.id, 'Pancakes', ['Eggs']);
    const ctx = await kidCtx(circleId, kidId, parent.id);
    expect(await kidMealRequest(db, ctx, { text: 'pancakes' })).toBe('ok'); // typed, not picked
    await decideMealRequest(db, circleId, parent.id, await pendingId(circleId, parent.id), {
      accept: true, newFavouriteIngredients: ['Eggs', 'Milk'],
    }, T0);
    const matches = (await listFavourites(db, circleId, parent.id))!.filter((f) => f.title.toLowerCase() === 'pancakes');
    expect(matches).toHaveLength(1);
    expect(matches[0].ingredients).toEqual(['Eggs']); // the original is untouched
  });
});

describe('the meal buzz', () => {
  beforeEach(() => {
    vi.stubEnv('VAPID_PUBLIC_KEY', 'test-public-key');
    vi.stubEnv('VAPID_PRIVATE_KEY', 'test-private-key');
    vi.stubEnv('VAPID_SUBJECT', 'mailto:test@example.test');
  });
  afterEach(() => {
    setPushSenderForTests(null);
    vi.unstubAllEnvs();
    vi.stubEnv('ACCOUNTS_ENABLED', 'true');
  });

  type Sent = { userId: string; payload: PushPayload };
  const capture = (): { sent: Sent[]; sender: (sub: StoredSubscription, payload: PushPayload) => Promise<void> } => {
    const sent: Sent[] = [];
    return { sent, sender: async (sub, payload) => { sent.push({ userId: sub.userId, payload }); } };
  };
  const sub = (who: string) => ({ endpoint: `https://push.example/${who}`, p256dh: `pk-${who}`, auth: `auth-${who}` });

  async function twoParentFamily() {
    const a = await adult();
    const b = await adult();
    const circleId = mustId(await createCircle(db, a.id, 'The Buzz Family', 'America/New_York'));
    const inv = await createInvite(db, circleId, a.id, null, T0);
    if (!inv) throw new Error('invite failed');
    const joined = await acceptInvite(db, inv.token, b.id, b.email, T0);
    if (joined.result !== 'joined') throw new Error('join failed');
    const kid = await createKid(db, circleId, a.id, { firstName: 'Sam', ageGroup: '6-8', avatarId: 'dog', colour: 'teal', phone: null });
    if (typeof kid !== 'object' || kid === null) throw new Error('kid failed');
    return { a, b, circleId, kidId: kid.id };
  }

  it('a request buzzes every adult; the accept buzzes only the other adult; payloads carry name, meal, weekday — nothing else', async () => {
    const { a, b, circleId, kidId } = await twoParentFamily();
    await saveSubscription(db, a.id, sub('buzz-a'), null);
    await saveSubscription(db, b.id, sub('buzz-b'), null);
    const favId = mustId(await createFavourite(db, circleId, a.id, 'Pancakes', ['Eggs', 'Milk']));
    const ctx = await kidCtx(circleId, kidId, a.id);
    const { sent, sender } = capture();
    setPushSenderForTests(sender);

    expect(await kidMealRequest(db, ctx, { favouriteId: favId, desiredDay: '2026-12-07' })).toBe('ok');
    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.userId).sort()).toEqual([a.id, b.id].sort());
    for (const s of sent) {
      expect(Object.keys(s.payload).sort()).toEqual(['body', 'title', 'url']);
      expect(s.payload.title).toBe('Meal request');
      expect(s.payload.body).toBe('Sam asked for Pancakes on Monday');
      expect(s.payload.url).toBe(`/family/${circleId}/meals/`);
      expect(s.payload.body).not.toContain('@');
    }
    sent.length = 0;

    expect(await decideMealRequest(db, circleId, a.id, await pendingId(circleId, a.id), { accept: true }, T0)).toBe('accepted');
    expect(sent).toHaveLength(1);
    expect(sent[0].userId).toBe(b.id); // the decider is not buzzed about their own decision
    expect(sent[0].payload.title).toBe('Meal planned');
    expect(sent[0].payload.body).toBe('Pancakes is on for Monday');
    sent.length = 0;

    // A decline never buzzes.
    expect(await kidMealRequest(db, ctx, { text: 'Ice cream for dinner' })).toBe('ok');
    sent.length = 0; // the request buzz itself is not under test here
    expect(await decideMealRequest(db, circleId, a.id, await pendingId(circleId, a.id), { accept: false }, T0)).toBe('declined');
    expect(sent).toHaveLength(0);
  });

  it('a request with no chosen day buzzes without a weekday', async () => {
    const { a, circleId, kidId } = await twoParentFamily();
    await saveSubscription(db, a.id, sub('buzz-c'), null);
    const ctx = await kidCtx(circleId, kidId, a.id);
    const { sent, sender } = capture();
    setPushSenderForTests(sender);
    expect(await kidMealRequest(db, ctx, { text: 'Tacos' })).toBe('ok');
    expect(sent).toHaveLength(1);
    expect(sent[0].payload.body).toBe('Sam asked for Tacos');
  });

  it('a failing push service breaks neither the request nor the accept', async () => {
    const { a, circleId, kidId } = await twoParentFamily();
    await saveSubscription(db, a.id, sub('buzz-d'), null);
    setPushSenderForTests(async () => { throw new Error('push service down'); });
    const ctx = await kidCtx(circleId, kidId, a.id);
    expect(await kidMealRequest(db, ctx, { text: 'Pancakes', desiredDay: '2026-12-07' })).toBe('ok');
    expect(await decideMealRequest(db, circleId, a.id, await pendingId(circleId, a.id), { accept: true }, T0)).toBe('accepted');
    expect((await listPlan(db, circleId, a.id, '2026-12-07', '2026-12-07'))!).toHaveLength(1);
  });
});

describe('web handlers (Phase 2.9 forms)', () => {
  const HEAD = {
    host: 'staging.sparkkindly.com',
    origin: 'https://staging.sparkkindly.com',
    'content-type': 'application/x-www-form-urlencoded',
  };
  const post = (pairs: [string, string][], cookie: string) => new Request('http://localhost/x', {
    method: 'POST',
    headers: { ...HEAD, cookie: `__Host-sk_account=${cookie}` },
    body: new URLSearchParams(pairs).toString(),
  });

  async function webFamily() {
    const a = await adult();
    const circleId = mustId(await createCircle(db, a.id, 'The Web Meals Family', 'America/New_York'));
    const kid = await createKid(db, circleId, a.id, { firstName: 'Sam', ageGroup: '6-8', avatarId: 'dog', colour: 'teal', phone: null });
    if (typeof kid !== 'object' || kid === null) throw new Error('kid failed');
    const ctx = await kidCtx(circleId, kid.id, a.id);
    return { a, circleId, kidId: kid.id, ctx };
  }

  it('favourite create and update carry the ingredients textarea end to end', async () => {
    const { a, circleId } = await webFamily();
    const created = await createFavouriteRequest(
      post([['title', 'Pancakes'], ['ingredients', 'Eggs\nMilk\nPlain flour']], a.session),
      { db, now: T0 }, circleId,
    );
    expect(created.headers.get('location')).toContain('r=fav-added');
    const fav = (await listFavourites(db, circleId, a.id))!.find((f) => f.title === 'Pancakes')!;
    expect(fav.ingredients).toEqual(['Eggs', 'Milk', 'Plain flour']);

    const updated = await updateFavouriteRequest(
      post([['favourite_id', fav.id], ['title', 'Pancakes'], ['ingredients', 'Eggs\nOat flour']], a.session),
      { db, now: T0 }, circleId,
    );
    expect(updated.headers.get('location')).toContain('r=fav-updated');
    const after = (await listFavourites(db, circleId, a.id))!.find((f) => f.id === fav.id)!;
    expect(after.ingredients).toEqual(['Eggs', 'Oat flour']);
  });

  it('the accept form posts the ticked checklist into the grocery list', async () => {
    const { a, circleId, ctx } = await webFamily();
    const favId = mustId(await createFavourite(db, circleId, a.id, 'Pancakes', ['Eggs', 'Milk', 'Plain flour']));
    expect(await kidMealRequest(db, ctx, { favouriteId: favId, desiredDay: '2026-12-07' })).toBe('ok');
    const reqId = await pendingId(circleId, a.id);
    const res = await mealDecideRequest(
      post([
        ['request_id', reqId], ['action', 'accept'], ['plan_date', '2026-12-07'],
        ['grocery', 'Eggs'], ['grocery', 'Plain flour'], // Milk left unticked
      ], a.session),
      { db, now: T0 }, circleId,
    );
    expect(res.headers.get('location')).toContain('r=meal-accepted');
    expect(await groceryTexts(circleId)).toEqual(['Eggs', 'Plain flour']);
  });

  it('the custom accept form saves the favourite and lists the typed ingredients', async () => {
    const { a, circleId, ctx } = await webFamily();
    expect(await kidMealRequest(db, ctx, { text: 'Biryani', desiredDay: '2026-12-08' })).toBe('ok');
    const reqId = await pendingId(circleId, a.id);
    const res = await mealDecideRequest(
      post([
        ['request_id', reqId], ['action', 'accept'], ['plan_date', '2026-12-08'],
        ['custom_ingredients', 'Basmati rice\nChicken thighs\nBiryani masala'], ['save_favourite', 'on'],
      ], a.session),
      { db, now: T0 }, circleId,
    );
    expect(res.headers.get('location')).toContain('r=meal-accepted');
    const biryani = (await listFavourites(db, circleId, a.id))!.find((f) => f.title === 'Biryani')!;
    expect(biryani.ingredients).toEqual(['Basmati rice', 'Chicken thighs', 'Biryani masala']);
    expect(await groceryTexts(circleId)).toEqual(['Basmati rice', 'Chicken thighs', 'Biryani masala']);
  });
});
