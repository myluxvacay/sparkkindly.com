'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { BAND_OPEN_EVENT, BAND_PICKER_OPTIONS, loadAgeBand, saveAgeBand, type StoredBand } from '@/lib/age-band-client';
import {
  decidePickerAutoOpen,
  isFamilyHubPath,
  isPickerSuppressedForSession,
  suppressPickerForSession,
} from '@/lib/age-band/picker-visibility';

// Spark's first-visit age-band picker (owner rules, 24 Nov 2026): a visitor picks a BAND only —
// never an exact age or birthdate — and the choice is kept in the browser (lib/age-band-client)
// until they change it via the band controls (top strip and footer), which reopen this dialog
// with 'sk-band-open'.
// Nothing is hard-hidden by the band anywhere; it only leads listings and the daily question.
// Shows only when no stored value exists, so a returning visitor is never asked twice.
// Auto-open is gated by lib/age-band/picker-visibility (owner ruling, 26 Nov 2026): no modal
// on a social deep-link landing, never on the Family Hub routes, and "Skip for now" holds
// for the rest of the session. Explicit opens from the band controls are never gated.
export default function BandPicker() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const onFamilyRoute = isFamilyHubPath(pathname ?? '');
  const dialogRef = useRef<HTMLDivElement>(null);
  const lastFocusRef = useRef<Element | null>(null);

  useEffect(() => {
    // Deferred so no state is set synchronously in the effect (the SparkAssistant pattern).
    // The picker mounts once in the root layout, so this runs on the session's landing
    // pageview — the one moment the referrer / share-parameter signals describe.
    const initial = setTimeout(() => {
      const decision = decidePickerAutoOpen({
        pathname: window.location.pathname,
        hasStoredBand: loadAgeBand() !== null,
        sessionSuppressed: isPickerSuppressedForSession(),
        referrer: document.referrer,
        origin: window.location.origin,
        search: window.location.search,
      });
      if (decision.suppressForSession) suppressPickerForSession();
      if (decision.open) setOpen(true);
    }, 0);
    const onOpen = () => {
      // The band controls may always open the picker — except on the Family Hub routes.
      if (!isFamilyHubPath(window.location.pathname)) setOpen(true);
    };
    window.addEventListener(BAND_OPEN_EVENT, onOpen);
    return () => {
      clearTimeout(initial);
      window.removeEventListener(BAND_OPEN_EVENT, onOpen);
    };
  }, []);

  // Derived, not state: on a Family Hub route the picker is never shown, even if it was
  // open when the navigation happened.
  const visible = open && !onFamilyRoute;

  useEffect(() => {
    if (!visible) return;
    lastFocusRef.current = document.activeElement;
    // Focus the dialog itself first, so keyboard and screen-reader users land on the question.
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
      // Focus trap: the dialog is aria-modal, so Tab must cycle among its own focusable
      // elements rather than escaping into the page behind the backdrop.
      if (e.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusable = Array.from(
          dialog.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (lastFocusRef.current instanceof HTMLElement) lastFocusRef.current.focus();
    };
  }, [visible]);

  if (!visible) return null;

  const choose = (band: StoredBand) => {
    saveAgeBand(band);
    setOpen(false);
  };

  // "Skip for now" dismisses the picker for the whole session (owner ruling, 26 Nov 2026):
  // it must not reappear on the next navigation. A fresh session asks again.
  const skip = () => {
    suppressPickerForSession();
    setOpen(false);
  };

  return (
    <div className="band-picker-backdrop">
      <div
        className="band-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby="band-picker-heading"
        ref={dialogRef}
        tabIndex={-1}
      >
        <img src="/brand/spark.webp" width={88} height={130} alt="" className="band-picker-spark" />
        <h2 id="band-picker-heading">Who&rsquo;s exploring today?</h2>
        <p>
          Pick an age band and SparkKindly will lead with things that fit. We never ask an exact age,
          and you can change this any time from the top or bottom of the page.
        </p>
        <div className="band-picker-options" role="group" aria-label="Age bands">
          {BAND_PICKER_OPTIONS.map((o) => (
            <button key={o.value} type="button" className="button band-picker-option" onClick={() => choose(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
        <button type="button" className="underlined band-picker-skip" onClick={skip}>
          Skip for now
        </button>
      </div>
    </div>
  );
}
