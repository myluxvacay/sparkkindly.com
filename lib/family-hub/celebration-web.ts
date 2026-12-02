// Family Hub Phase 2.8 POSTs. Host actions follow the Hub's house shape (lib/family-hub/
// web.ts asAdult: Origin checked, account from the session only, membership re-checked
// inside lib/family-hub/celebrations.ts; redirects carry an outcome code, and a token
// only ever in a URL fragment). Guest actions have no session at all: the invite or
// guest token in the path is the credential, checked in the data layer on every call.
//
// Photo uploads are the Hub's first multipart forms, so they get their own guards:
// same Origin check, a declared-size pre-check, and the byte cap re-enforced in
// lib/family-hub/photos.ts before anything is decoded.
// Verified by tests/unit/family-hub-celebrations-web.test.ts.
import { readCookie, readForm, sameOrigin, seeOther } from '@/lib/admin/guard';
import { linkBase } from '@/lib/admin/sessions';
import { getContext, requireAdultContext, type AdultContext } from '@/lib/accounts/context';
import { ACCOUNT_COOKIE, forbidden } from '@/lib/accounts/web';
import { familyHubEnabled } from '@/lib/config';
import { sendEmail } from '@/lib/email';
import type { EnvLike } from '@/lib/env';
import { asAdult, f, type HubDeps } from './web';
import {
  addGuestsByEmail, addPhotoRecord, countPhotos, deletePhotoRecord, getCelebration, getInviteState, guestByCookieToken, guestByToken,
  issueInvite, notifyHostOfRsvp, remindGuests, resolveInviteFull, revokeInvite,
  setPhotoHidden, setShowGiftIdeas, submitRsvp, GUEST_LIMITS,
} from './celebrations';
import { deletePhoto, hubMediaDir, storePhoto, MAX_PHOTO_BYTES } from './photos';

export type CelebDeps = HubDeps & { env: EnvLike };

const send = (m: Parameters<typeof sendEmail>[0]) => sendEmail(m);
export const GUEST_COOKIE = 'sk_rsvp_guest';
const guestCookie = (token: string) =>
  `${GUEST_COOKIE}=${token}; Path=/family/rsvp/; Max-Age=${90 * 24 * 60 * 60}; HttpOnly; Secure; SameSite=Lax`;

const guestsBack = (circleId: string, eventId: string, code: string) =>
  seeOther(`/family/${circleId}/events/${eventId}/guests/?r=${code}#result`);

// ---- Host actions (signed-in adult member) ----

export const guestsActRequest = (request: Request, d: CelebDeps, circleId: string, eventId: string) =>
  asAdult(request, d, async (ctx, form) => {
    const action = f(form, 'action');
    const page = (code: string) => guestsBack(circleId, eventId, code);
    if (action === 'invite-create' || action === 'invite-regenerate') {
      // Membership first (a stranger's null must read as a plain failure, never as
      // "an invite exists"), then the exists check, then the issue itself.
      if (!(await getCelebration(d.db, circleId, ctx.account.id, eventId))) return page('no');
      if (action === 'invite-create' && (await getInviteState(d.db, circleId, ctx.account.id, eventId))) {
        return page('invite-exists');
      }
      const r = await issueInvite(d.db, circleId, ctx.account.id, eventId, action === 'invite-regenerate');
      if (!r) return page('no');
      return seeOther(
        `/family/${circleId}/events/${eventId}/guests/?r=${action === 'invite-create' ? 'invite-created' : 'invite-regenerated'}#g=${r.token}`,
      );
    }
    if (action === 'invite-revoke') {
      return page((await revokeInvite(d.db, circleId, ctx.account.id, eventId)) ? 'invite-revoked' : 'no');
    }
    if (action === 'add-guests') {
      const r = await addGuestsByEmail(d.db, circleId, ctx.account.id, eventId, form.get('emails'), linkBase(d.env), send, d.now, d.env);
      if (!r) return page('no');
      if (r.skipped.includes('no-invite')) return page('guests-no-invite');
      if (r.sent.length === 0 && r.skipped.includes('daily-cap')) return page('guests-capped');
      return page(r.sent.length > 0 ? 'guests-sent' : r.failed.length > 0 ? 'guests-failed' : 'guests-none');
    }
    if (action === 'remind') {
      const r = await remindGuests(d.db, circleId, ctx.account.id, eventId, linkBase(d.env), send, d.now, d.env);
      if (!r) return page('no');
      return page(r.sent > 0 ? 'remind-sent' : 'remind-none');
    }
    if (action === 'gift-ideas') {
      const on = f(form, 'show') === 'true';
      const ok = await setShowGiftIdeas(d.db, circleId, ctx.account.id, eventId, on);
      return page(ok ? (on ? 'gift-on' : 'gift-off') : 'no');
    }
    if (action === 'photo-hide' || action === 'photo-unhide') {
      const ok = await setPhotoHidden(d.db, circleId, ctx.account.id, eventId, f(form, 'photo_id'), action === 'photo-hide');
      return page(ok ? 'photo-saved' : 'no');
    }
    if (action === 'photo-delete') {
      const photoId = f(form, 'photo_id');
      const ok = await deletePhotoRecord(d.db, circleId, ctx.account.id, eventId, photoId);
      if (ok) await deletePhoto(hubMediaDir(d.env), photoId);
      return page(ok ? 'photo-deleted' : 'no');
    }
    return page('no');
  });

// Multipart variant of asAdult for the two upload endpoints. The size gate runs
// BEFORE formData() buffers anything: a request with no usable Content-Length, or
// one declaring more than the photo cap plus form slack, is refused outright
// (review finding M3 — a chunked body would otherwise be buffered whole before
// any cap could fire; browsers always send Content-Length for form posts).
function declaredSizeOk(request: Request): boolean {
  const declared = Number(request.headers.get('content-length'));
  return Number.isFinite(declared) && declared > 0 && declared <= MAX_PHOTO_BYTES + 65536;
}

async function asAdultUpload(
  request: Request,
  d: CelebDeps,
  act: (ctx: AdultContext, form: FormData) => Promise<Response>,
): Promise<Response> {
  if (!familyHubEnabled()) return new Response('Not found', { status: 404 });
  if (!sameOrigin(request)) return forbidden();
  if (!declaredSizeOk(request)) return forbidden();
  const ctx = await getContext(d.db, readCookie(request, ACCOUNT_COOKIE), d.now);
  if (!ctx) return seeOther('/account/sign-in/');
  const adult = requireAdultContext(ctx);
  if (!adult) return forbidden();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return forbidden();
  }
  return act(adult, form);
}

async function storeUploadedPhoto(
  d: CelebDeps,
  eventId: string,
  form: FormData,
  uploader: { userId: string | null; guestId: string | null; label: string },
  recheck?: () => Promise<boolean>,
): Promise<'added' | 'full' | 'no'> {
  const file = form.get('photo');
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_PHOTO_BYTES) return 'no';
  // A full album is refused before any decoding work happens (the locked re-check
  // inside addPhotoRecord remains the race-safe enforcement).
  if ((await countPhotos(d.db, eventId)) >= GUEST_LIMITS.photosPerEvent) return 'full';
  let stored;
  try {
    stored = await storePhoto(hubMediaDir(d.env), new Uint8Array(await file.arrayBuffer()));
  } catch (err) {
    // The client only ever sees the friendly 'photo-no' outcome, but the real cause
    // (an unwritable media directory, a sharp failure) must reach the server log —
    // without this line the Dec 1 staging failure was undiagnosable from outside.
    console.error('celebration photo store failed:', (err as Error).message);
    return 'no';
  }
  // The credential is re-checked after the (slow) decode: an invite revoked or
  // regenerated while the upload was in flight must not land a photo (finding L2).
  if (recheck && !(await recheck())) {
    await deletePhoto(hubMediaDir(d.env), stored.photoId);
    return 'no';
  }
  const r = await addPhotoRecord(d.db, eventId, { photoId: stored.photoId, width: stored.width, height: stored.height, ...uploader });
  if (r !== 'added') {
    await deletePhoto(hubMediaDir(d.env), stored.photoId);
    return r === 'full' ? 'full' : 'no';
  }
  return 'added';
}

export const hostPhotoUploadRequest = (request: Request, d: CelebDeps, circleId: string, eventId: string) =>
  asAdultUpload(request, d, async (ctx, form) => {
    const celebration = await getCelebration(d.db, circleId, ctx.account.id, eventId);
    if (!celebration) return guestsBack(circleId, eventId, 'no');
    // The uploader label is guest-visible on the album, so it is NEVER the account
    // email (review finding H1) — just "Host".
    const r = await storeUploadedPhoto(d, eventId, form, { userId: ctx.account.id, guestId: null, label: 'Host' },
      async () => !!(await getCelebration(d.db, circleId, ctx.account.id, eventId)));
    return guestsBack(circleId, eventId, r === 'added' ? 'photo-added' : r === 'full' ? 'photo-full' : 'photo-no');
  });

// ---- Guest actions (token is the credential; no session) ----

async function guestForm(request: Request): Promise<URLSearchParams | null> {
  if (!familyHubEnabled()) return null;
  if (!sameOrigin(request)) return null;
  return readForm(request);
}

const rsvpBack = (base: string, code: string, cookie?: string) => seeOther(`${base}?r=${code}#result`, cookie);

export const respondSharedRequest = (request: Request, d: CelebDeps, token: string) =>
  (async () => {
    const form = await guestForm(request);
    if (!form) return forbidden();
    const resolved = await resolveInviteFull(d.db, token, d.now);
    if (!resolved) return new Response('Not found', { status: 404 });
    const cookieToken = readCookie(request, GUEST_COOKIE);
    const bound = cookieToken ? await guestByCookieToken(d.db, resolved.view.eventId, cookieToken) : null;
    const outcome = await submitRsvp(d.db, resolved.view, resolved.generation, bound?.id ?? null, {
      name: form.get('name'), status: form.get('status'), partySize: form.get('party_size'), note: form.get('note'), email: form.get('email'),
    }, d.now, d.env);
    const base = `/family/rsvp/${token}/`;
    if (outcome.result !== 'saved') return rsvpBack(base, outcome.result);
    await notifyHostOfRsvp(d.db, resolved.view, outcome.guest, outcome.prevStatus, send, d.now);
    // A freshly minted personal token rides in the fragment (shown once by the page's
    // island as the guest's keep-this-link) and in the binding cookie.
    const headers: Record<string, string> = {
      Location: `${base}?r=saved${outcome.guestToken ? `#p=${outcome.guestToken}` : '#result'}`,
      'Cache-Control': 'no-store',
    };
    if (outcome.guestToken) headers['Set-Cookie'] = guestCookie(outcome.guestToken);
    return new Response(null, { status: 303, headers });
  })();

export const respondPersonalRequest = (request: Request, d: CelebDeps, guestToken: string) =>
  (async () => {
    const form = await guestForm(request);
    if (!form) return forbidden();
    const resolved = await guestByToken(d.db, guestToken);
    if (!resolved) return new Response('Not found', { status: 404 });
    const outcome = await submitRsvp(d.db, resolved.view, resolved.generation, resolved.guest.id, {
      name: form.get('name'), status: form.get('status'), partySize: form.get('party_size'), note: form.get('note'), email: form.get('email'),
    }, d.now, d.env);
    const base = `/family/rsvp/g/${guestToken}/`;
    if (outcome.result !== 'saved') return rsvpBack(base, outcome.result);
    await notifyHostOfRsvp(d.db, resolved.view, outcome.guest, outcome.prevStatus, send, d.now);
    return rsvpBack(base, 'saved', guestCookie(guestToken));
  })();

export const guestPhotoUploadRequest = (request: Request, d: CelebDeps, token: string, personal: boolean) =>
  (async () => {
    if (!familyHubEnabled()) return new Response('Not found', { status: 404 });
    if (!sameOrigin(request)) return forbidden();
    if (!declaredSizeOk(request)) return forbidden();
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return forbidden();
    }
    if (personal) {
      const resolved = await guestByToken(d.db, token);
      if (!resolved) return new Response('Not found', { status: 404 });
      const r = await storeUploadedPhoto(d, resolved.view.eventId, form, { userId: null, guestId: resolved.guest.id, label: resolved.guest.name },
        async () => !!(await guestByToken(d.db, token)));
      return rsvpBack(`/family/rsvp/g/${token}/`, r === 'added' ? 'photo-added' : r === 'full' ? 'photo-full' : 'photo-no');
    }
    const resolved = await resolveInviteFull(d.db, token, d.now);
    if (!resolved) return new Response('Not found', { status: 404 });
    const cookieToken = readCookie(request, GUEST_COOKIE);
    const bound = cookieToken ? await guestByCookieToken(d.db, resolved.view.eventId, cookieToken) : null;
    const typed = form.get('name');
    const label = bound?.name ?? (typeof typed === 'string' ? typed.trim().slice(0, 60) : '');
    if (!label) return rsvpBack(`/family/rsvp/${token}/`, 'photo-no');
    const r = await storeUploadedPhoto(d, resolved.view.eventId, form, { userId: null, guestId: bound?.id ?? null, label },
      async () => !!(await resolveInviteFull(d.db, token, d.now)));
    return rsvpBack(`/family/rsvp/${token}/`, r === 'added' ? 'photo-added' : r === 'full' ? 'photo-full' : 'photo-no');
  })();
