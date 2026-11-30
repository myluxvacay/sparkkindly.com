// Age-band picker visibility (owner rulings, 26 Nov 2026): the first-visit picker must not
// interrupt a social deep-link landing, must never appear on the Family Hub routes, and a
// "Skip for now" dismissal holds for the rest of the session — while the standing defaults
// stay untouched (no stored band + an ordinary arrival still asks; a stored band never asks).
import { describe, it, expect, beforeEach } from 'vitest';
import {
  BAND_SESSION_SUPPRESS_KEY,
  decidePickerAutoOpen,
  hasShareParam,
  isContentPage,
  isDeepLinkLanding,
  isExternalReferrer,
  isFamilyHubPath,
  isPickerSuppressedForSession,
  suppressPickerForSession,
  type PickerVisibilityInput,
} from '@/lib/age-band/picker-visibility';

const ORIGIN = 'https://staging.sparkkindly.com';

const input = (over: Partial<PickerVisibilityInput>): PickerVisibilityInput => ({
  pathname: '/',
  hasStoredBand: false,
  sessionSuppressed: false,
  referrer: '',
  origin: ORIGIN,
  search: '',
  ...over,
});

describe('isFamilyHubPath', () => {
  it('matches the hub root and everything under it, nothing else', () => {
    expect(isFamilyHubPath('/family')).toBe(true);
    expect(isFamilyHubPath('/family/66c629b9/chores')).toBe(true);
    expect(isFamilyHubPath('/family-hub')).toBe(false);
    expect(isFamilyHubPath('/kids')).toBe(false);
    expect(isFamilyHubPath('/')).toBe(false);
  });
});

describe('isContentPage', () => {
  it('the homepage and section indexes are not content pages', () => {
    for (const p of ['/', '/kids', '/discover', '/topics', '/printables', '/watch', '/games', '/quiz', '/search']) {
      expect(isContentPage(p)).toBe(false);
    }
  });

  it('item and topic pages are content pages', () => {
    for (const p of ['/kids/how-a-whale-breathes', '/topics/how-things-work', '/printables/counting-sheet', '/discover/space-facts']) {
      expect(isContentPage(p)).toBe(true);
    }
  });
});

describe('arrival signals', () => {
  it('recognises the social/share parameters and ignores ordinary ones', () => {
    expect(hasShareParam('?utm_source=facebook')).toBe(true);
    expect(hasShareParam('?fbclid=IwAR123')).toBe(true);
    expect(hasShareParam('?ref=share')).toBe(true);
    expect(hasShareParam('?page=2&utm_medium=email')).toBe(false);
    expect(hasShareParam('')).toBe(false);
  });

  it('an external referrer is any different origin; empty or unparseable is not external', () => {
    expect(isExternalReferrer('https://www.facebook.com/post/1', ORIGIN)).toBe(true);
    expect(isExternalReferrer('https://l.instagram.com/?u=x', ORIGIN)).toBe(true);
    expect(isExternalReferrer(`${ORIGIN}/topics/`, ORIGIN)).toBe(false);
    expect(isExternalReferrer('', ORIGIN)).toBe(false);
    expect(isExternalReferrer('not a url', ORIGIN)).toBe(false);
  });

  it('a deep-link landing needs BOTH a content page and an external signal', () => {
    expect(isDeepLinkLanding({ pathname: '/kids/x', referrer: 'https://www.facebook.com/', origin: ORIGIN, search: '' })).toBe(true);
    expect(isDeepLinkLanding({ pathname: '/kids/x', referrer: '', origin: ORIGIN, search: '?utm_source=instagram' })).toBe(true);
    // Content page, but an in-site or direct arrival: not a deep link.
    expect(isDeepLinkLanding({ pathname: '/kids/x', referrer: `${ORIGIN}/`, origin: ORIGIN, search: '' })).toBe(false);
    expect(isDeepLinkLanding({ pathname: '/kids/x', referrer: '', origin: ORIGIN, search: '' })).toBe(false);
    // External signal, but the landing page is the homepage or a section index: not suppressed.
    expect(isDeepLinkLanding({ pathname: '/', referrer: 'https://www.facebook.com/', origin: ORIGIN, search: '?fbclid=1' })).toBe(false);
    expect(isDeepLinkLanding({ pathname: '/topics', referrer: 'https://www.facebook.com/', origin: ORIGIN, search: '?utm_source=facebook' })).toBe(false);
  });
});

describe('decidePickerAutoOpen — unchanged defaults', () => {
  it('homepage, first visit, no band, ordinary arrival: the picker opens', () => {
    expect(decidePickerAutoOpen(input({}))).toEqual({ open: true, suppressForSession: false });
  });

  it('a stored band never opens it, on any page', () => {
    expect(decidePickerAutoOpen(input({ hasStoredBand: true }))).toMatchObject({ open: false, reason: 'stored-band' });
    expect(
      decidePickerAutoOpen(input({ hasStoredBand: true, pathname: '/kids/x', referrer: 'https://www.facebook.com/', search: '?fbclid=1' })),
    ).toMatchObject({ open: false, reason: 'stored-band' });
  });

  it('an external arrival on the homepage or a section index still opens it', () => {
    expect(decidePickerAutoOpen(input({ referrer: 'https://www.facebook.com/', search: '?utm_source=facebook' }))).toEqual({
      open: true,
      suppressForSession: false,
    });
    expect(decidePickerAutoOpen(input({ pathname: '/printables', referrer: 'https://www.facebook.com/' }))).toEqual({
      open: true,
      suppressForSession: false,
    });
  });

  it('a content page reached directly or from inside the site still opens it', () => {
    expect(decidePickerAutoOpen(input({ pathname: '/kids/x' }))).toEqual({ open: true, suppressForSession: false });
    expect(decidePickerAutoOpen(input({ pathname: '/kids/x', referrer: `${ORIGIN}/topics/` }))).toEqual({
      open: true,
      suppressForSession: false,
    });
  });
});

describe('decidePickerAutoOpen — rule 1: deep-link landing', () => {
  it('external referrer onto an item page: no picker, and the session is suppressed', () => {
    expect(decidePickerAutoOpen(input({ pathname: '/kids/how-a-whale-breathes', referrer: 'https://www.facebook.com/' }))).toEqual({
      open: false,
      reason: 'deep-link-landing',
      suppressForSession: true,
    });
  });

  it('a share parameter alone (no referrer) onto a topic page does the same', () => {
    expect(decidePickerAutoOpen(input({ pathname: '/topics/how-things-work', search: '?utm_source=instagram' }))).toEqual({
      open: false,
      reason: 'deep-link-landing',
      suppressForSession: true,
    });
    expect(decidePickerAutoOpen(input({ pathname: '/printables/sheet', search: '?fbclid=abc' }))).toMatchObject({
      open: false,
      reason: 'deep-link-landing',
      suppressForSession: true,
    });
  });
});

describe('decidePickerAutoOpen — rule 2: Family Hub', () => {
  it('never opens on /family/ routes, whatever the arrival', () => {
    expect(decidePickerAutoOpen(input({ pathname: '/family' }))).toMatchObject({ open: false, reason: 'family-route' });
    expect(
      decidePickerAutoOpen(input({ pathname: '/family/66c629b9/chores', referrer: 'https://www.facebook.com/', search: '?fbclid=1' })),
    ).toMatchObject({ open: false, reason: 'family-route' });
  });
});

describe('decidePickerAutoOpen — rule 3: skip sticks for the session', () => {
  it('a session-suppressed visitor is not asked again, even on the homepage', () => {
    expect(decidePickerAutoOpen(input({ sessionSuppressed: true }))).toEqual({
      open: false,
      reason: 'session-suppressed',
      suppressForSession: false,
    });
    expect(decidePickerAutoOpen(input({ sessionSuppressed: true, pathname: '/kids/x' }))).toMatchObject({
      open: false,
      reason: 'session-suppressed',
    });
  });
});

describe('the session flag itself', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it('starts unset, and suppressPickerForSession sets exactly the documented key', () => {
    expect(isPickerSuppressedForSession()).toBe(false);
    suppressPickerForSession();
    expect(window.sessionStorage.getItem(BAND_SESSION_SUPPRESS_KEY)).toBe('1');
    expect(BAND_SESSION_SUPPRESS_KEY).toBe('sk-band-suppressed-session');
    expect(isPickerSuppressedForSession()).toBe(true);
    // The flag is session-scoped only: the band's localStorage key is never touched.
    expect(window.localStorage.getItem('sk-age-band')).toBe(null);
  });
});
