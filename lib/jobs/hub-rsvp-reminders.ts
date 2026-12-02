// The Family Hub celebration auto-reminder (Phase 2.8): once per UTC hour the worker
// runs it through runJob when the Hub is on. A celebration whose host switched on
// auto_remind gets ONE automatic reminder round, three days before it starts: the
// claim is the hub_event_invites.auto_reminded_at stamp, taken per event with a
// conditional UPDATE before any mail is composed, so a rerun or a second worker can
// never remind twice. The mails themselves go through remindNonResponders (the same
// code as the host's one-tap button, with its per-guest daily cooldown). It refuses
// when the worker and database clocks disagree (lib/jobs/guards.ts). Counts only in
// the result — never an address. No Next.js imports; verified by
// tests/unit/family-hub-celebrations.test.ts.
import type { Db, Queryable } from '@/lib/db';
import type { EmailMessage } from '@/lib/email';
import type { EnvLike } from '@/lib/env';
import { linkBase } from '@/lib/admin/sessions';
import { remindNonResponders } from '@/lib/family-hub/celebrations';
import { clockSkewed, type DbNow } from './guards';

export const RSVP_REMINDER_CAP = { events: 50 } as const;
export type HubRsvpReminderResult = { events: number; sent: number; failed: number };
type Opts = { env: EnvLike; cap?: { events: number }; dbNow?: DbNow };

export async function claimHubRsvpReminders(db: Queryable, now: Date): Promise<boolean> {
  const r = await db.query(
    "INSERT INTO job_runs (job, run_key) VALUES ('hub-rsvp-reminders', $1) ON CONFLICT DO NOTHING RETURNING run_key",
    [now.toISOString().slice(0, 13)],
  );
  return r.rows.length === 1;
}

export async function runHubRsvpReminders(
  db: Db,
  now: Date,
  send: (m: EmailMessage) => Promise<unknown>,
  o: Opts,
): Promise<HubRsvpReminderResult> {
  const result: HubRsvpReminderResult = { events: 0, sent: 0, failed: 0 };
  if (await clockSkewed(db, 'hub-rsvp-reminders', now, o.dbNow)) return result;
  const cap = o.cap ?? RSVP_REMINDER_CAP;
  // Due: the event starts within the next three days (and has not started), the host
  // opted in, and no automatic round has been claimed for it yet.
  const due = await db.query<{ event_id: string }>(
    `SELECT i.event_id FROM hub_event_invites i JOIN hub_events e ON e.id = i.event_id
     WHERE e.auto_remind AND i.auto_reminded_at IS NULL
       AND e.starts_at > $1 AND e.starts_at <= $2
     ORDER BY e.starts_at LIMIT $3`,
    [now.toISOString(), new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString(), cap.events],
  );
  const base = linkBase(o.env);
  for (const { event_id } of due.rows) {
    // Claim first: the stamp lands even if every send then fails — a failed round is
    // reported in the result, and the host's own Remind button remains as the retry.
    const claim = await db.query(
      'UPDATE hub_event_invites SET auto_reminded_at = $2 WHERE event_id = $1 AND auto_reminded_at IS NULL RETURNING event_id',
      [event_id, now.toISOString()],
    );
    if (claim.rowCount !== 1) continue;
    result.events++;
    const r = await remindNonResponders(db, event_id, base, send, now, o.env);
    result.sent += r.sent;
    result.failed += r.failed;
  }
  return result;
}
