// @vitest-environment node
// Family Hub Phase 2.7 — phone-calendar sync. The feed token is a credential stored only
// as a hash; resolving joins membership, so a removed member's feed dies at once; the ICS
// renderer escapes and folds per RFC 5545 and carries titles/times (and a run's driver
// state) — never a location, notes or a driver's identity.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { newTestDb } from '../helpers/test-db';
import { signUp } from '@/lib/accounts/signup';
import { hash } from '@/lib/tokens';
import { acceptInvite, createCircle, createEvent, createInvite, removeMember } from '@/lib/family-hub/repo';
import {
  buildCalendarFeed, escapeIcsText, foldIcsLine, getCalendarFeed, issueCalendarFeed,
  renderCalendarIcs, resolveCalendarFeed, type FeedEvent,
} from '@/lib/family-hub/calendar';

type TestDb = Awaited<ReturnType<typeof newTestDb>>;
let db: TestDb;
const T0 = new Date('2026-12-01T12:00:00Z');
let n = 0;

beforeAll(async () => {
  db = await newTestDb();
});
afterAll(async () => {
  await db.close();
});

async function adult(): Promise<{ id: string; email: string }> {
  const email = `cal${n++}@example.test`;
  const r = await signUp(db, { email, dateOfBirth: '1990-05-05' }, T0);
  if (r.status !== 'created') throw new Error('sign-up failed');
  return { id: r.accountId, email };
}

async function circleOf(owner: { id: string }): Promise<string> {
  const c = await createCircle(db, owner.id, 'The Calendar Family', 'America/New_York');
  if (typeof c !== 'object') throw new Error('circle failed');
  return c.id;
}

async function addMember(owner: { id: string }, circleId: string, member: { id: string; email: string }): Promise<void> {
  const inv = await createInvite(db, circleId, owner.id, member.email, T0);
  if (!inv) throw new Error('invite failed');
  const r = await acceptInvite(db, inv.token, member.id, member.email, T0);
  if (r.result !== 'joined') throw new Error('join failed');
}

const eventInput = (over: Record<string, unknown> = {}) => ({
  title: 'School pickup',
  startsAt: new Date('2026-12-05T20:00:00Z'),
  endsAt: new Date('2026-12-05T20:30:00Z'),
  recurrence: null,
  recurrenceUntil: null,
  location: 'Riverside Elementary',
  notes: 'Bring the blue form',
  isRun: true,
  driverUserId: null,
  memberIds: [],
  kidIds: [],
  ...over,
});

describe('calendar feed tokens', () => {
  it('migration applied: the feeds table exists and starts empty', async () => {
    const r = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_calendar_feeds');
    expect(r.rows[0].n).toBe(0);
  });

  it('issuing stores only the sha256 hash, never the plaintext', async () => {
    const a = await adult();
    const circleId = await circleOf(a);
    const issued = await issueCalendarFeed(db, circleId, a.id);
    expect(issued).not.toBeNull();
    expect(issued!.token).toMatch(/^[0-9a-f]{64}$/);
    const rows = await db.query<{ token_hash: string }>('SELECT token_hash FROM hub_calendar_feeds WHERE circle_id = $1', [circleId]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].token_hash).toBe(hash(issued!.token));
    expect(rows.rows[0].token_hash).not.toBe(issued!.token);
  });

  it('state is visible to the owner, invisible to a non-member; a non-member cannot issue', async () => {
    const a = await adult();
    const b = await adult();
    const circleId = await circleOf(a);
    expect(await getCalendarFeed(db, circleId, a.id)).toBeNull(); // member, no feed yet -> null state via empty
    expect(await issueCalendarFeed(db, circleId, b.id)).toBeNull();
    await issueCalendarFeed(db, circleId, a.id);
    const state = await getCalendarFeed(db, circleId, a.id);
    expect(state).not.toBeNull();
    expect(state!.regeneratedAt).toBeNull();
    expect(await getCalendarFeed(db, circleId, b.id)).toBeNull();
  });

  it('resolve works for a member; garbage and short tokens resolve to nothing', async () => {
    const a = await adult();
    const circleId = await circleOf(a);
    const issued = await issueCalendarFeed(db, circleId, a.id);
    const resolved = await resolveCalendarFeed(db, issued!.token);
    expect(resolved?.circleId).toBe(circleId);
    expect(resolved?.userId).toBe(a.id);
    expect(resolved?.circleName).toBe('The Calendar Family');
    expect(await resolveCalendarFeed(db, 'f'.repeat(64))).toBeNull();
    expect(await resolveCalendarFeed(db, 'short')).toBeNull();
    expect(await resolveCalendarFeed(db, '')).toBeNull();
  });

  it('regenerating kills the old URL immediately and stamps regenerated_at', async () => {
    const a = await adult();
    const circleId = await circleOf(a);
    const first = await issueCalendarFeed(db, circleId, a.id);
    const second = await issueCalendarFeed(db, circleId, a.id);
    expect(second!.token).not.toBe(first!.token);
    expect(await resolveCalendarFeed(db, first!.token)).toBeNull();
    expect((await resolveCalendarFeed(db, second!.token))?.circleId).toBe(circleId);
    const state = await getCalendarFeed(db, circleId, a.id);
    expect(state!.regeneratedAt).not.toBeNull();
    const rows = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_calendar_feeds WHERE circle_id = $1', [circleId]);
    expect(rows.rows[0].n).toBe(1); // still one row per (circle, member)
  });

  it("a removed member's feed stops resolving even though the row remains", async () => {
    const owner = await adult();
    const member = await adult();
    const circleId = await circleOf(owner);
    await addMember(owner, circleId, member);
    const issued = await issueCalendarFeed(db, circleId, member.id);
    expect(await resolveCalendarFeed(db, issued!.token)).not.toBeNull();
    expect(await removeMember(db, circleId, owner.id, member.id)).toBe(true);
    expect(await resolveCalendarFeed(db, issued!.token)).toBeNull();
    const rows = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_calendar_feeds WHERE circle_id = $1 AND user_id = $2', [circleId, member.id]);
    expect(rows.rows[0].n).toBe(1); // row remains; the membership join is what closes the feed
  });

  it('feeds are per circle: a token for one circle never resolves to another', async () => {
    const a = await adult();
    const c1 = await circleOf(a);
    const c2 = await circleOf(a);
    const t1 = await issueCalendarFeed(db, c1, a.id);
    const t2 = await issueCalendarFeed(db, c2, a.id);
    expect((await resolveCalendarFeed(db, t1!.token))?.circleId).toBe(c1);
    expect((await resolveCalendarFeed(db, t2!.token))?.circleId).toBe(c2);
  });
});

describe('feed content', () => {
  it('renders the window: recent and upcoming events in, long-past one-offs out, weekly series kept', async () => {
    const a = await adult();
    const circleId = await circleOf(a);
    const now = new Date('2026-12-01T12:00:00Z');
    await createEvent(db, circleId, a.id, eventInput({ title: 'Dentist, check-up; bring card', startsAt: new Date('2026-12-03T15:00:00Z'), endsAt: new Date('2026-12-03T15:30:00Z'), isRun: false }));
    await createEvent(db, circleId, a.id, eventInput({ title: 'Ancient history', startsAt: new Date('2026-08-01T15:00:00Z'), endsAt: new Date('2026-08-01T15:30:00Z'), isRun: false }));
    await createEvent(db, circleId, a.id, eventInput({ title: 'Weekly swim run', recurrence: 'weekly', recurrenceUntil: new Date('2027-01-29T00:00:00Z'), startsAt: new Date('2026-10-02T21:00:00Z'), endsAt: new Date('2026-10-02T21:30:00Z') }));
    const issued = await issueCalendarFeed(db, circleId, a.id);
    const feed = await buildCalendarFeed(db, issued!.token, now);
    expect(feed).not.toBeNull();
    const ics = feed!.ics;
    expect(ics).toContain('SUMMARY:Dentist\\, check-up\\; bring card');
    expect(ics).not.toContain('Ancient history');
    expect(ics).toContain('SUMMARY:Weekly swim run');
    expect(ics).toContain('RRULE:FREQ=WEEKLY;UNTIL=20270129T235959Z');
    // Privacy: the location and notes stored on these events never reach the feed.
    expect(ics).not.toContain('Riverside');
    expect(ics).not.toContain('blue form');
    expect(ics).not.toContain('LOCATION');
    // The uncovered run asks for a driver; the fetch stamped last_accessed_at.
    expect(ics).toContain('DESCRIPTION:Family Hub run — Driver needed');
    const state = await getCalendarFeed(db, circleId, a.id);
    expect(state!.lastAccessedAt).not.toBeNull();
  });

  it('a covered run says the driver is sorted and names nobody', async () => {
    const a = await adult();
    const circleId = await circleOf(a);
    await createEvent(db, circleId, a.id, eventInput({ driverUserId: a.id }));
    const issued = await issueCalendarFeed(db, circleId, a.id);
    const feed = await buildCalendarFeed(db, issued!.token, new Date('2026-12-01T12:00:00Z'));
    expect(feed!.ics).toContain('DESCRIPTION:Family Hub run — Driver sorted');
    expect(feed!.ics).not.toContain(a.email);
  });

  it('an unknown token builds nothing (the route turns this into a 404)', async () => {
    expect(await buildCalendarFeed(db, 'e'.repeat(64), new Date())).toBeNull();
  });
});

const feedEvent = (over: Partial<FeedEvent> = {}): FeedEvent => ({
  id: '123e4567-e89b-12d3-a456-426614174000',
  title: 'Piano lesson',
  startsAt: new Date('2026-12-05T20:00:00Z'),
  endsAt: new Date('2026-12-05T20:45:00Z'),
  recurrence: null,
  recurrenceUntil: null,
  isRun: false,
  runStatus: null,
  updatedAt: new Date('2026-12-01T09:30:15Z'),
  ...over,
});

describe('ICS rendering', () => {
  it('escapes backslash, semicolon, comma and newlines in text values', () => {
    expect(escapeIcsText('a\\b;c,d\ne')).toBe('a\\\\b\\;c\\,d\\ne');
    const ics = renderCalendarIcs('Fam, Inc.', [feedEvent({ title: 'Art; craft, day' })]);
    expect(ics).toContain('SUMMARY:Art\\; craft\\, day');
    expect(ics).toContain('X-WR-CALNAME:Fam\\, Inc. — SparkKindly');
  });

  it('emits UTC times, a stable UID, DTSTAMP and a SEQUENCE from updated_at', () => {
    const ics = renderCalendarIcs('Fam', [feedEvent()]);
    expect(ics).toContain('UID:123e4567-e89b-12d3-a456-426614174000@sparkkindly.com');
    expect(ics).toContain('DTSTART:20261205T200000Z');
    expect(ics).toContain('DTEND:20261205T204500Z');
    expect(ics).toContain('DTSTAMP:20261201T093015Z');
    expect(ics).toContain(`SEQUENCE:${Math.floor(new Date('2026-12-01T09:30:15Z').getTime() / 1000)}`);
    expect(ics).toContain('X-PUBLISHED-TTL:PT1H');
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics).not.toContain('RRULE');
  });

  it('a plain event is described as a Family Hub event', () => {
    expect(renderCalendarIcs('Fam', [feedEvent()])).toContain('DESCRIPTION:Family Hub event');
  });

  it('folds long lines at 75 octets and unfolds back to the original', () => {
    const line = `SUMMARY:${'x'.repeat(200)}`;
    const folded = foldIcsLine(line);
    const physical = folded.split('\r\n');
    expect(physical.length).toBeGreaterThan(1);
    for (const p of physical) expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(line);
    expect(foldIcsLine('BEGIN:VCALENDAR')).toBe('BEGIN:VCALENDAR');
  });

  it('never splits a multi-byte character across a fold', () => {
    const line = `SUMMARY:${'—'.repeat(40)}`; // each em dash is 3 UTF-8 octets
    const folded = foldIcsLine(line);
    for (const p of folded.split('\r\n')) {
      expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(75);
      expect(p).not.toContain('�');
    }
    expect(folded.replace(/\r\n /g, '')).toBe(line);
    // And the full render keeps every physical line within the limit too.
    const ics = renderCalendarIcs('Fam', [feedEvent({ title: 'Réunion — planification '.repeat(6) })]);
    for (const p of ics.split('\r\n')) expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(75);
  });
});
