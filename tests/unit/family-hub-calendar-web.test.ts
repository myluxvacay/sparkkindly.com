// @vitest-environment node
// Family Hub Phase 2.7 POSTs: the calendar-feed create/regenerate handler inherits the
// Hub's web rules (Origin first, account only from the session, a child "playing as"
// context refused, a circle id in the path buys a non-member nothing) — and create must
// never rotate an existing link: only the confirmed regenerate may.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { newTestDb } from '../helpers/test-db';
import { signUp } from '@/lib/accounts/signup';
import { consumeAccountLink, requestAccountLink } from '@/lib/accounts/sessions';
import { createChildProfile } from '@/lib/accounts/children';
import { switchToProfile } from '@/lib/accounts/context';
import { calendarFeedRequest } from '@/lib/family-hub/calendar-web';
import { createCircle } from '@/lib/family-hub/repo';
import { getCalendarFeed, resolveCalendarFeed } from '@/lib/family-hub/calendar';

type TestDb = Awaited<ReturnType<typeof newTestDb>>;
let db: TestDb;
const NOW = new Date('2026-12-01T12:00:00Z');
const HEAD = {
  host: 'staging.sparkkindly.com',
  origin: 'https://staging.sparkkindly.com',
  'content-type': 'application/x-www-form-urlencoded',
};
let n = 0;

beforeAll(async () => {
  vi.stubEnv('ACCOUNTS_ENABLED', 'true');
  db = await newTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

const post = (body: Record<string, string>, opts: { cookie?: string; origin?: string | null } = {}) => {
  const headers: Record<string, string> = { ...HEAD };
  if (opts.origin === null) delete headers.origin;
  else if (opts.origin) headers.origin = opts.origin;
  if (opts.cookie) headers.cookie = `__Host-sk_account=${opts.cookie}`;
  return new Request('http://localhost/x', { method: 'POST', headers, body: new URLSearchParams(body).toString() });
};

async function account(): Promise<{ id: string; email: string; session: string }> {
  const email = `calweb${n++}@example.test`;
  const r = await signUp(db, { email, dateOfBirth: '1990-05-05' }, NOW);
  if (r.status !== 'created') throw new Error('sign-up failed');
  const session = (await consumeAccountLink(db, (await requestAccountLink(db, email, {}, NOW))!, NOW))!;
  return { id: r.accountId, email, session };
}

async function circleOf(owner: { id: string }): Promise<string> {
  const c = await createCircle(db, owner.id, 'The Web Calendar Family', 'UTC');
  if (typeof c !== 'object' || c === null) throw new Error('circle failed');
  return c.id;
}

const tokenOf = (res: Response): string => {
  const m = /#c=([0-9a-f]{64})/.exec(res.headers.get('location') ?? '');
  if (!m) throw new Error(`no token fragment in ${res.headers.get('location')}`);
  return m[1];
};

describe('calendar feed web handler', () => {
  it('no Origin is 403; no session goes to sign-in', async () => {
    const a = await account();
    const circleId = await circleOf(a);
    const bad = await calendarFeedRequest(post({ action: 'create' }, { cookie: a.session, origin: null }), { db, now: NOW }, circleId);
    expect(bad.status).toBe(403);
    const anon = await calendarFeedRequest(post({ action: 'create' }), { db, now: NOW }, circleId);
    expect(anon.status).toBe(303);
    expect(anon.headers.get('location')).toBe('/account/sign-in/');
    expect(await getCalendarFeed(db, circleId, a.id)).toBeNull();
  });

  it('a member creates a feed; the token arrives once, in the redirect fragment, and resolves', async () => {
    const a = await account();
    const circleId = await circleOf(a);
    const res = await calendarFeedRequest(post({ action: 'create' }, { cookie: a.session }), { db, now: NOW }, circleId);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain(`?r=cal-created#c=`);
    const token = tokenOf(res);
    expect((await resolveCalendarFeed(db, token))?.circleId).toBe(circleId);
  });

  it('create NEVER rotates an existing link (M1): a replayed create leaves the live token working', async () => {
    const a = await account();
    const circleId = await circleOf(a);
    const first = await calendarFeedRequest(post({ action: 'create' }, { cookie: a.session }), { db, now: NOW }, circleId);
    const liveToken = tokenOf(first);
    const replay = await calendarFeedRequest(post({ action: 'create' }, { cookie: a.session }), { db, now: NOW }, circleId);
    expect(replay.status).toBe(303);
    expect(replay.headers.get('location')).toContain('?r=cal-exists');
    expect(replay.headers.get('location')).not.toContain('#c=');
    expect((await resolveCalendarFeed(db, liveToken))?.circleId).toBe(circleId);
  });

  it('regenerate rotates: the old token dies and the new one resolves', async () => {
    const a = await account();
    const circleId = await circleOf(a);
    const first = await calendarFeedRequest(post({ action: 'create' }, { cookie: a.session }), { db, now: NOW }, circleId);
    const oldToken = tokenOf(first);
    const regen = await calendarFeedRequest(post({ action: 'regenerate' }, { cookie: a.session }), { db, now: NOW }, circleId);
    expect(regen.headers.get('location')).toContain('?r=cal-regenerated#c=');
    const newToken = tokenOf(regen);
    expect(newToken).not.toBe(oldToken);
    expect(await resolveCalendarFeed(db, oldToken)).toBeNull();
    expect((await resolveCalendarFeed(db, newToken))?.circleId).toBe(circleId);
  });

  it("a non-member POSTing to another circle gets cal-no and creates nothing; a bad action is cal-no", async () => {
    const a = await account();
    const b = await account();
    const circleId = await circleOf(a);
    const r = await calendarFeedRequest(post({ action: 'create' }, { cookie: b.session }), { db, now: NOW }, circleId);
    expect(r.headers.get('location')).toContain('?r=cal-no');
    expect(await getCalendarFeed(db, circleId, b.id)).toBeNull();
    const bad = await calendarFeedRequest(post({ action: 'delete' }, { cookie: a.session }), { db, now: NOW }, circleId);
    expect(bad.headers.get('location')).toContain('?r=cal-no');
    expect(await getCalendarFeed(db, circleId, a.id)).toBeNull();
  });

  it('a child ("playing as") context is refused with 403', async () => {
    const a = await account();
    const circleId = await circleOf(a);
    const p = await createChildProfile(db, a.id, { displayName: 'Mia', ageBand: '6-9', guardianConfirmed: 'on', pin: '1234' }, NOW);
    if (!('profileId' in p)) throw new Error('child profile failed');
    expect(await switchToProfile(db, a.session, p.profileId, NOW)).toBe(true);
    const r = await calendarFeedRequest(post({ action: 'create' }, { cookie: a.session }), { db, now: NOW }, circleId);
    expect(r.status).toBe(403);
    expect(await getCalendarFeed(db, circleId, a.id)).toBeNull();
  });
});
