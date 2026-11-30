// When the first-visit age-band picker (components/BandPicker.tsx) may auto-open.
// The standing rule (owner, 24 Nov 2026) is: no stored band -> ask once, on whatever page
// the visit starts. Three suppressions layer on top of it:
//
//  1. DEEP-LINK LANDING (owner, 26 Nov 2026): a visitor arriving from outside (social or
//     share link) onto a specific content page is there for that page — the picker must
//     not interrupt the landing pageview, nor nag on the next navigation, so the whole
//     session is suppressed.
//  2. FAMILY HUB: the picker never appears on /family/ routes — an adult, session-gated
//     operations tool where a "Who's exploring?" modal is pure friction.
//  3. SKIP STICKS FOR THE SESSION: "Skip for now" dismisses the picker for the rest of
//     the session. It is NOT permanent: a fresh session with no stored band asks again.
//
// The band itself still lives only in localStorage ('sk-age-band', lib/age-band-client).
// The session flag here is separate, lives in sessionStorage and dies with the tab
// session. Explicit opens (the header/footer band controls, BAND_OPEN_EVENT) are NOT
// gated by any of this — a visitor can always ask to pick or change a band.

export const BAND_SESSION_SUPPRESS_KEY = 'sk-band-suppressed-session';

// URL parameters that mark a social/share arrival.
const SHARE_PARAMS = ['utm_source', 'fbclid', 'ref'] as const;

export function isFamilyHubPath(pathname: string): boolean {
  return pathname === '/family' || pathname.startsWith('/family/');
}

// A "specific content page" is an item or topic page. The homepage and every section
// index ('/', '/kids', '/topics', '/printables', '/watch', …) are single-segment
// paths; item pages ('/kids/<slug>'), topic pages ('/topics/<slug>') and everything
// else below a section sit deeper, so depth is the classifier.
export function isContentPage(pathname: string): boolean {
  return pathname.split('/').filter(Boolean).length >= 2;
}

export function hasShareParam(search: string): boolean {
  try {
    const params = new URLSearchParams(search);
    return SHARE_PARAMS.some((name) => params.has(name));
  } catch {
    return false;
  }
}

export function isExternalReferrer(referrer: string, origin: string): boolean {
  if (!referrer) return false;
  try {
    return new URL(referrer).origin !== origin;
  } catch {
    return false;
  }
}

export interface ArrivalSignals {
  pathname: string;
  referrer: string;
  origin: string;
  search: string;
}

// An external arrival onto a specific content page: the visitor followed a link from
// another origin, or the URL itself carries a social/share parameter.
export function isDeepLinkLanding(arrival: ArrivalSignals): boolean {
  return (
    isContentPage(arrival.pathname) &&
    (isExternalReferrer(arrival.referrer, arrival.origin) || hasShareParam(arrival.search))
  );
}

export type PickerSuppressionReason =
  | 'stored-band'
  | 'family-route'
  | 'session-suppressed'
  | 'deep-link-landing';

export type PickerAutoOpenDecision =
  | { open: true; suppressForSession: false }
  | { open: false; reason: PickerSuppressionReason; suppressForSession: boolean };

export interface PickerVisibilityInput extends ArrivalSignals {
  hasStoredBand: boolean;
  sessionSuppressed: boolean;
}

export function decidePickerAutoOpen(input: PickerVisibilityInput): PickerAutoOpenDecision {
  if (input.hasStoredBand) {
    return { open: false, reason: 'stored-band', suppressForSession: false };
  }
  if (isFamilyHubPath(input.pathname)) {
    return { open: false, reason: 'family-route', suppressForSession: false };
  }
  if (input.sessionSuppressed) {
    return { open: false, reason: 'session-suppressed', suppressForSession: false };
  }
  if (isDeepLinkLanding(input)) {
    return { open: false, reason: 'deep-link-landing', suppressForSession: true };
  }
  return { open: true, suppressForSession: false };
}

// Session-flag access, defensive like lib/age-band-client: where storage is blocked
// the dismissal simply does not persist and behaviour falls back to the standing rule.
export function isPickerSuppressedForSession(): boolean {
  try {
    return window.sessionStorage.getItem(BAND_SESSION_SUPPRESS_KEY) === '1';
  } catch {
    return false;
  }
}

export function suppressPickerForSession(): void {
  try {
    window.sessionStorage.setItem(BAND_SESSION_SUPPRESS_KEY, '1');
  } catch {
    // Storage blocked: the picker still closes for this page; it may ask again later.
  }
}
