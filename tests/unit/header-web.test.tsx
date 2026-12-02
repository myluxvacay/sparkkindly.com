// Header account state (user feedback, 17 Nov 2026): the header used to receive only the accounts
// feature flag, so a signed-in member saw "Sign in" everywhere, including their own account page.
// The layout now also passes the visitor's session state; these renders pin which link each state gets.
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import Header from '@/components/Header';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

describe('Header account link', () => {
  it('signed out with accounts on: Sign in, linking to the sign-in page', () => {
    const html = renderToStaticMarkup(<Header worlds={[]} signIn signedIn={false} />);
    expect(html).toContain('Sign in');
    expect(html).toContain('href="/account/sign-in"');
    expect(html).not.toContain('My Account');
  });

  it('signed in: My Account, linking to the account page, and no Sign in', () => {
    const html = renderToStaticMarkup(<Header worlds={[]} signIn signedIn />);
    expect(html).toContain('My Account');
    expect(html).toContain('href="/account"');
    expect(html).not.toContain('Sign in');
  });

  it('a child-profile session points My Account at /me/, its own page, not the adult account area', () => {
    const html = renderToStaticMarkup(<Header worlds={[]} signIn signedIn accountHref="/me/" />);
    expect(html).toContain('My Account');
    expect(html).toContain('href="/me"');
    expect(html).not.toContain('href="/account"');
  });

  it('accounts off: neither link, signed in or not', () => {
    for (const signedIn of [false, true]) {
      const html = renderToStaticMarkup(<Header worlds={[]} signIn={false} signedIn={signedIn} />);
      expect(html).not.toContain('header-signin');
    }
  });

  // The age-band control moved into the header's world row (owner, 2 Dec 2026), ending the
  // row immediately left of the More button; it used to be a standalone strip under the
  // header. Server markup shows the no-band invitation (the stored band is read on mount).
  it('the age-band control sits in the world row, immediately before More', () => {
    const html = renderToStaticMarkup(<Header worlds={[]} signIn={false} signedIn={false} />);
    expect(html).toContain('band-control-header');
    expect(html).toContain('Who’s exploring?');
    expect(html).toContain('Pick an age band');
    expect(html.indexOf('band-control-header')).toBeLessThan(html.indexOf('nav-more'));
  });
});
