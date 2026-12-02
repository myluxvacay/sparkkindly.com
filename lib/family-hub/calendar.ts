// Family Hub phone-calendar sync (Phase 2.7, scope §5): a subscribable iCal feed per
// (circle, adult member). Calendar apps fetch the feed URL without a session, so the
// token in the URL is the credential — it is stored only as a sha256 hash (lib/tokens,
// the hub_circle_invites discipline) and the plaintext is shown to the member exactly
// once, at create/regenerate time, via a URL fragment that never reaches a server.
// Membership is enforced twice: issuing requires membership (checked here), and every
// feed read joins hub_circle_members, so a removed member's feed stops working at once
// even though the row outlives them until the account or circle is deleted.
//
// The feed is a one-way mirror: it carries the event title and times, and for runs a
// driver state ("Driver needed" / "Driver sorted" / "Run done"). Accounts have no
// display names, so — exactly as Web Push decided (lib/family-hub/push.ts) — the feed
// never names the driver, and it never carries a location, notes or any other detail.
// Changes are made in the Hub; calendar apps re-fetch on their own schedule.
// No Next.js imports. Verified by tests/unit/family-hub-calendar.test.ts.
import type { Db, Queryable } from '@/lib/db';
import { hash, newToken } from '@/lib/tokens';
import { memberRole } from './repo';

export type CalendarFeedState = { createdAt: Date; regeneratedAt: Date | null; lastAccessedAt: Date | null };

// Whether this member has a feed for the circle, and its bookkeeping — never the token
// or its hash. Null for a non-member (the same "does not exist" answer as everywhere).
export async function getCalendarFeed(db: Queryable, circleId: string, userId: string): Promise<CalendarFeedState | null> {
  if (!(await memberRole(db, circleId, userId))) return null;
  const r = await db.query<{ created_at: string; regenerated_at: string | null; last_accessed_at: string | null }>(
    'SELECT created_at, regenerated_at, last_accessed_at FROM hub_calendar_feeds WHERE circle_id = $1 AND user_id = $2',
    [circleId, userId],
  );
  const x = r.rows[0];
  return x
    ? {
        createdAt: new Date(x.created_at),
        regeneratedAt: x.regenerated_at ? new Date(x.regenerated_at) : null,
        lastAccessedAt: x.last_accessed_at ? new Date(x.last_accessed_at) : null,
      }
    : null;
}

// Create the member's feed, or regenerate it: one row per (circle, member), and issuing
// replaces the stored hash so the previous URL dies immediately. Returns the plaintext
// token exactly once (the caller puts it in a URL fragment); null for a non-member.
export async function issueCalendarFeed(db: Db, circleId: string, userId: string): Promise<{ token: string } | null> {
  if (!(await memberRole(db, circleId, userId))) return null;
  const token = newToken();
  await db.query(
    `INSERT INTO hub_calendar_feeds (circle_id, user_id, token_hash) VALUES ($1, $2, $3)
     ON CONFLICT (circle_id, user_id) DO UPDATE
       SET token_hash = EXCLUDED.token_hash, regenerated_at = now(), last_accessed_at = NULL`,
    [circleId, userId, hash(token)],
  );
  return { token };
}

export type ResolvedFeed = { circleId: string; userId: string; circleName: string };

// Resolve a presented token to its circle — only while the owner is still a member.
// Every failure (unknown token, removed member, malformed input) is the same null, so
// a fetch never reveals which part failed. A successful resolve stamps last_accessed_at
// (best-effort: a failed stamp must not break the family's calendar).
export async function resolveCalendarFeed(db: Db, token: string): Promise<ResolvedFeed | null> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
  const tokenHash = hash(token);
  const r = await db.query<{ id: string; circle_id: string; user_id: string; circle_name: string }>(
    `SELECT f.id, f.circle_id, f.user_id, c.name AS circle_name FROM hub_calendar_feeds f
     JOIN hub_circles c ON c.id = f.circle_id
     JOIN hub_circle_members m ON m.circle_id = f.circle_id AND m.user_id = f.user_id
     WHERE f.token_hash = $1`,
    [tokenHash],
  );
  const x = r.rows[0];
  if (!x) return null;
  try {
    // Throttled to one stamp per quarter hour: this write sits on an unauthenticated
    // read path that calendar apps poll, so it must stay cheap (review, Phase 2.7).
    await db.query(
      "UPDATE hub_calendar_feeds SET last_accessed_at = now() WHERE id = $1 AND (last_accessed_at IS NULL OR last_accessed_at < now() - interval '15 minutes')",
      [x.id],
    );
  } catch {
    // best-effort bookkeeping only
  }
  return { circleId: x.circle_id, userId: x.user_id, circleName: x.circle_name };
}

// ---- Feed rendering ----

export type FeedEvent = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  recurrence: 'weekly' | null;
  recurrenceUntil: Date | null;
  isRun: boolean;
  runStatus: 'covered' | 'uncovered' | 'done' | null;
  updatedAt: Date;
};

// The feed window: a month of history (so a phone that was offline still reconciles)
// and a year ahead.
export const feedWindow = (now: Date): { from: Date; to: Date } => ({
  from: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
  to: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000),
});

// The circle's events for the feed. Deliberately NOT repo.loadEvents: the feed needs
// updated_at (for DTSTAMP/SEQUENCE) and must never touch location/notes/participants.
export async function listFeedEvents(db: Queryable, circleId: string, from: Date, to: Date): Promise<FeedEvent[]> {
  const r = await db.query<{
    id: string; title: string; starts_at: string; ends_at: string; recurrence: 'weekly' | null;
    recurrence_until: string | null; is_run: boolean; run_status: FeedEvent['runStatus']; updated_at: string;
  }>(
    `SELECT id, title, starts_at, ends_at, recurrence, recurrence_until, is_run, run_status, updated_at
     FROM hub_events WHERE circle_id = $1 AND starts_at < $3 AND (recurrence IS NOT NULL OR ends_at > $2)
       AND (recurrence IS NULL OR recurrence_until IS NULL OR recurrence_until >= $2::date)
     ORDER BY starts_at`,
    [circleId, from.toISOString(), to.toISOString()],
  );
  return r.rows.map((x) => ({
    id: x.id,
    title: x.title,
    startsAt: new Date(x.starts_at),
    endsAt: new Date(x.ends_at),
    recurrence: x.recurrence,
    recurrenceUntil: x.recurrence_until ? new Date(x.recurrence_until) : null,
    isRun: x.is_run,
    runStatus: x.run_status,
    updatedAt: new Date(x.updated_at),
  }));
}

const pad = (n: number): string => String(n).padStart(2, '0');

// iCalendar UTC timestamp: YYYYMMDDTHHMMSSZ.
export function icsUtc(d: Date): string {
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

const icsDate = (d: Date): string => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;

// RFC 5545 text escaping: backslash first, then the structural characters and newlines.
export function escapeIcsText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

// Fold a content line to at most 75 octets per physical line (RFC 5545 §3.1), breaking
// on UTF-8 character boundaries so a multi-byte character is never split in half.
// Continuation lines start with one space, which counts toward their 75 octets.
export function foldIcsLine(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let start = 0;
  let budget = 75;
  while (start < bytes.length) {
    let end = Math.min(start + budget, bytes.length);
    if (end < bytes.length) {
      // Back off to a character boundary: a continuation byte (10xxxxxx) means the cut
      // would split a character.
      while (end > start && (bytes[end] & 0xc0) === 0x80) end--;
    }
    parts.push(decoder.decode(bytes.subarray(start, end)));
    start = end;
    budget = 74; // the leading space takes one octet
  }
  return parts.join('\r\n ');
}

const descriptionFor = (e: FeedEvent): string => {
  if (!e.isRun) return 'Family Hub event';
  if (e.runStatus === 'done') return 'Family Hub run — Run done';
  if (e.runStatus === 'covered') return 'Family Hub run — Driver sorted';
  // 'uncovered' — and the fallback for any unexpected state — asks for a driver:
  // when in doubt the feed fails toward visibility, never toward "sorted".
  return 'Family Hub run — Driver needed';
};

// Render the whole calendar. A weekly series is one VEVENT carrying an RRULE (the Hub
// has no per-occurrence overrides, so the series is the truth); every VEVENT's UID is
// stable per event and its SEQUENCE derives from updated_at, so an edit in the Hub
// supersedes the copy a calendar app already holds.
export function renderCalendarIcs(circleName: string, events: FeedEvent[]): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SparkKindly//Family Hub//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(`${circleName} — SparkKindly`)}`,
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of events) {
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${e.id}@sparkkindly.com`);
    lines.push(`DTSTAMP:${icsUtc(e.updatedAt)}`);
    lines.push(`SEQUENCE:${Math.floor(e.updatedAt.getTime() / 1000)}`);
    lines.push(`DTSTART:${icsUtc(e.startsAt)}`);
    lines.push(`DTEND:${icsUtc(e.endsAt)}`);
    if (e.recurrence === 'weekly') {
      // UNTIL must be a UTC date-time because DTSTART is one (RFC 5545 §3.3.10); the
      // stored recurrence_until is a plain date, so it becomes the end of that UTC day.
      lines.push(`RRULE:FREQ=WEEKLY${e.recurrenceUntil ? `;UNTIL=${icsDate(e.recurrenceUntil)}T235959Z` : ''}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(e.title)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descriptionFor(e))}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

// Resolve + window + render in one call for the route handler. Null = 404.
export async function buildCalendarFeed(db: Db, token: string, now: Date): Promise<{ circleName: string; ics: string } | null> {
  const resolved = await resolveCalendarFeed(db, token);
  if (!resolved) return null;
  const { from, to } = feedWindow(now);
  const events = await listFeedEvents(db, resolved.circleId, from, to);
  return { circleName: resolved.circleName, ics: renderCalendarIcs(resolved.circleName, events) };
}
