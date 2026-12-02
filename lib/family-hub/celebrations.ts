// Family Hub Phase 2.8 — celebrations: guest invites, RSVPs, host emails and the photo
// album's data side (bytes live in lib/family-hub/photos.ts). Guests are NOT accounts
// and NOT circle members: two bearer credentials reach the guest surface, and both are
// stored only as sha256 hashes (the hub_circle_invites discipline).
//
//   - The invite token (one per celebration, hub_event_invites) opens the shared guest
//     page: event title, date/time, place and the host's guest_note — never the private
//     notes column, never circle data. It is shown to the host exactly once.
//   - A guest token (one per guest row) is the guest's personal link, emailed with the
//     invitation. It identifies exactly one guest of exactly one event.
//
// Regenerating the invite bumps hub_event_invites.generation; guest rows remember the
// generation their token was issued under and a guest token resolves only while its
// generation is current — so a regeneration retires every previously shared and
// emailed link at once, while the recorded answers stay on the host's dashboard.
// Revoking deletes the invite row and every link dies with it.
//
// Guest identity on the shared page, in order: a personal guest token (link or the
// binding cookie) always wins. Without one, a submitted name may CLAIM a row that has
// not answered yet (so a guest who lost their email can still reply); a name that
// already answered is refused ('name-taken') — a shared link must never let one guest
// overwrite another's answer. Every accepted answer (re)binds the browser cookie.
//
// A guest token is never stored — not even as a rebuildable secret. It is DERIVED:
// HMAC-SHA256 under UNSUBSCRIBE_SECRET (the email secret; the lib/accounts/unsubscribe
// and lib/circles/invite-guard pattern) over the guest row id and the invite
// generation, and only its sha256 hash is stored, exactly like a random token. Any
// mail the system sends — invitation, reminder, re-invitation — therefore carries
// the guest's EXISTING personal link: reminders never rotate it (owner fix, Dec 1,
// 2026 — a guest opening the invitation after a reminder landed on a dead link).
// The link changes only when the host regenerates the invite (the generation in
// the derivation moves) and dies on revoke / de-celebration, as before.
//
// Email goes through the injected `send` (the worker/circle-mail convention) so tests
// never touch MailerSend. A failed notification never fails the RSVP it reports.
// No Next.js imports. Verified by tests/unit/family-hub-celebrations.test.ts.
import { createHmac, randomUUID } from 'node:crypto';
import type { Db, Queryable } from '@/lib/db';
import { isUuid } from '@/lib/accounts/pin';
import { hash, newToken } from '@/lib/tokens';
import type { EmailMessage } from '@/lib/email';
import type { EnvLike } from '@/lib/env';
import { cleanName } from './rules';

// The celebration kinds (mirrors the union in ./repo — defined here too because
// this module must not import repo.ts: repo pulls in the push stack, whose
// dependencies import bare Node builtins and would break the worker bundle).
export type CelebrationType = 'birthday' | 'graduation' | 'party' | 'other';

export type SendFn = (m: EmailMessage) => Promise<unknown>;

export const GUEST_LIMITS = {
  guestsPerEvent: 200,
  emailsPerInviteBatch: 50,
  invitesPerAccountPerDay: 200,
  hostNotificationsPerEventPerHour: 20,
  remindersPerAction: 100,
  reminderCooldownMs: 24 * 60 * 60 * 1000,
  photosPerEvent: 50,
} as const;

export type GuestStatus = 'invited' | 'attending' | 'declined' | 'maybe';
export type AnswerStatus = Exclude<GuestStatus, 'invited'>;

export type Guest = {
  id: string;
  name: string;
  email: string | null;
  status: GuestStatus;
  partySize: number | null;
  note: string | null;
  hasPersonalLink: boolean;
  invitedAt: Date | null;
  respondedAt: Date | null;
  remindedAt: Date | null;
};

// Everything a guest may ever see. Deliberately NOT HubEvent: no private notes, no
// participants, no circle membership — title, when, where, the guest note, and the
// circle's time zone to render them in.
export type GuestEventView = {
  eventId: string;
  circleId: string;
  hostUserId: string;
  title: string;
  celebrationType: CelebrationType;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  guestNote: string | null;
  timeZone: string;
  hasPassed: boolean;
  // Phase 2.10: the host's switch for partner gift cards on the guest page.
  // The view carries ONLY the boolean — the cards themselves are public
  // partner data, fetched separately, and only when this is true.
  showGiftIdeas: boolean;
};

export type InviteState = { createdAt: Date; regeneratedAt: Date | null; autoRemindedAt: Date | null; generation: number };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const cleanEmail = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return s.length >= 3 && s.length <= 254 && EMAIL_RE.test(s) ? s : null;
};

export const formatWhen = (startsAt: Date, endsAt: Date, tz: string): string => {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(startsAt);
  const time = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(d);
  return `${day}, ${time(startsAt)} – ${time(endsAt)}`;
};

// ---- Member-side gate ----

// The celebration behind a member-scoped call, or null: non-member, missing event and
// "not a celebration" all read the same. Implemented directly (not via repo.ts) for
// the worker-bundle reason noted at the CelebrationType definition.
export type Celebration = {
  id: string;
  circleId: string;
  createdBy: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  celebrationType: CelebrationType;
  guestNote: string | null;
  autoRemind: boolean;
  showGiftIdeas: boolean;
};

export async function getCelebration(db: Queryable, circleId: string, userId: string, eventId: string): Promise<Celebration | null> {
  if (!isUuid(eventId)) return null;
  const member = await db.query('SELECT 1 FROM hub_circle_members WHERE circle_id = $1 AND user_id = $2', [circleId, userId]);
  if (!member.rows[0]) return null;
  const r = await db.query<{
    id: string; circle_id: string; created_by: string; title: string; starts_at: string; ends_at: string;
    location: string | null; celebration_type: CelebrationType; guest_note: string | null; auto_remind: boolean;
    show_gift_ideas: boolean;
  }>(
    `SELECT id, circle_id, created_by, title, starts_at, ends_at, location, celebration_type, guest_note, auto_remind, show_gift_ideas
     FROM hub_events WHERE circle_id = $1 AND id = $2 AND celebration_type IS NOT NULL`,
    [circleId, eventId],
  );
  const x = r.rows[0];
  if (!x) return null;
  return {
    id: x.id, circleId: x.circle_id, createdBy: x.created_by, title: x.title,
    startsAt: new Date(x.starts_at), endsAt: new Date(x.ends_at), location: x.location,
    celebrationType: x.celebration_type, guestNote: x.guest_note, autoRemind: x.auto_remind,
    showGiftIdeas: x.show_gift_ideas,
  };
}

// The host's gift-ideas switch (Phase 2.10). Member-scoped like every
// celebration write: a non-member's update touches nothing and reads as false.
export async function setShowGiftIdeas(db: Db, circleId: string, userId: string, eventId: string, on: boolean): Promise<boolean> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return false;
  const r = await db.query('UPDATE hub_events SET show_gift_ideas = $3 WHERE circle_id = $1 AND id = $2', [circleId, eventId, on]);
  return (r.rowCount ?? 0) === 1;
}

async function hostEmail(db: Queryable, userId: string): Promise<string | null> {
  const r = await db.query<{ email: string }>('SELECT email FROM accounts WHERE id = $1', [userId]);
  return r.rows[0]?.email ?? null;
}

// ---- Invite link ----

export async function getInviteState(db: Queryable, circleId: string, userId: string, eventId: string): Promise<InviteState | null> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return null;
  const r = await db.query<{ created_at: string; regenerated_at: string | null; auto_reminded_at: string | null; generation: number }>(
    'SELECT created_at, regenerated_at, auto_reminded_at, generation FROM hub_event_invites WHERE event_id = $1',
    [eventId],
  );
  const x = r.rows[0];
  return x
    ? {
        createdAt: new Date(x.created_at),
        regeneratedAt: x.regenerated_at ? new Date(x.regenerated_at) : null,
        autoRemindedAt: x.auto_reminded_at ? new Date(x.auto_reminded_at) : null,
        generation: x.generation,
      }
    : null;
}

// Create refuses when an invite already exists (a replayed form must never silently
// kill links already shared); only the explicit regenerate rotates the token — and
// bumps the generation, retiring every guest token issued so far. The plaintext is
// returned exactly once; null for a non-member / non-celebration.
export async function issueInvite(db: Db, circleId: string, userId: string, eventId: string, regenerate: boolean): Promise<{ token: string } | null> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return null;
  const token = newToken();
  if (regenerate) {
    const r = await db.query(
      `INSERT INTO hub_event_invites (event_id, token_hash, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (event_id) DO UPDATE
         SET token_hash = EXCLUDED.token_hash, generation = hub_event_invites.generation + 1,
             regenerated_at = now(), auto_reminded_at = NULL
       RETURNING event_id`,
      [eventId, hash(token), userId],
    );
    return r.rowCount === 1 ? { token } : null;
  }
  const r = await db.query(
    'INSERT INTO hub_event_invites (event_id, token_hash, created_by) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING RETURNING event_id',
    [eventId, hash(token), userId],
  );
  return r.rowCount === 1 ? { token } : null;
}

export async function revokeInvite(db: Db, circleId: string, userId: string, eventId: string): Promise<boolean> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return false;
  const r = await db.query('DELETE FROM hub_event_invites WHERE event_id = $1', [eventId]);
  return r.rowCount === 1;
}

// ---- Guest-side resolution ----

type InviteRow = { event_id: string; generation: number };

// Every failure (unknown, revoked, malformed) is the same null.
async function inviteByToken(db: Queryable, token: string): Promise<InviteRow | null> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
  const r = await db.query<InviteRow>('SELECT event_id, generation FROM hub_event_invites WHERE token_hash = $1', [hash(token)]);
  return r.rows[0] ?? null;
}

export async function guestEventView(db: Queryable, token: string, now: Date): Promise<GuestEventView | null> {
  const r = await resolveInviteFull(db, token, now);
  return r?.view ?? null;
}

// The shared-page resolver: view + the invite generation an RSVP must be written
// under (submitRsvp re-checks it in its transaction).
export async function resolveInviteFull(db: Queryable, token: string, now: Date): Promise<{ view: GuestEventView; generation: number } | null> {
  const inv = await inviteByToken(db, token);
  if (!inv) return null;
  const view = await viewOf(db, inv.event_id, now);
  return view ? { view, generation: inv.generation } : null;
}

async function viewOf(db: Queryable, eventId: string, now: Date): Promise<GuestEventView | null> {
  const r = await db.query<{
    id: string; circle_id: string; created_by: string; title: string; celebration_type: CelebrationType;
    starts_at: string; ends_at: string; location: string | null; guest_note: string | null; time_zone: string;
    show_gift_ideas: boolean;
  }>(
    `SELECT e.id, e.circle_id, e.created_by, e.title, e.celebration_type, e.starts_at, e.ends_at, e.location, e.guest_note, c.time_zone, e.show_gift_ideas
     FROM hub_events e JOIN hub_circles c ON c.id = e.circle_id
     WHERE e.id = $1 AND e.celebration_type IS NOT NULL`,
    [eventId],
  );
  const x = r.rows[0];
  if (!x) return null;
  return {
    eventId: x.id,
    circleId: x.circle_id,
    hostUserId: x.created_by,
    title: x.title,
    celebrationType: x.celebration_type,
    startsAt: new Date(x.starts_at),
    endsAt: new Date(x.ends_at),
    location: x.location,
    guestNote: x.guest_note,
    timeZone: x.time_zone,
    hasPassed: new Date(x.ends_at) <= now,
    showGiftIdeas: x.show_gift_ideas,
  };
}

type GuestRow = {
  id: string; event_id: string; name: string; email: string | null; status: GuestStatus;
  party_size: number | null; note: string | null; guest_token_hash: string | null; generation: number;
  invited_at: string | null; responded_at: string | null; reminded_at: string | null; host_notified_at: string | null;
};

const guestOf = (x: GuestRow): Guest => ({
  id: x.id,
  name: x.name,
  email: x.email,
  status: x.status,
  partySize: x.party_size,
  note: x.note,
  hasPersonalLink: x.guest_token_hash !== null,
  invitedAt: x.invited_at ? new Date(x.invited_at) : null,
  respondedAt: x.responded_at ? new Date(x.responded_at) : null,
  remindedAt: x.reminded_at ? new Date(x.reminded_at) : null,
});

const GUEST_COLS = 'id, event_id, name, email, status, party_size, note, guest_token_hash, generation, invited_at, responded_at, reminded_at, host_notified_at';
// Qualified variant for the queries that JOIN hub_event_invites (both tables carry id/event_id).
const GUEST_COLS_Q = GUEST_COLS.split(', ').map((c) => `hub_event_guests.${c}`).join(', ');

// The guest's personal-link token, derived — never stored, never random. Same shape
// as a random token (64 hex chars); only its sha256 hash is kept on the guest row.
// Null without a usable secret (at least 32 characters, the unsubscribe/invite-guard
// rule): no link is minted then, and callers treat that as "cannot email this guest".
export function guestLinkToken(env: EnvLike, guestId: string, generation: number): string | null {
  const secret = env.UNSUBSCRIBE_SECRET ?? '';
  if (secret.length < 32 || !isUuid(guestId) || !Number.isInteger(generation) || generation < 1) return null;
  return createHmac('sha256', secret).update(`guest-link:v1:${guestId}:${generation}`).digest('hex');
}

// A guest token resolves only under a live invite of the CURRENT generation: after a
// regeneration, or once the invite is revoked, every emailed link is dead.
export async function guestByToken(db: Queryable, guestToken: string): Promise<{ guest: Guest; view: GuestEventView; generation: number } | null> {
  if (typeof guestToken !== 'string' || guestToken.length < 16 || guestToken.length > 200) return null;
  const r = await db.query<GuestRow & { current_generation: number }>(
    `SELECT ${GUEST_COLS_Q}, i.generation AS current_generation FROM hub_event_guests
     JOIN hub_event_invites i ON i.event_id = hub_event_guests.event_id
     WHERE guest_token_hash = $1`,
    [hash(guestToken)],
  );
  const x = r.rows[0];
  if (!x || x.generation !== x.current_generation) return null;
  const view = await viewOf(db, x.event_id, new Date());
  return view ? { guest: guestOf(x), view, generation: x.current_generation } : null;
}

// The guest a binding cookie points at, for one event's shared page.
export async function guestByCookieToken(db: Queryable, eventId: string, guestToken: string): Promise<Guest | null> {
  if (typeof guestToken !== 'string' || guestToken.length < 16 || guestToken.length > 200) return null;
  const r = await db.query<GuestRow & { current_generation: number }>(
    `SELECT ${GUEST_COLS_Q}, i.generation AS current_generation FROM hub_event_guests
     JOIN hub_event_invites i ON i.event_id = hub_event_guests.event_id
     WHERE hub_event_guests.event_id = $1 AND guest_token_hash = $2`,
    [eventId, hash(guestToken)],
  );
  const x = r.rows[0];
  return x && x.generation === x.current_generation ? guestOf(x) : null;
}

// ---- RSVP ----

export type RsvpInput = { name: unknown; status: unknown; partySize: unknown; note: unknown; email?: unknown };
export type RsvpOutcome =
  | { result: 'saved'; guest: Guest; guestToken: string; isNew: boolean; prevStatus: GuestStatus }
  | { result: 'name-taken' | 'invalid' | 'full' };

const parseAnswer = (input: RsvpInput): { name: string; status: AnswerStatus; partySize: number | null; note: string | null; email: string | null } | null => {
  const name = cleanName(input.name, 60);
  if (!name) return null;
  if (input.status !== 'attending' && input.status !== 'declined' && input.status !== 'maybe') return null;
  let partySize: number | null = null;
  if (input.status !== 'declined') {
    const n = typeof input.partySize === 'string' ? Number(input.partySize) : input.partySize;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 20) return null;
    partySize = n;
  }
  const note = input.note === null || input.note === undefined || input.note === '' ? null : typeof input.note === 'string' ? input.note.trim().slice(0, 500) || null : undefined;
  if (note === undefined) return null;
  let email: string | null = null;
  if (input.email !== undefined && input.email !== null && input.email !== '') {
    email = cleanEmail(input.email);
    if (!email) return null;
  }
  return { name, status: input.status, partySize, note, email };
};

// identityGuestId: the guest row a personal token / cookie already proved. The RSVP is
// written in one transaction that re-checks the invite's generation, so an answer can
// never land through a link the host has since retired.
export async function submitRsvp(db: Db, view: GuestEventView, generation: number, identityGuestId: string | null, input: RsvpInput, now: Date, env: EnvLike): Promise<RsvpOutcome> {
  const a = parseAnswer(input);
  if (!a) return { result: 'invalid' };
  if (view.hasPassed) return { result: 'invalid' }; // replies close when the celebration ends (the page hides the form too)
  return db.transaction(async (tx) => {
    const inv = await tx.query<{ generation: number }>('SELECT generation FROM hub_event_invites WHERE event_id = $1 FOR UPDATE', [view.eventId]);
    if (!inv.rows[0] || inv.rows[0].generation !== generation) return { result: 'invalid' as const };

    // How the row was reached decides what may change (review finding M1):
    // - 'identity' (personal token / binding cookie proved this guest): full update,
    //   and their token is kept — the link in their email keeps working.
    // - 'claim' (a name or email typed on the shared page matched an UNANSWERED row):
    //   the answer is recorded, but the row's token is NEVER rotated (the real
    //   invitee's emailed link must survive a stranger answering first), no personal
    //   link is handed to the claimant, an existing email is never overwritten, and
    //   the name is only filled in while it is still the placeholder (name = email).
    //   A claim also leaves the row's generation untouched: the row's token stays
    //   bound to the generation it was issued under, so a claim filed through a
    //   regenerated invite can never revive a link the regeneration retired.
    // A token is derived only for a row that has none (identity mode): the token is
    // a pure function of the row id + generation, so deriving it writes nothing new
    // into the world — the same value comes out of every later derivation.
    const save = async (row: GuestRow, isNew: boolean, mode: 'identity' | 'claim'): Promise<RsvpOutcome> => {
      const token = !row.guest_token_hash && mode === 'identity' ? guestLinkToken(env, row.id, generation) : null;
      const name = mode === 'claim' && row.email !== null && row.name !== row.email ? row.name : a.name;
      const r = await tx.query<GuestRow>(
        `UPDATE hub_event_guests SET name = $2, status = $3, party_size = $4, note = $5,
           email = $6, responded_at = $7, updated_at = $7,
           guest_token_hash = $8, generation = $9
         WHERE id = $1 RETURNING ${GUEST_COLS}`,
        [row.id, name, a.status, a.partySize, a.note, row.email ?? a.email, now.toISOString(), token ? hash(token) : row.guest_token_hash, mode === 'claim' ? row.generation : generation],
      );
      const guest = guestOf(r.rows[0]);
      return { result: 'saved' as const, guest, guestToken: token ?? '', isNew, prevStatus: row.status };
    };

    if (identityGuestId && isUuid(identityGuestId)) {
      const r = await tx.query<GuestRow>(`SELECT ${GUEST_COLS} FROM hub_event_guests WHERE id = $1 AND event_id = $2`, [identityGuestId, view.eventId]);
      if (r.rows[0]) return save(r.rows[0], false, 'identity');
    }
    const byName = await tx.query<GuestRow>(
      `SELECT ${GUEST_COLS} FROM hub_event_guests WHERE event_id = $1 AND lower(name) = lower($2) ORDER BY created_at LIMIT 1`,
      [view.eventId, a.name],
    );
    const existing = byName.rows[0];
    if (existing) {
      // A name alone may claim only a row nobody was emailed about (no email, no
      // personal link). An emailed guest's row is reached by email match or by their
      // own link — never by a typed name.
      const claimable = existing.status === 'invited' && existing.email === null && existing.guest_token_hash === null;
      if (!claimable) return { result: 'name-taken' as const };
      return save(existing, false, 'claim');
    }
    if (a.email) {
      const byEmail = await tx.query<GuestRow>(`SELECT ${GUEST_COLS} FROM hub_event_guests WHERE event_id = $1 AND email = $2`, [view.eventId, a.email]);
      if (byEmail.rows[0]) {
        if (byEmail.rows[0].status !== 'invited') return { result: 'name-taken' as const };
        return save(byEmail.rows[0], false, 'claim');
      }
    }
    const count = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_event_guests WHERE event_id = $1', [view.eventId]);
    if ((count.rows[0]?.n ?? 0) >= GUEST_LIMITS.guestsPerEvent) return { result: 'full' as const };
    // The row id is minted here (not left to the column default) because the
    // personal-link token is derived from it. Without a usable secret no link can
    // be derived: the answer still saves, the row simply has no personal link.
    const guestId = randomUUID();
    const token = guestLinkToken(env, guestId, generation);
    const ins = await tx.query<GuestRow>(
      `INSERT INTO hub_event_guests (id, event_id, name, email, guest_token_hash, generation, status, party_size, note, responded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${GUEST_COLS}`,
      [guestId, view.eventId, a.name, a.email, token ? hash(token) : null, generation, a.status, a.partySize, a.note, now.toISOString()],
    );
    return { result: 'saved' as const, guest: guestOf(ins.rows[0]), guestToken: token ?? '', isNew: true, prevStatus: 'invited' as const };
  });
}

// The host hears about a guest's FIRST answer and about actual answer changes —
// never about note/party-size-only edits — and at most once an hour per guest,
// plus a per-event hourly ceiling so a burst of scripted fake guests still can't
// flood the host (review finding H2 and its verification follow-up). Best-effort:
// a mail failure is logged (never the address) and the RSVP stands. The per-guest
// cooldown is claimed with a conditional UPDATE before composing, so concurrent
// saves can't both send.
const HOST_NOTIFY_COOLDOWN_MS = 60 * 60 * 1000;
export async function notifyHostOfRsvp(db: Db, view: GuestEventView, guest: Guest, prevStatus: GuestStatus, send: SendFn, now: Date): Promise<void> {
  const meaningful = prevStatus === 'invited' || prevStatus !== guest.status;
  if (!meaningful) return;
  const recent = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM hub_event_guests WHERE event_id = $1 AND host_notified_at > $2',
    [view.eventId, new Date(now.getTime() - HOST_NOTIFY_COOLDOWN_MS).toISOString()],
  );
  if ((recent.rows[0]?.n ?? 0) >= GUEST_LIMITS.hostNotificationsPerEventPerHour) return;
  const claim = await db.query(
    `UPDATE hub_event_guests SET host_notified_at = $2 WHERE id = $1
     AND (host_notified_at IS NULL OR host_notified_at <= $3) RETURNING id`,
    [guest.id, now.toISOString(), new Date(now.getTime() - HOST_NOTIFY_COOLDOWN_MS).toISOString()],
  );
  if (claim.rowCount !== 1) return;
  const to = await hostEmail(db, view.hostUserId);
  if (!to) return;
  const answer = guest.status === 'attending' ? `Attending — party of ${guest.partySize}` : guest.status === 'maybe' ? `Maybe — party of ${guest.partySize}` : "Can't make it";
  try {
    await send({
      to,
      subject: `${guest.name} replied to “${view.title}”`,
      text: [
        `${guest.name} has replied to your SparkKindly celebration “${view.title}” (${formatWhen(view.startsAt, view.endsAt, view.timeZone)}).`,
        '',
        `Answer: ${answer}`,
        ...(guest.note ? [`Note: ${guest.note}`] : []),
        '',
        'See all the replies in the Family Hub, on the event’s Guests & photos page.',
      ].join('\n'),
    });
  } catch (err) {
    console.error('celebration rsvp notice failed:', (err as Error).message);
  }
}

// ---- Host: dashboard, invitations, reminders ----

export type GuestDashboard = {
  guests: Guest[];
  attending: Guest[];
  declined: Guest[];
  maybe: Guest[];
  noReply: Guest[];
  headcount: number;
  maybeHeadcount: number;
};

export async function listGuests(db: Queryable, circleId: string, userId: string, eventId: string): Promise<GuestDashboard | null> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return null;
  const r = await db.query<GuestRow>(`SELECT ${GUEST_COLS} FROM hub_event_guests WHERE event_id = $1 ORDER BY created_at`, [eventId]);
  const guests = r.rows.map(guestOf);
  const by = (s: GuestStatus) => guests.filter((g) => g.status === s);
  return {
    guests,
    attending: by('attending'),
    declined: by('declined'),
    maybe: by('maybe'),
    noReply: by('invited'),
    headcount: by('attending').reduce((n, g) => n + (g.partySize ?? 0), 0),
    maybeHeadcount: by('maybe').reduce((n, g) => n + (g.partySize ?? 0), 0),
  };
}

const invitationText = (view: GuestEventView, link: string): string =>
  [
    `You're invited to “${view.title}” — a celebration on SparkKindly.`,
    '',
    `When: ${formatWhen(view.startsAt, view.endsAt, view.timeZone)}`,
    ...(view.location ? [`Where: ${view.location}`] : []),
    ...(view.guestNote ? ['', view.guestNote] : []),
    '',
    `Please let us know if you can make it: ${link}`,
    'The same page has a shared photo album for the day — add your pictures there afterwards.',
  ].join('\n');

export type InviteBatchResult = { sent: string[]; skipped: string[]; failed: string[] };

// Host types a list of addresses; each becomes a guest row with its own personal link,
// emailed once. An address already on the list is skipped — unless its link went stale
// with a regeneration, in which case it gets a fresh token under the current
// generation and a fresh invitation. The whole batch runs against ONE invite: with no
// invite link there is nothing to send, and the result says so ('no-invite' skipped).
export async function addGuestsByEmail(
  db: Db,
  circleId: string,
  userId: string,
  eventId: string,
  rawList: unknown,
  base: string,
  send: SendFn,
  now: Date,
  env: EnvLike,
): Promise<InviteBatchResult | null> {
  const celebration = await getCelebration(db, circleId, userId, eventId);
  if (!celebration) return null;
  const view = await viewOf(db, eventId, now);
  if (!view) return null;
  const inv = await db.query<{ generation: number }>('SELECT generation FROM hub_event_invites WHERE event_id = $1', [eventId]);
  if (!inv.rows[0]) return { sent: [], skipped: ['no-invite'], failed: [] };
  const generation = inv.rows[0].generation;

  // Per-account daily invitation budget (review finding M2: a per-batch cap alone
  // lets any account relay mail to unlimited third parties, batch after batch).
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const sentToday = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM hub_event_guests g JOIN hub_events e ON e.id = g.event_id
     WHERE e.created_by = $1 AND g.invited_at >= $2`,
    [userId, dayStart.toISOString()],
  );
  let dailyLeft = GUEST_LIMITS.invitesPerAccountPerDay - (sentToday.rows[0]?.n ?? 0);

  const parts = typeof rawList === 'string' ? rawList.split(/[\s,;]+/).filter(Boolean) : [];
  const result: InviteBatchResult = { sent: [], skipped: [], failed: [] };
  const seen = new Set<string>();
  for (const part of parts.slice(0, GUEST_LIMITS.emailsPerInviteBatch)) {
    const email = cleanEmail(part);
    if (!email || seen.has(email)) {
      result.skipped.push(part);
      continue;
    }
    seen.add(email);
    if (dailyLeft <= 0) {
      if (!result.skipped.includes('daily-cap')) result.skipped.push('daily-cap');
      result.skipped.push(email);
      continue;
    }
    const existing = await db.query<GuestRow>(`SELECT ${GUEST_COLS} FROM hub_event_guests WHERE event_id = $1 AND email = $2`, [eventId, email]);
    const row = existing.rows[0];
    if (row && row.invited_at && row.generation === generation) {
      result.skipped.push(email);
      continue;
    }
    const count = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_event_guests WHERE event_id = $1', [eventId]);
    if (!row && (count.rows[0]?.n ?? 0) >= GUEST_LIMITS.guestsPerEvent) {
      result.failed.push(email);
      continue;
    }
    // The personal link is derived from the row id + the current generation, so
    // the id is fixed before the token exists. Without a usable secret no link
    // can be derived and the address fails (the invite-guard rule: no secret, no
    // invite email) — nothing is written for it.
    const guestId = row?.id ?? randomUUID();
    const token = guestLinkToken(env, guestId, generation);
    if (!token) {
      result.failed.push(email);
      continue;
    }
    try {
      if (row) {
        await db.query('UPDATE hub_event_guests SET guest_token_hash = $2, generation = $3, updated_at = $4 WHERE id = $1', [
          guestId, hash(token), generation, now.toISOString(),
        ]);
      } else {
        await db.query(
          'INSERT INTO hub_event_guests (id, event_id, name, email, guest_token_hash, generation) VALUES ($1, $2, $3, $4, $5, $6)',
          [guestId, eventId, email, email, hash(token), generation],
        );
      }
    } catch (err) {
      // A concurrent batch won the race for this address (unique index): the guest
      // exists now — count it as skipped rather than failing the whole request.
      if ((err as { code?: string }).code === '23505') {
        result.skipped.push(email);
        continue;
      }
      throw err;
    }
    try {
      await send({
        to: email,
        subject: `You're invited: “${view.title}”`,
        text: invitationText(view, `${base}/family/rsvp/g/${token}/`),
      });
      await db.query('UPDATE hub_event_guests SET invited_at = $2, updated_at = $2 WHERE id = $1', [guestId, now.toISOString()]);
      result.sent.push(email);
      dailyLeft--;
    } catch {
      result.failed.push(email);
    }
  }
  return result;
}

// One tap from the host: email every invited guest who has not answered. Only guests
// who were actually emailed an invitation can be reminded (a link-only guest has no
// address — the dashboard says so). A guest is reminded at most once a day.
export async function remindGuests(
  db: Db,
  circleId: string,
  userId: string,
  eventId: string,
  base: string,
  send: SendFn,
  now: Date,
  env: EnvLike,
): Promise<{ sent: number; skipped: number; failed: number } | null> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return null;
  return remindNonResponders(db, eventId, base, send, now, env);
}

// Shared by the host's button and the worker's automatic reminder. Every reminder
// carries the guest's EXISTING personal link: the token is derived from the guest
// row id + the invite's current generation (see guestLinkToken), so the link in a
// reminder is the same string the invitation carried — following it after any
// number of reminders lands on the guest's page, never a dead link (owner fix,
// Dec 1, 2026; reminders previously minted a fresh token per send, retiring the
// invitation's link). Only guests whose link is still of the CURRENT generation
// are reminded: a guest the host left behind at a regeneration is re-issued a
// link only by the deliberate re-invitation path, never silently by a reminder.
// After a successful send the row's stored hash is stamped with the derived
// value under the current generation — a no-op for any row emailed since
// derivation shipped, and a one-time repair for older rows, landed only once
// the replacement link is actually on its way (the M4 ordering: a failed send
// changes nothing about any guest's link).
export async function remindNonResponders(
  db: Db,
  eventId: string,
  base: string,
  send: SendFn,
  now: Date,
  env: EnvLike,
): Promise<{ sent: number; skipped: number; failed: number }> {
  const view = await viewOf(db, eventId, now);
  const inv = await db.query<{ generation: number }>('SELECT generation FROM hub_event_invites WHERE event_id = $1', [eventId]);
  if (!view || !inv.rows[0]) return { sent: 0, skipped: 0, failed: 0 };
  const generation = inv.rows[0].generation;
  const due = await db.query<GuestRow>(
    `SELECT ${GUEST_COLS} FROM hub_event_guests
     WHERE event_id = $1 AND status = 'invited' AND email IS NOT NULL AND invited_at IS NOT NULL
       AND generation = $4
       AND (reminded_at IS NULL OR reminded_at < $2)
     ORDER BY created_at LIMIT $3`,
    [eventId, new Date(now.getTime() - GUEST_LIMITS.reminderCooldownMs).toISOString(), GUEST_LIMITS.remindersPerAction, generation],
  );
  const result = { sent: 0, skipped: 0, failed: 0 };
  for (const row of due.rows) {
    const token = guestLinkToken(env, row.id, generation);
    if (!token) {
      // No usable secret: no link can be derived, so no reminder can be sent.
      result.failed++;
      continue;
    }
    // Claim the guest atomically BEFORE sending (review finding L1: two reminder
    // paths racing — host button vs worker — must not both mail the same guest).
    // The claim touches only the cooldown stamp: a send that then fails leaves
    // every link exactly as it was (finding M4).
    const claim = await db.query(
      `UPDATE hub_event_guests SET reminded_at = $2, updated_at = $2 WHERE id = $1
       AND (reminded_at IS NULL OR reminded_at < $3) RETURNING id`,
      [row.id, now.toISOString(), new Date(now.getTime() - GUEST_LIMITS.reminderCooldownMs).toISOString()],
    );
    if (claim.rowCount !== 1) {
      result.skipped++;
      continue;
    }
    try {
      await send({
        to: row.email!,
        subject: `A friendly reminder: “${view.title}”`,
        text: [
          `Just a friendly reminder about “${view.title}” — we haven't heard back yet.`,
          '',
          `When: ${formatWhen(view.startsAt, view.endsAt, view.timeZone)}`,
          ...(view.location ? [`Where: ${view.location}`] : []),
          '',
          `Let us know if you can make it: ${base}/family/rsvp/g/${token}/`,
        ].join('\n'),
      });
    } catch {
      // Send failed: release the claim and leave the guest's existing link untouched.
      await db.query('UPDATE hub_event_guests SET reminded_at = $2 WHERE id = $1', [row.id, row.reminded_at]);
      result.failed++;
      continue;
    }
    result.sent++;
    // The mail is on its way: stamp the derived hash (a no-op for current rows,
    // the one-time repair for pre-derivation rows — see the header comment). The
    // generation guard keeps a concurrent regeneration + re-invitation (which
    // moved the row to a newer generation during the send) as the last write,
    // and a stamp failure is only logged — the reminder itself already landed,
    // and the next reminder re-stamps.
    try {
      await db.query('UPDATE hub_event_guests SET guest_token_hash = $2, generation = $3 WHERE id = $1 AND generation = $3', [
        row.id, hash(token), generation,
      ]);
    } catch (err) {
      console.error('celebration reminder link stamp failed:', (err as Error).message);
    }
  }
  return result;
}

// ---- Photo album (records; bytes in lib/family-hub/photos.ts) ----

export type Photo = {
  id: string;
  uploaderLabel: string;
  width: number;
  height: number;
  hidden: boolean;
  createdAt: Date;
  uploadedByGuest: boolean;
};

type PhotoRow = { id: string; uploader_label: string; width: number; height: number; hidden: boolean; created_at: string; uploaded_by_guest_id: string | null };
const photoOf = (x: PhotoRow): Photo => ({
  id: x.id, uploaderLabel: x.uploader_label, width: x.width, height: x.height,
  hidden: x.hidden, createdAt: new Date(x.created_at), uploadedByGuest: x.uploaded_by_guest_id !== null,
});
const PHOTO_COLS = 'id, uploader_label, width, height, hidden, created_at, uploaded_by_guest_id';

// How many photos an event's album already holds (hidden included — the cap is a
// storage control). The upload handlers check this BEFORE decoding anything, so a
// full album costs no sharp work; addPhotoRecord re-checks it under the event-row
// lock, which is the race-safe enforcement.
export async function countPhotos(db: Queryable, eventId: string): Promise<number> {
  const r = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_event_photos WHERE event_id = $1', [eventId]);
  return r.rows[0]?.n ?? 0;
}

// Insert the record for an already-stored file. The event row is locked so two
// uploads racing at 49 photos cannot both pass: the loser is told 'full' and its
// caller deletes the just-stored file. The cap counts EVERY stored photo, hidden
// included — it is a storage control, so only deleting frees space.
export async function addPhotoRecord(
  db: Db,
  eventId: string,
  photo: { photoId: string; width: number; height: number; userId: string | null; guestId: string | null; label: string },
): Promise<'added' | 'full' | 'gone'> {
  const label = cleanName(photo.label, 60);
  if (!label || !isUuid(photo.photoId)) return 'gone';
  return db.transaction(async (tx) => {
    const ev = await tx.query('SELECT id FROM hub_events WHERE id = $1 AND celebration_type IS NOT NULL FOR UPDATE', [eventId]);
    if (!ev.rows[0]) return 'gone' as const;
    const count = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM hub_event_photos WHERE event_id = $1', [eventId]);
    if ((count.rows[0]?.n ?? 0) >= GUEST_LIMITS.photosPerEvent) return 'full' as const;
    await tx.query(
      'INSERT INTO hub_event_photos (id, event_id, uploaded_by_user_id, uploaded_by_guest_id, uploader_label, width, height) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [photo.photoId, eventId, photo.userId, photo.guestId, label, photo.width, photo.height],
    );
    return 'added' as const;
  });
}

export async function listPhotosForMember(db: Queryable, circleId: string, userId: string, eventId: string): Promise<Photo[] | null> {
  if (!(await getCelebration(db, circleId, userId, eventId))) return null;
  const r = await db.query<PhotoRow>(`SELECT ${PHOTO_COLS} FROM hub_event_photos WHERE event_id = $1 ORDER BY created_at`, [eventId]);
  return r.rows.map(photoOf);
}

// What an invite holder may see: hidden photos do not exist here.
export async function listPhotosForGuest(db: Queryable, eventId: string): Promise<Photo[]> {
  const r = await db.query<PhotoRow>(`SELECT ${PHOTO_COLS} FROM hub_event_photos WHERE event_id = $1 AND NOT hidden ORDER BY created_at`, [eventId]);
  return r.rows.map(photoOf);
}

export async function setPhotoHidden(db: Db, circleId: string, userId: string, eventId: string, photoId: string, hidden: boolean): Promise<boolean> {
  if (!isUuid(photoId) || !(await getCelebration(db, circleId, userId, eventId))) return false;
  const r = await db.query('UPDATE hub_event_photos SET hidden = $3 WHERE event_id = $1 AND id = $2', [eventId, photoId, hidden]);
  return r.rowCount === 1;
}

export async function deletePhotoRecord(db: Db, circleId: string, userId: string, eventId: string, photoId: string): Promise<boolean> {
  if (!isUuid(photoId) || !(await getCelebration(db, circleId, userId, eventId))) return false;
  const r = await db.query('DELETE FROM hub_event_photos WHERE event_id = $1 AND id = $2', [eventId, photoId]);
  return r.rowCount === 1;
}

// One photo of one event, for the gated byte routes. Member variant includes hidden
// photos (the host moderates what they can see); guest variant never serves hidden.
export async function photoForMember(db: Queryable, circleId: string, userId: string, eventId: string, photoId: string): Promise<Photo | null> {
  if (!isUuid(photoId) || !(await getCelebration(db, circleId, userId, eventId))) return null;
  const r = await db.query<PhotoRow>(`SELECT ${PHOTO_COLS} FROM hub_event_photos WHERE event_id = $1 AND id = $2`, [eventId, photoId]);
  return r.rows[0] ? photoOf(r.rows[0]) : null;
}

export async function photoForGuest(db: Queryable, eventId: string, photoId: string): Promise<Photo | null> {
  if (!isUuid(photoId)) return null;
  const r = await db.query<PhotoRow>(`SELECT ${PHOTO_COLS} FROM hub_event_photos WHERE event_id = $1 AND id = $2 AND NOT hidden`, [eventId, photoId]);
  return r.rows[0] ? photoOf(r.rows[0]) : null;
}
