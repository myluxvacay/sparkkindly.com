// BandPicker suppression wiring (owner rulings, 26 Nov 2026): the pure rules live in
// lib/age-band/picker-visibility (tests/unit/picker-visibility.test.ts); these renders pin
// that the component actually applies them — skip writes the session flag, a deep-link
// landing never shows the dialog, /family/ never renders it, and the band controls can
// still open it on demand after a skip.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BandPicker from '@/components/BandPicker';
import { openBandPicker } from '@/lib/age-band-client';
import { BAND_SESSION_SUPPRESS_KEY } from '@/lib/age-band/picker-visibility';

const nav = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

// Point both the router hook and the real jsdom URL at the page under test: the component
// reads the arrival signals (path, share params) from window.location at mount.
const goto = (path: string) => {
  nav.pathname = path.split('?')[0];
  window.history.replaceState(null, '', path);
};

// Long enough for the component's deferred (setTimeout 0) auto-open check to have run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  goto('/');
});

describe('BandPicker', () => {
  it('default: a first visit to the homepage with no band opens the picker', async () => {
    render(<BandPicker />);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Who’s exploring today/ })).toBeTruthy();
  });

  it('a stored band never opens it', async () => {
    window.localStorage.setItem('sk-age-band', '6-8');
    render(<BandPicker />);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('rule 3: "Skip for now" closes it and holds for the rest of the session', async () => {
    const first = render(<BandPicker />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip for now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.sessionStorage.getItem(BAND_SESSION_SUPPRESS_KEY)).toBe('1');
    // Skipping stores no band — the choice itself is unchanged behaviour.
    expect(window.localStorage.getItem('sk-age-band')).toBe(null);

    // A later page load in the same session (fresh mount) does not ask again.
    first.unmount();
    render(<BandPicker />);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('after a skip, the band controls can still open the picker on demand', async () => {
    render(<BandPicker />);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip for now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    openBandPicker();
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('rule 1: a social deep-link landing on an item page shows no picker and suppresses the session', async () => {
    goto('/kids/how-a-whale-breathes?utm_source=facebook');
    render(<BandPicker />);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.sessionStorage.getItem(BAND_SESSION_SUPPRESS_KEY)).toBe('1');
  });

  it('rule 2: the Family Hub routes never render the picker, even on an explicit open', async () => {
    goto('/family/66c629b9-8e74-4315-abe4-f3489125c865');
    render(<BandPicker />);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    openBandPicker();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    // …and merely visiting the Hub does not suppress the picker elsewhere.
    expect(window.sessionStorage.getItem(BAND_SESSION_SUPPRESS_KEY)).toBe(null);
  });

  it('picking a band still stores it and closes, exactly as before', async () => {
    render(<BandPicker />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ages 6–8' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.localStorage.getItem('sk-age-band')).toBe('6-8');
  });
});
