// @vitest-environment node
// Family Hub Phase 2.8 data layer: celebration invites are hash-only bearer tokens with
// generations; the guest view is a strict allowlist (no private notes, no circle data);
// RSVP identity rules (personal token > cookie > unanswered email row > name claim, and
// a responded name can never be claimed); the 50-photo cap counts hidden photos too;
// celebrations flow into the Phase 2.7 calendar feed as title + time only.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { newTestDb } from '../helpers/test-db';
import { signUp } from '@/lib/accounts/signup';
import { createCircle, createEvent, updateEvent } from '@/lib/family-hub/repo';
import { buildCalendarFeed, issueCalendarFeed } from '@/lib/family-hub/calendar';
import {
  addGuestsByEmail, addPhotoRecord, deletePhotoRecord, getCelebration, guestByCookieToken, guestByToken,
  guestEventView, issueInvite, listGuests, listPhotosForGuest, listPhotosForMember, notifyHostOfRsvp,
  photoForGuest, photoForMember, remindGuests, resolveInviteFull, revokeInvite, setPhotoHidden, submitRsvp,
  GUEST_LIMITS,
} from '@/lib/family-hub/celebrations';
import { hash } from '@/lib/tokens';
import { runHubRsvpReminders } from '@/lib/jobs/hub-rsvp-reminders';
import type { EmailMessage } from '@/lib/email';

type TestDb = Awaited<ReturnType<typeof newTestDb>>;
let db: TestDb;
const NOW = new Date('2026-12-01T12:00:00Z');
// Guest personal links are derived under UNSUBSCRIBE_SECRET (guestLinkToken).
const ENV = { UNSUBSCRIBE_SECRET: 'celebrations-test-secret-0123456789abcdef' };
let n = 0;

beforeAll(async () => {
  vi.stubEnv('ACCOUNTS_ENABLED', 'true');
  db = await newTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
});

async function adult(): Promise<{ id: string; email: string }> {
  const email = `cel${n++}@example.test`;
  const r = await signUp(db, { email, dateOfBirth: '1990-05-05' }, NOW);
  if (r.status !== 'created') throw new Error('sign-up failed');
  return { id: r.accountId, email };
}

const celebInput = (over: Record<string, unknown> = {}) => ({
  title: "Maya's 7th birthday",
  startsAt: new Date('2026-12-20T15:00:00Z'),
  endsAt: new Date('2026-12-20T18:00:00Z'),
  recurrence: null,
  recurrenceUntil: null,
  location: 'The garden',
  notes: 'PRIVATE: nut allergy, do not serve peanuts',
  isRun: false,
  driverUserId: null,
  memberIds: [],
  kidIds: [],
  celebrationType: 'birthday',
  guestNote: 'Join us for cake!',
  autoRemind: false,
  ...over,
});

async function celebration(over: Record<string, unknown> = {}) {
  const host = await adult();
  const circle = await createCircle(db, host.id, 'Celeb Family', 'UTC');
  if (typeof circle !== 'object' || circle === null) throw new Error('circle failed');
  const ev = await createEvent(db, circle.id, host.id, celebInput(over));
  if (typeof ev !== 'object' || ev === null) throw new Error(`event failed: ${String(ev)}`);
  return { host, circleId: circle.id, eventId: ev.id };
}

const mail = () => {
  const sent: EmailMessage[] = [];
  return { sent, send: async (m: EmailMessage) => { sent.push(m); } };
};

describe('celebration events', () => {
  it('a celebration cannot be a run or recur (repo validation + DB shape)', async () => {
    const { host, circleId } = await celebration();
    expect(await createEvent(db, circleId, host.id, celebInput({ isRun: true }))).toBe('invalid');
    expect(await createEvent(db, circleId, host.id, celebInput({ recurrence: 'weekly', recurrenceUntil: new Date('2027-02-01T00:00:00Z') }))).toBe('invalid');
    expect(await createEvent(db, circleId, host.id, celebInput({ guestNote: 'x', celebrationType: null }))).toBe('invalid');
  });

  it('the guest view carries only the allowlisted fields — never the private notes', async () => {
    const { host, circleId, eventId } = await celebration();
    const inv = await issueInvite(db, circleId, host.id, eventId, false);
    const view = await guestEventView(db, inv!.token, NOW);
    expect(view?.title).toBe("Maya's 7th birthday");
    expect(view?.location).toBe('The garden');
    expect(view?.guestNote).toBe('Join us for cake!');
    expect(JSON.stringify(view)).not.toContain('nut allergy');
    expect(JSON.stringify(view)).not.toContain('PRIVATE');
    // Phase 2.10 adds exactly one field: showGiftIdeas, the host's own switch
    // for partner gift cards — a boolean the host set, not family data.
    expect(Object.keys(view!).sort()).toEqual(
      ['celebrationType', 'circleId', 'endsAt', 'eventId', 'guestNote', 'hasPassed', 'hostUserId', 'location', 'showGiftIdeas', 'startsAt', 'timeZone', 'title'].sort(),
    );
  });
});

describe('invite lifecycle', () => {
  it('stores only the token hash; create refuses a second live invite', async () => {
    const { host, circleId, eventId } = await celebration();
    const inv = await issueInvite(db, circleId, host.id, eventId, false);
    expect(inv?.token).toMatch(/^[0-9a-f]{64}$/);
    const rows = await db.query<{ token_hash: string }>('SELECT token_hash FROM hub_event_invites WHERE event_id = $1', [eventId]);
    expect(rows.rows[0].token_hash).toBe(hash(inv!.token));
    expect(rows.rows[0].token_hash).not.toBe(inv!.token);
    expect(await issueInvite(db, circleId, host.id, eventId, false)).toBeNull();
  });

  it('regeneration retires the shared link and every personal link; revoke kills all', async () => {
    const { host, circleId, eventId } = await celebration();
    const inv1 = await issueInvite(db, circleId, host.id, eventId, false);
    const { send, sent } = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'aunt@example.test', 'https://x', send, NOW, ENV);
    const personal = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(sent[0].text)?.[1];
    expect(personal).toBeTruthy();
    expect((await guestByToken(db, personal!))?.guest.email).toBe('aunt@example.test');
    const inv2 = await issueInvite(db, circleId, host.id, eventId, true);
    expect(inv2?.token).not.toBe(inv1!.token);
    expect(await guestEventView(db, inv1!.token, NOW)).toBeNull();
    expect(await guestEventView(db, inv2!.token, NOW)).not.toBeNull();
    expect(await guestByToken(db, personal!)).toBeNull(); // the emailed link retired with the generation
    // …but the recorded guest row itself survives — only the links died.
    expect((await listGuests(db, circleId, host.id, eventId))?.guests.length).toBe(1);
    expect(await revokeInvite(db, circleId, host.id, eventId)).toBe(true);
    expect(await guestEventView(db, inv2!.token, NOW)).toBeNull();
  });

  it('a non-member cannot issue, revoke or read anything', async () => {
    const { circleId, eventId } = await celebration();
    const outsider = await adult();
    expect(await issueInvite(db, circleId, outsider.id, eventId, false)).toBeNull();
    expect(await getCelebration(db, circleId, outsider.id, eventId)).toBeNull();
    expect(await listGuests(db, circleId, outsider.id, eventId)).toBeNull();
    expect(await listPhotosForMember(db, circleId, outsider.id, eventId)).toBeNull();
  });
});

describe('rsvp identity', () => {
  async function invited() {
    const s = await celebration();
    const inv = await issueInvite(db, s.circleId, s.host.id, s.eventId, false);
    const resolved = await resolveInviteFull(db, inv!.token, NOW);
    return { ...s, token: inv!.token, view: resolved!.view, generation: resolved!.generation };
  }

  it('a shared-link answer mints a personal token; the cookie and token both re-identify the guest', async () => {
    const { view, generation, eventId } = await invited();
    const out = await submitRsvp(db, view, generation, null, { name: 'Aunt Rosa', status: 'attending', partySize: '3', note: 'Bringing salad', email: '' }, NOW, ENV);
    expect(out.result).toBe('saved');
    if (out.result !== 'saved') return;
    expect(out.guestToken).toMatch(/^[0-9a-f]{64}$/);
    const byToken = await guestByToken(db, out.guestToken);
    expect(byToken?.guest.id).toBe(out.guest.id);
    const byCookie = await guestByCookieToken(db, eventId, out.guestToken);
    expect(byCookie?.id).toBe(out.guest.id);
    // Changing the answer through the personal identity updates the same row.
    const again = await submitRsvp(db, view, generation, out.guest.id, { name: 'Aunt Rosa', status: 'maybe', partySize: '2', note: '', email: '' }, NOW, ENV);
    expect(again.result).toBe('saved');
    const dash = await listGuests(db, view.circleId, view.hostUserId, eventId);
    expect(dash?.guests.length).toBe(1);
    expect(dash?.maybe.length).toBe(1);
    expect(dash?.headcount).toBe(0);
    expect(dash?.maybeHeadcount).toBe(2);
  });

  it('a responded name cannot be claimed by a stranger; an unanswered invited name can', async () => {
    const { host, circleId, eventId, view, generation } = await invited();
    const { send, sent } = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'sam@example.test', 'https://x', send, NOW, ENV);
    const link = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(sent[0].text)?.[1];
    expect(link).toBeTruthy();
    // Sam answers via the personal link.
    const sam = await guestByToken(db, link!);
    const ans = await submitRsvp(db, sam!.view, sam!.generation, sam!.guest.id, { name: 'Sam', status: 'attending', partySize: '1', note: '', email: '' }, NOW, ENV);
    expect(ans.result).toBe('saved');
    // A stranger typing "Sam" on the shared link is refused, and Sam's answer is untouched.
    const claim = await submitRsvp(db, view, generation, null, { name: 'Sam', status: 'declined', partySize: '', note: '', email: '' }, NOW, ENV);
    expect(claim.result).toBe('name-taken');
    const dash = await listGuests(db, circleId, host.id, eventId);
    expect(dash?.attending.length).toBe(1);
  });

  it('an emailed guest who answers on the shared link binds to their invited row (email match)', async () => {
    const { host, circleId, eventId, view, generation } = await invited();
    const { send } = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'lee@example.test', 'https://x', send, NOW, ENV);
    const out = await submitRsvp(db, view, generation, null, { name: 'Lee', status: 'attending', partySize: '4', note: '', email: 'lee@example.test' }, NOW, ENV);
    expect(out.result).toBe('saved');
    const dash = await listGuests(db, circleId, host.id, eventId);
    expect(dash?.guests.length).toBe(1);
    expect(dash?.headcount).toBe(4);
  });

  it('answers are refused once the event has passed, and through a retired generation', async () => {
    const past = await celebration({ startsAt: new Date('2026-11-01T15:00:00Z'), endsAt: new Date('2026-11-01T18:00:00Z') });
    const inv = await issueInvite(db, past.circleId, past.host.id, past.eventId, false);
    const resolved = await resolveInviteFull(db, inv!.token, NOW);
    expect(resolved?.view.hasPassed).toBe(true);
    const late = await submitRsvp(db, resolved!.view, resolved!.generation, null, { name: 'Late', status: 'attending', partySize: '1', note: '', email: '' }, NOW, ENV);
    expect(late.result).toBe('invalid');
    const s = await invited();
    await issueInvite(db, s.circleId, s.host.id, s.eventId, true);
    const stale = await submitRsvp(db, s.view, s.generation, null, { name: 'Stale', status: 'attending', partySize: '1', note: '', email: '' }, NOW, ENV);
    expect(stale.result).toBe('invalid');
  });

  it('the host is emailed on a first answer and on real changes — not on every save (H2)', async () => {
    const { host, view, generation } = await invited();
    const { send, sent } = mail();
    const out = await submitRsvp(db, view, generation, null, { name: 'Jo', status: 'attending', partySize: '2', note: 'Veggie tray', email: '' }, NOW, ENV);
    if (out.result !== 'saved') throw new Error('rsvp failed');
    await notifyHostOfRsvp(db, view, out.guest, out.prevStatus, send, NOW);
    expect(sent.length).toBe(1);
    expect(sent[0].to).toBe(host.email);
    expect(sent[0].text).toContain('party of 2');
    expect(sent[0].text).toContain('Veggie tray');
    // A note-only edit five minutes later: no email at all.
    const edit = await submitRsvp(db, view, generation, out.guest.id, { name: 'Jo', status: 'attending', partySize: '3', note: 'Changed note', email: '' }, NOW, ENV);
    if (edit.result !== 'saved') throw new Error('edit failed');
    await notifyHostOfRsvp(db, view, edit.guest, edit.prevStatus, send, new Date(NOW.getTime() + 5 * 60_000));
    expect(sent.length).toBe(1);
    // A real change of mind inside the hour: still no email (cooldown claimed).
    const flip = await submitRsvp(db, view, generation, out.guest.id, { name: 'Jo', status: 'declined', partySize: '', note: '', email: '' }, NOW, ENV);
    if (flip.result !== 'saved') throw new Error('flip failed');
    await notifyHostOfRsvp(db, view, flip.guest, flip.prevStatus, send, new Date(NOW.getTime() + 10 * 60_000));
    expect(sent.length).toBe(1);
    // Two hours later, another real change does reach the host.
    const back = await submitRsvp(db, view, generation, out.guest.id, { name: 'Jo', status: 'attending', partySize: '1', note: '', email: '' }, NOW, ENV);
    if (back.result !== 'saved') throw new Error('back failed');
    await notifyHostOfRsvp(db, view, back.guest, back.prevStatus, send, new Date(NOW.getTime() + 2 * 3_600_000));
    expect(sent.length).toBe(2);
  });

  it('an email-match claim records the answer but never kills the invitee’s personal link (M1)', async () => {
    const { host, circleId, eventId, view, generation } = await invited();
    const { send, sent } = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'lee@example.test', 'https://x', send, NOW, ENV);
    const personal = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(sent[0].text)?.[1];
    expect(personal).toBeTruthy();
    // A stranger who knows Lee's email answers "for" Lee on the shared link.
    const claim = await submitRsvp(db, view, generation, null, { name: 'Not Lee', status: 'declined', partySize: '', note: '', email: 'lee@example.test' }, NOW, ENV);
    expect(claim.result).toBe('saved');
    if (claim.result !== 'saved') return;
    expect(claim.guestToken).toBe(''); // no personal link is handed to a claimant
    // Lee's own emailed link still works, and Lee can correct the answer with it.
    const lee = await guestByToken(db, personal!);
    expect(lee?.guest.email).toBe('lee@example.test');
    const fix = await submitRsvp(db, lee!.view, lee!.generation, lee!.guest.id, { name: 'Lee', status: 'attending', partySize: '2', note: '', email: '' }, NOW, ENV);
    expect(fix.result).toBe('saved');
    expect((await listGuests(db, circleId, host.id, eventId))?.attending.length).toBe(1);
  });

  it('a per-event hourly ceiling caps host notifications even across many guests (H2 follow-up)', async () => {
    const { view, generation, eventId } = await invited();
    for (let i = 0; i < GUEST_LIMITS.hostNotificationsPerEventPerHour; i++) {
      await db.query(
        `INSERT INTO hub_event_guests (event_id, name, host_notified_at) VALUES ($1, $2, $3)`,
        [eventId, `seed${i}`, NOW.toISOString()],
      );
    }
    const { send, sent } = mail();
    const out = await submitRsvp(db, view, generation, null, { name: 'Real Guest', status: 'attending', partySize: '1', note: '', email: '' }, NOW, ENV);
    if (out.result !== 'saved') throw new Error('rsvp failed');
    await notifyHostOfRsvp(db, view, out.guest, out.prevStatus, send, NOW);
    expect(sent.length).toBe(0);
  });
});

describe('invitations and reminders', () => {
  it('caps a batch, dedupes, and reminders only reach emailed non-responders, once a day', async () => {
    const { host, circleId, eventId } = await celebration();
    await issueInvite(db, circleId, host.id, eventId, false);
    const { send, sent } = mail();
    const many = Array.from({ length: 60 }, (_, i) => `g${i}@example.test`).join('\n');
    const batch = await addGuestsByEmail(db, circleId, host.id, eventId, many, 'https://x', send, NOW, ENV);
    expect(batch?.sent.length).toBe(GUEST_LIMITS.emailsPerInviteBatch);
    const again = await addGuestsByEmail(db, circleId, host.id, eventId, 'g0@example.test', 'https://x', send, NOW, ENV);
    expect(again?.sent.length).toBe(0);
    expect(again?.skipped).toContain('g0@example.test');
    sent.length = 0;
    const rem = await remindGuests(db, circleId, host.id, eventId, 'https://x', send, NOW, ENV);
    expect(rem?.sent).toBe(GUEST_LIMITS.emailsPerInviteBatch);
    expect(sent.every((m) => m.subject.includes('reminder'))).toBe(true);
    const rem2 = await remindGuests(db, circleId, host.id, eventId, 'https://x', send, new Date(NOW.getTime() + 60_000), ENV);
    expect(rem2?.sent).toBe(0); // 24h cooldown
  });

  it('add-guests without an invite link reports no-invite and sends nothing', async () => {
    const { host, circleId, eventId } = await celebration();
    const { send, sent } = mail();
    const r = await addGuestsByEmail(db, circleId, host.id, eventId, 'a@example.test', 'https://x', send, NOW, ENV);
    expect(r?.skipped).toContain('no-invite');
    expect(sent.length).toBe(0);
  });

  it('a failed reminder send leaves the guest’s working link untouched (M4)', async () => {
    const { host, circleId, eventId } = await celebration();
    await issueInvite(db, circleId, host.id, eventId, false);
    const good = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'pat@example.test', 'https://x', good.send, NOW, ENV);
    const personal = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(good.sent[0].text)?.[1];
    expect(personal).toBeTruthy();
    const failing = async () => { throw new Error('mailer down'); };
    const r = await remindGuests(db, circleId, host.id, eventId, 'https://x', failing, NOW, ENV);
    expect(r?.failed).toBe(1);
    expect(r?.sent).toBe(0);
    // Pat's original invitation link still works — nothing was rotated away.
    expect((await guestByToken(db, personal!))?.guest.email).toBe('pat@example.test');
    // And a later successful reminder carries the SAME link (owner fix, Dec 1,
    // 2026): reminders never rotate a personal link, so the invitation a guest is
    // holding can never be killed by a reminder landing after it.
    const ok = mail();
    const r2 = await remindGuests(db, circleId, host.id, eventId, 'https://x', ok.send, new Date(NOW.getTime() + 60_000), ENV);
    expect(r2?.sent).toBe(1);
    const carried = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(ok.sent[0].text)?.[1];
    expect(carried).toBe(personal);
    expect((await guestByToken(db, personal!))?.guest.email).toBe('pat@example.test');
  });

  it('manual + automatic reminders keep the invitation link alive; regenerate and revoke still retire it', async () => {
    const soon = { startsAt: new Date('2026-12-03T15:00:00Z'), endsAt: new Date('2026-12-03T18:00:00Z'), autoRemind: true };
    const { host, circleId, eventId } = await celebration(soon);
    await issueInvite(db, circleId, host.id, eventId, false);
    const inv = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'kim@example.test', 'https://x', inv.send, NOW, ENV);
    const personal = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(inv.sent[0].text)?.[1];
    expect(personal).toBeTruthy();
    // Manual reminder: same link in the mail, invitation link still resolves.
    const manual = mail();
    const rm = await remindGuests(db, circleId, host.id, eventId, 'https://x', manual.send, NOW, ENV);
    expect(rm?.sent).toBe(1);
    expect(/\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(manual.sent[0].text)?.[1]).toBe(personal);
    expect((await guestByToken(db, personal!))?.guest.email).toBe('kim@example.test');
    // Automatic reminder a day later (cooldown over, event inside the 3-day window):
    // still the same link.
    const later = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
    const auto = mail();
    const rj = await runHubRsvpReminders(db, later, auto.send, { env: ENV, dbNow: async () => later });
    expect(rj.sent).toBe(1);
    expect(/\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(auto.sent[0].text)?.[1]).toBe(personal);
    expect((await guestByToken(db, personal!))?.guest.email).toBe('kim@example.test');
    // Regenerating the invite is the one host action that retires personal links…
    await issueInvite(db, circleId, host.id, eventId, true);
    expect(await guestByToken(db, personal!)).toBeNull();
    // …and a re-invitation under the new generation derives a NEW link that works.
    const reinv = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'kim@example.test', 'https://x', reinv.send, later, ENV);
    const fresh = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(reinv.sent[0].text)?.[1];
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(personal);
    expect((await guestByToken(db, fresh!))?.guest.email).toBe('kim@example.test');
    // Revoking kills even that.
    expect(await revokeInvite(db, circleId, host.id, eventId)).toBe(true);
    expect(await guestByToken(db, fresh!)).toBeNull();
  });

  it('a pre-derivation (random-token) guest keeps their link through a failed reminder; a sent one repairs the row', async () => {
    const { host, circleId, eventId } = await celebration();
    await issueInvite(db, circleId, host.id, eventId, false);
    // A guest row as the pre-fix code wrote it: a random token, only its hash stored.
    const legacyToken = 'a1b2c3d4'.repeat(8);
    await db.query(
      `INSERT INTO hub_event_guests (event_id, name, email, guest_token_hash, generation, invited_at)
       VALUES ($1, 'legacy@example.test', 'legacy@example.test', $2, 1, $3)`,
      [eventId, hash(legacyToken), NOW.toISOString()],
    );
    expect((await guestByToken(db, legacyToken))?.guest.email).toBe('legacy@example.test');
    // Failed send: the claim must not have stamped anything — the old link survives.
    const failing = async () => { throw new Error('mailer down'); };
    const r = await remindGuests(db, circleId, host.id, eventId, 'https://x', failing, NOW, ENV);
    expect(r?.failed).toBe(1);
    expect((await guestByToken(db, legacyToken))?.guest.email).toBe('legacy@example.test');
    // Successful send: the reminder carries the derived link, which resolves, and
    // the row's stored hash is now the derived one (the one-time repair).
    const ok = mail();
    const r2 = await remindGuests(db, circleId, host.id, eventId, 'https://x', ok.send, new Date(NOW.getTime() + 60_000), ENV);
    expect(r2?.sent).toBe(1);
    const carried = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(ok.sent[0].text)?.[1];
    expect(carried).toBeTruthy();
    expect(carried).not.toBe(legacyToken);
    expect((await guestByToken(db, carried!))?.guest.email).toBe('legacy@example.test');
    // From here the guest is a derived guest: the next reminder carries the same link.
    const ok2 = mail();
    const r3 = await remindGuests(db, circleId, host.id, eventId, 'https://x', ok2.send, new Date(NOW.getTime() + 25 * 60 * 60 * 1000), ENV);
    expect(r3?.sent).toBe(1);
    expect(/\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(ok2.sent[0].text)?.[1]).toBe(carried);
  });

  it('a guest left behind by a regeneration is not silently re-issued a link by a reminder', async () => {
    const { host, circleId, eventId } = await celebration();
    await issueInvite(db, circleId, host.id, eventId, false);
    const inv = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'old@example.test', 'https://x', inv.send, NOW, ENV);
    await issueInvite(db, circleId, host.id, eventId, true); // generation 2 — the guest was never re-invited
    const { send, sent } = mail();
    const r = await remindGuests(db, circleId, host.id, eventId, 'https://x', send, NOW, ENV);
    expect(r?.sent).toBe(0);
    expect(sent.length).toBe(0);
  });

  it('without a usable secret, reminders and invitations fail closed and send nothing', async () => {
    const { host, circleId, eventId } = await celebration();
    await issueInvite(db, circleId, host.id, eventId, false);
    const noSecret = { UNSUBSCRIBE_SECRET: 'too-short' };
    const inv = mail();
    const r = await addGuestsByEmail(db, circleId, host.id, eventId, 'a@example.test', 'https://x', inv.send, NOW, noSecret);
    expect(r?.failed).toContain('a@example.test');
    expect(inv.sent.length).toBe(0);
    const rem = mail();
    const rr = await remindGuests(db, circleId, host.id, eventId, 'https://x', rem.send, NOW, noSecret);
    expect(rr?.sent).toBe(0);
    expect(rem.sent.length).toBe(0);
  });

  it('the per-account daily invitation budget stops relay batches (M2)', async () => {
    const { host, circleId, eventId } = await celebration();
    // Seed the host's day: 200 invitations already sent today (direct rows).
    for (let i = 0; i < 200; i++) {
      await db.query(
        `INSERT INTO hub_event_guests (event_id, name, email, invited_at) VALUES ($1, $2, $2, $3)`,
        [eventId, `seed${i}@example.test`, NOW.toISOString()],
      );
    }
    const { send, sent } = mail();
    await issueInvite(db, circleId, host.id, eventId, false);
    const r = await addGuestsByEmail(db, circleId, host.id, eventId, 'fresh@example.test', 'https://x', send, NOW, ENV);
    expect(r?.skipped).toContain('daily-cap');
    expect(sent.length).toBe(0);
  });

  it('turning a celebration back into a plain event retires its invite link (L5)', async () => {
    const { host, circleId, eventId } = await celebration();
    const inv = await issueInvite(db, circleId, host.id, eventId, false);
    expect(await guestEventView(db, inv!.token, NOW)).not.toBeNull();
    const { send, sent } = mail();
    await addGuestsByEmail(db, circleId, host.id, eventId, 'sam@example.test', 'https://x', send, NOW, ENV);
    const personal = /\/family\/rsvp\/g\/([0-9a-f]{64})\//.exec(sent[0].text)?.[1];
    expect((await guestByToken(db, personal!))?.guest.email).toBe('sam@example.test');
    const ok = await updateEvent(db, circleId, host.id, eventId, celebInput({ celebrationType: null, guestNote: null, autoRemind: false }));
    expect(ok).toBe(true);
    expect(await guestEventView(db, inv!.token, NOW)).toBeNull();
    // Re-celebrating with a fresh invite must NOT revive Sam's old personal link:
    // the fresh invite restarts at generation 1, so the token itself was wiped.
    const back = await updateEvent(db, circleId, host.id, eventId, celebInput());
    expect(back).toBe(true);
    await issueInvite(db, circleId, host.id, eventId, false);
    expect(await guestByToken(db, personal!)).toBeNull();
  });

});

describe('photo album records', () => {
  it('the 50 cap counts hidden photos; deleting frees space; guests never see hidden ones', async () => {
    const { host, circleId, eventId } = await celebration();
    await issueInvite(db, circleId, host.id, eventId, false);
    for (let i = 0; i < GUEST_LIMITS.photosPerEvent; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      expect(await addPhotoRecord(db, eventId, { photoId: id, width: 10, height: 10, userId: host.id, guestId: null, label: 'Host' })).toBe('added');
    }
    const extra = '00000000-0000-4000-8000-000000000099';
    expect(await addPhotoRecord(db, eventId, { photoId: extra, width: 10, height: 10, userId: null, guestId: null, label: 'Guest' })).toBe('full');
    const memberPhotos = await listPhotosForMember(db, circleId, host.id, eventId);
    expect(memberPhotos?.length).toBe(50);
    await setPhotoHidden(db, circleId, host.id, eventId, memberPhotos![0].id, true);
    expect(await addPhotoRecord(db, eventId, { photoId: extra, width: 10, height: 10, userId: null, guestId: null, label: 'Guest' })).toBe('full');
    expect((await listPhotosForGuest(db, eventId)).length).toBe(49);
    expect(await photoForGuest(db, eventId, memberPhotos![0].id)).toBeNull();
    expect((await photoForMember(db, circleId, host.id, eventId, memberPhotos![0].id))?.hidden).toBe(true);
    expect(await deletePhotoRecord(db, circleId, host.id, eventId, memberPhotos![0].id)).toBe(true);
    expect(await addPhotoRecord(db, eventId, { photoId: extra, width: 10, height: 10, userId: null, guestId: null, label: 'Guest' })).toBe('added');
  });
});

describe('automatic reminder job', () => {
  it('fires once, 3 days out, only for opted-in celebrations', async () => {
    const soon = { startsAt: new Date('2026-12-03T15:00:00Z'), endsAt: new Date('2026-12-03T18:00:00Z') };
    const on = await celebration({ ...soon, autoRemind: true });
    const off = await celebration({ ...soon, autoRemind: false });
    const far = await celebration({ autoRemind: true }); // Dec 20 — outside the window
    const { send, sent } = mail();
    for (const s of [on, off, far]) {
      await issueInvite(db, s.circleId, s.host.id, s.eventId, false);
      await addGuestsByEmail(db, s.circleId, s.host.id, s.eventId, `guest-${s.eventId.slice(0, 6)}@example.test`, 'https://x', send, NOW, ENV);
    }
    sent.length = 0;
    const r = await runHubRsvpReminders(db, NOW, send, { env: ENV, dbNow: async () => NOW });
    expect(r.events).toBe(1);
    expect(r.sent).toBe(1);
    expect(sent[0].subject).toContain('reminder');
    const r2 = await runHubRsvpReminders(db, NOW, send, { env: ENV, dbNow: async () => NOW });
    expect(r2.events).toBe(0); // claimed by the first run — never twice
  });
});

describe('calendar feed', () => {
  it('a celebration appears in the member feed as title + time only', async () => {
    const { host, circleId, eventId } = await celebration();
    void eventId;
    const feed = await issueCalendarFeed(db, circleId, host.id);
    const built = await buildCalendarFeed(db, feed!.token, NOW);
    expect(built?.ics).toContain("Maya's 7th birthday");
    expect(built?.ics).not.toContain('nut allergy');
    expect(built?.ics).not.toContain('Join us for cake');
    expect(built?.ics).not.toContain('The garden');
  });
});
