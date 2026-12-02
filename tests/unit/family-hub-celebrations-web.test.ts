// @vitest-environment node
// Family Hub Phase 2.8 web layer: host actions are session + Origin gated like every
// Hub POST; guest actions have no session at all — the token is the credential, a dead
// token is a 404, and uploads are decoded/re-encoded before they touch disk (a renamed
// executable is refused, an oversized image is capped at 2048px).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { newTestDb } from '../helpers/test-db';
import { signUp } from '@/lib/accounts/signup';
import { consumeAccountLink, requestAccountLink } from '@/lib/accounts/sessions';
import { createCircle, createEvent } from '@/lib/family-hub/repo';
import { guestsActRequest, hostPhotoUploadRequest, respondSharedRequest, guestPhotoUploadRequest, GUEST_COOKIE } from '@/lib/family-hub/celebration-web';
import { createEventRequest } from '@/lib/family-hub/web';
import { getCelebration, issueInvite, listGuests, listPhotosForGuest, listPhotosForMember } from '@/lib/family-hub/celebrations';
import { readPhoto, storePhoto } from '@/lib/family-hub/photos';

type TestDb = Awaited<ReturnType<typeof newTestDb>>;
let db: TestDb;
let mediaDir: string;
const NOW = new Date('2026-12-01T12:00:00Z');
const HEAD = { host: 'staging.sparkkindly.com', origin: 'https://staging.sparkkindly.com' };
let n = 0;

beforeAll(async () => {
  vi.stubEnv('ACCOUNTS_ENABLED', 'true');
  db = await newTestDb();
  mediaDir = await mkdtemp(join(tmpdir(), 'hub-media-'));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.close();
  await rm(mediaDir, { recursive: true, force: true });
});

// Guest personal links are derived under UNSUBSCRIBE_SECRET (guestLinkToken).
const deps = () => ({ db, now: NOW, env: { HUB_MEDIA_DIR: mediaDir, UNSUBSCRIBE_SECRET: 'celebrations-web-test-secret-0123456789' } });

async function account(): Promise<{ id: string; email: string; session: string }> {
  const email = `celweb${n++}@example.test`;
  const r = await signUp(db, { email, dateOfBirth: '1990-05-05' }, NOW);
  if (r.status !== 'created') throw new Error('sign-up failed');
  const session = (await consumeAccountLink(db, (await requestAccountLink(db, email, {}, NOW))!, NOW))!;
  return { id: r.accountId, email, session };
}

async function celebration(host: { id: string }) {
  const circle = await createCircle(db, host.id, 'Web Family', 'UTC');
  if (typeof circle !== 'object' || circle === null) throw new Error('circle failed');
  const ev = await createEvent(db, circle.id, host.id, {
    title: 'Graduation party', startsAt: new Date('2026-12-20T15:00:00Z'), endsAt: new Date('2026-12-20T18:00:00Z'),
    recurrence: null, recurrenceUntil: null, location: 'Hall', notes: 'secret notes', isRun: false,
    driverUserId: null, memberIds: [], kidIds: [], celebrationType: 'graduation', guestNote: 'Well done!', autoRemind: false,
  });
  if (typeof ev !== 'object' || ev === null) throw new Error('event failed');
  return { circleId: circle.id, eventId: ev.id };
}

const post = (body: Record<string, string>, opts: { cookie?: string; origin?: string | null } = {}) => {
  const headers: Record<string, string> = { ...HEAD, 'content-type': 'application/x-www-form-urlencoded' };
  if (opts.origin === null) delete headers.origin;
  else if (opts.origin) headers.origin = opts.origin;
  if (opts.cookie) headers.cookie = `__Host-sk_account=${opts.cookie}`;
  return new Request('http://localhost/x', { method: 'POST', headers, body: new URLSearchParams(body).toString() });
};

const upload = async (bytes: Uint8Array, name: string, opts: { cookie?: string; fields?: Record<string, string> } = {}) => {
  const form = new FormData();
  form.set('photo', new File([new Uint8Array(bytes)], name, { type: 'application/octet-stream' }));
  for (const [k, v] of Object.entries(opts.fields ?? {})) form.set(k, v);
  // Serialize explicitly so the request carries a Content-Length, like a browser's
  // form post (the handlers refuse undeclared/chunked bodies — finding M3).
  const probe = new Request('http://localhost/x', { method: 'POST', body: form });
  const body = await probe.arrayBuffer();
  const headers: Record<string, string> = {
    ...HEAD,
    'content-type': probe.headers.get('content-type')!,
    'content-length': String(body.byteLength),
  };
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request('http://localhost/x', { method: 'POST', headers, body });
};

const png = (w = 24, h = 24) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 80, b: 40 } } }).png().toBuffer();

describe('host actions', () => {
  it('no Origin is 403; creating an invite returns the token only in the fragment', async () => {
    const host = await account();
    const { circleId, eventId } = await celebration(host);
    const bad = await guestsActRequest(post({ action: 'invite-create' }, { cookie: host.session, origin: null }), deps(), circleId, eventId);
    expect(bad.status).toBe(403);
    const ok = await guestsActRequest(post({ action: 'invite-create' }, { cookie: host.session }), deps(), circleId, eventId);
    expect(ok.status).toBe(303);
    const loc = ok.headers.get('location')!;
    expect(loc).toContain('r=invite-created#g=');
    const token = /#g=([0-9a-f]{64})/.exec(loc)?.[1];
    expect(token).toBeTruthy();
    // A second create is refused (it must never silently retire shared links).
    const again = await guestsActRequest(post({ action: 'invite-create' }, { cookie: host.session }), deps(), circleId, eventId);
    expect(again.headers.get('location')).toContain('r=invite-exists');
    // Revoke kills it.
    const rev = await guestsActRequest(post({ action: 'invite-revoke' }, { cookie: host.session }), deps(), circleId, eventId);
    expect(rev.headers.get('location')).toContain('r=invite-revoked');
    const dead = await respondSharedRequest(post({ name: 'X', status: 'attending', party_size: '1', note: '' }), deps(), token!);
    expect(dead.status).toBe(404);
  });

  it('a non-member host action changes nothing', async () => {
    const host = await account();
    const stranger = await account();
    const { circleId, eventId } = await celebration(host);
    const r = await guestsActRequest(post({ action: 'invite-create' }, { cookie: stranger.session }), deps(), circleId, eventId);
    expect(r.headers.get('location')).toContain('r=no');
    const rows = await db.query('SELECT 1 FROM hub_event_invites WHERE event_id = $1', [eventId]);
    expect(rows.rows.length).toBe(0);
  });
});

describe('creating a celebration through the event form', () => {
  it('the celebration fields survive the form; a celebration+run form is refused', async () => {
    const host = await account();
    const circle = await createCircle(db, host.id, 'Form Family', 'UTC');
    if (typeof circle !== 'object' || circle === null) throw new Error('circle failed');
    const form = {
      title: 'Form birthday', starts_at: '2026-12-20T15:00', ends_at: '2026-12-20T18:00', recurrence: '',
      recurrence_until: '', location: 'Park', notes: 'private', celebration_type: 'birthday',
      guest_note: 'Cake at 4!', auto_remind: 'on',
    };
    const ok = await createEventRequest(post(form, { cookie: host.session }), { db, now: NOW }, circle.id);
    expect(ok.headers.get('location')).toContain('r=added');
    const rows = await db.query<{ id: string }>('SELECT id FROM hub_events WHERE circle_id = $1', [circle.id]);
    const ev = await getCelebration(db, circle.id, host.id, rows.rows[0].id);
    expect(ev?.celebrationType).toBe('birthday');
    expect(ev?.guestNote).toBe('Cake at 4!');
    expect(ev?.autoRemind).toBe(true);
    const bad = await createEventRequest(post({ ...form, title: 'Bad combo', is_run: 'on' }, { cookie: host.session }), { db, now: NOW }, circle.id);
    expect(bad.headers.get('location')).toContain('r=invalid');
  });
});

describe('guest respond', () => {
  it('a garbage token is a 404; a real answer lands, binds a cookie and shows the personal link once', async () => {
    const host = await account();
    const { circleId, eventId } = await celebration(host);
    const inv = await issueInvite(db, circleId, host.id, eventId, false);
    const missing = await respondSharedRequest(post({ name: 'X', status: 'attending', party_size: '1', note: '' }), deps(), 'f'.repeat(64));
    expect(missing.status).toBe(404);
    const ok = await respondSharedRequest(
      post({ name: 'Aunt Rosa', status: 'attending', party_size: '3', note: 'Cake!' }),
      deps(),
      inv!.token,
    );
    expect(ok.status).toBe(303);
    const loc = ok.headers.get('location')!;
    expect(loc).toContain('r=saved#p=');
    expect(ok.headers.get('set-cookie')).toContain(`${GUEST_COOKIE}=`);
    const dash = await listGuests(db, circleId, host.id, eventId);
    expect(dash?.headcount).toBe(3);
    // The bound browser changes its answer without a name clash.
    const guestCookie = ok.headers.get('set-cookie')!.split(';')[0];
    const headers: Record<string, string> = { ...HEAD, 'content-type': 'application/x-www-form-urlencoded', cookie: guestCookie };
    const changeReq = new Request('http://localhost/x', {
      method: 'POST',
      headers,
      body: new URLSearchParams({ name: 'Aunt Rosa', status: 'declined', party_size: '', note: '' }).toString(),
    });
    const change = await respondSharedRequest(changeReq, deps(), inv!.token);
    expect(change.headers.get('location')).toContain('r=saved');
    expect((await listGuests(db, circleId, host.id, eventId))?.declined.length).toBe(1);
  });
});

describe('photo uploads', () => {
  it('host upload stores a re-encoded JPEG; a renamed executable is refused', async () => {
    const host = await account();
    const { circleId, eventId } = await celebration(host);
    const ok = await hostPhotoUploadRequest(await upload(await png(), 'party.png', { cookie: `__Host-sk_account=${host.session}` }), deps(), circleId, eventId);
    expect(ok.headers.get('location')).toContain('r=photo-added');
    const photos = await listPhotosForMember(db, circleId, host.id, eventId);
    expect(photos?.length).toBe(1);
    // The label guests will see is never the host's account email (finding H1).
    expect(photos![0].uploaderLabel).toBe('Host');
    const bytes = await readPhoto(mediaDir, photos![0].id);
    expect(bytes?.subarray(0, 2).toString('hex')).toBe('ffd8'); // JPEG magic after re-encode
    const evil = await hostPhotoUploadRequest(
      await upload(new TextEncoder().encode('MZ\x90\x00 definitely not an image'), 'evil.jpg', { cookie: `__Host-sk_account=${host.session}` }),
      deps(),
      circleId,
      eventId,
    );
    expect(evil.headers.get('location')).toContain('r=photo-no');
    expect((await listPhotosForMember(db, circleId, host.id, eventId))?.length).toBe(1);
  });

  it('guest upload via the shared link needs a name; stored photos are capped at 2048px', async () => {
    const host = await account();
    const { circleId, eventId } = await celebration(host);
    const inv = await issueInvite(db, circleId, host.id, eventId, false);
    const noName = await guestPhotoUploadRequest(await upload(await png(), 'a.png'), deps(), inv!.token, false);
    expect(noName.headers.get('location')).toContain('r=photo-no');
    const big = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const ok = await guestPhotoUploadRequest(await upload(big, 'big.png', { fields: { name: 'Uncle Joe' } }), deps(), inv!.token, false);
    expect(ok.headers.get('location')).toContain('r=photo-added');
    const photos = await listPhotosForGuest(db, eventId);
    expect(photos.length).toBe(1);
    expect(photos[0].width).toBe(2048);
    expect(photos[0].uploaderLabel).toBe('Uncle Joe');
    const stored = await storePhoto(mediaDir, new TextEncoder().encode('not an image')).catch(() => null);
    expect(stored).toBeNull();
  });

  it('photo reads refuse path traversal', async () => {
    expect(await readPhoto(mediaDir, '../secret')).toBeNull();
    expect(await readPhoto(mediaDir, 'not-a-uuid')).toBeNull();
  });

  it('the media directory is created on first use when its parent allows it', async () => {
    const host = await account();
    const { circleId, eventId } = await celebration(host);
    const nested = join(mediaDir, 'first-use', 'hub'); // neither level exists yet
    const ok = await hostPhotoUploadRequest(
      await upload(await png(), 'party.png', { cookie: `__Host-sk_account=${host.session}` }),
      { db, now: NOW, env: { HUB_MEDIA_DIR: nested, UNSUBSCRIBE_SECRET: 'celebrations-web-test-secret-0123456789' } },
      circleId,
      eventId,
    );
    expect(ok.headers.get('location')).toContain('r=photo-added');
    const photos = await listPhotosForMember(db, circleId, host.id, eventId);
    expect(photos?.length).toBe(1);
    expect(await readPhoto(nested, photos![0].id)).not.toBeNull();
  });

  it('an uncreatable media directory is a plain photo-no, never a throw (the Dec 1 staging defect)', async () => {
    const host = await account();
    const { circleId, eventId } = await celebration(host);
    // A regular file as the parent stands in for staging's root-owned traverse-only
    // media/: mkdir fails the same way, and the handler must answer photo-no.
    const { writeFile } = await import('node:fs/promises');
    const blocker = join(mediaDir, 'blocker-file');
    await writeFile(blocker, 'not a directory');
    const res = await hostPhotoUploadRequest(
      await upload(await png(), 'party.png', { cookie: `__Host-sk_account=${host.session}` }),
      { db, now: NOW, env: { HUB_MEDIA_DIR: join(blocker, 'hub'), UNSUBSCRIBE_SECRET: 'celebrations-web-test-secret-0123456789' } },
      circleId,
      eventId,
    );
    expect(res.headers.get('location')).toContain('r=photo-no');
    expect((await listPhotosForMember(db, circleId, host.id, eventId))?.length).toBe(0);
  });
});
