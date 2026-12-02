'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { World } from '@/lib/public/worlds';
import WorldIcon from '@/components/WorldIcon';
import BandControl from '@/components/BandControl';

// Header — Concept A (owner-approved, 2 Dec 2026). Two rows inside a warm cream card:
// row 1 is the brand (real logo + wordmark + tagline) and the actions (search, theme,
// account, Today's quiz pill); row 2 is the world row — five worlds in the open, with
// Save, Printables, STEM and Watch & Follow gathered under a More menu at the right end.
// Utility icons below are drawn in the same single-stroke line style as WorldIcon.

const iconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

const searchIcon = (
  <svg {...iconProps}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.8-3.8" />
  </svg>
);
const accountIcon = (
  <svg {...iconProps}>
    <circle cx="12" cy="8" r="3.6" />
    <path d="M5 20c1.4-3.2 4-4.8 7-4.8s5.6 1.6 7 4.8" />
  </svg>
);
const sparkleIcon = (
  <svg {...iconProps}>
    <path d="M12 4l1.7 4.8L18.5 10l-4.8 1.7L12 16.5l-1.7-4.8L5.5 10l4.8-1.2z" />
    <path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
  </svg>
);
const gridIcon = (
  <svg {...iconProps}>
    <rect x="4" y="4" width="7" height="7" rx="1.5" />
    <rect x="13" y="4" width="7" height="7" rx="1.5" />
    <rect x="4" y="13" width="7" height="7" rx="1.5" />
    <rect x="13" y="13" width="7" height="7" rx="1.5" />
  </svg>
);
const chevronIcon = (
  <svg {...iconProps}>
    <path d="M6 9.5l6 6 6-6" />
  </svg>
);
const printablesIcon = (
  <svg {...iconProps}>
    <path d="M7 8V4.5h10V8" />
    <rect x="4.5" y="8" width="15" height="8" rx="1.5" />
    <path d="M7 13.5h10v6H7z" />
  </svg>
);
const stemIcon = (
  <svg {...iconProps}>
    <circle cx="12" cy="12" r="1.4" />
    <ellipse cx="12" cy="12" rx="9" ry="3.8" />
    <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(65 12 12)" />
    <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(-65 12 12)" />
  </svg>
);
const watchIcon = (
  <svg {...iconProps}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M10.2 8.7l5.3 3.3-5.3 3.3z" />
  </svg>
);

export default function Header({ worlds, signIn = false, signedIn = false, accountHref = '/account/' }: { worlds: World[]; signIn?: boolean; signedIn?: boolean; accountHref?: string }) {
  const [open, setOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const moreWrap = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const onKids = pathname.startsWith('/kids/');
  function close(restore = false) {
    setOpen(false);
    setMoreOpen(false);
    if (restore) button.current?.focus();
  }
  function closeMore(restore = false) {
    setMoreOpen(false);
    if (restore) moreButton.current?.focus();
  }
  function toggleTheme() {
    const el = document.documentElement;
    const next = el.dataset.theme === 'dark' ? 'light' : 'dark';
    el.dataset.theme = next;
    try {
      localStorage.setItem('sk-theme', next);
    } catch {}
  }
  // The More menu closes on any pointer-down outside it (Escape is handled on the header).
  useEffect(() => {
    if (!moreOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (moreWrap.current && !moreWrap.current.contains(e.target as Node)) setMoreOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [moreOpen]);
  // Kids (ages 6-9, with a grown-up) sits apart from the teen worlds, labelled for the families it serves;
  // its route and link name are unchanged. Save moves under More so the row never crowds; its route,
  // name and icon are unchanged.
  const kids = worlds.find((w) => w.slug === 'kids');
  const save = worlds.find((w) => w.slug === 'save');
  const rowWorlds = worlds.filter((w) => w.slug !== 'save');
  const worldLink = (w: World, label?: React.ReactNode) => (
    <Link
      className="nav-world"
      aria-current={pathname.startsWith(`/${w.slug}/`) ? 'page' : undefined}
      key={w.slug}
      href={`/${w.slug}/`}
      onClick={() => close()}
    >
      <span className={`nav-ic nav-ic-${w.color ?? 'gold'}`} aria-hidden="true">
        <WorldIcon slug={w.slug} fallback={w.icon} />
      </span>
      {label ?? w.name}
    </Link>
  );
  const extraLink = (href: string, icon: React.ReactNode, label: string) => (
    <Link
      className="nav-world"
      aria-current={pathname.startsWith(href) ? 'page' : undefined}
      key={href}
      href={href}
      onClick={() => close()}
    >
      <span className="nav-ic nav-ic-plum" aria-hidden="true">
        {icon}
      </span>
      {label}
    </Link>
  );
  return (
    <header
      className="site-header"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        if (moreOpen) {
          e.preventDefault();
          closeMore(true);
        } else if (open) {
          e.preventDefault();
          close(true);
        }
      }}
    >
      <div className="header-card">
        <div className="header-top">
          <Link className="wordmark" href="/" onClick={() => close()}>
            <img className="brand-badge" src="/brand/badge-128.webp" width={64} height={64} alt="" />
            <span className="brand-text">
              <span className="brand-name">
                Spark<span>Kindly</span>
              </span>
              <span className="brand-tagline">Think sharp. Be kind.</span>
            </span>
          </Link>
          <div className="header-actions">
            <Link className="header-icon-btn header-search-btn" href="/search/" aria-label="Search" onClick={() => close()}>
              {searchIcon}
            </Link>
            {!onKids && (
              <button type="button" className="theme-toggle header-icon-btn" aria-label="Toggle dark mode" onClick={toggleTheme}>
                <svg className="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
                </svg>
                <svg className="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
              </button>
            )}
            {signIn &&
              !onKids &&
              (signedIn ? (
                <Link className="header-signin header-icon-btn" href={accountHref} aria-label="My Account" onClick={() => close()}>
                  {accountIcon}
                  <span className="visually-hidden">My Account</span>
                </Link>
              ) : (
                <Link className="header-signin header-icon-btn" href="/account/sign-in/" aria-label="Sign in" onClick={() => close()}>
                  {accountIcon}
                  <span className="visually-hidden">Sign in</span>
                </Link>
              ))}
            <Link className="button nav-quiz" href="/quiz/#play-panel" onClick={() => close()}>
              {sparkleIcon}Today’s quiz <span aria-hidden="true">↗</span>
            </Link>
            <button
              ref={button}
              className="menu-toggle"
              aria-expanded={open}
              aria-controls="main-nav"
              onClick={() => {
                setOpen(!open);
                setMoreOpen(false);
              }}
            >
              {open ? 'Close ✕' : 'Menu ☰'}
            </button>
          </div>
        </div>
        <nav id="main-nav" aria-label="Main navigation" className={open ? 'main-nav open' : 'main-nav'}>
          <div className="nav-worlds">
            {rowWorlds.map((w) =>
              w.slug === 'kids' && kids
                ? worldLink(
                    w,
                    <>
                      {kids.name}
                      <span className="nav-families" aria-hidden="true">
                        {' '}
                        · for families
                      </span>
                    </>,
                  )
                : worldLink(w),
            )}
            {/* The age-band control ends the row, immediately left of More (owner, 2 Dec 2026):
                it used to be a standalone strip under the header. On mobile it becomes a row
                of the nav panel. It shares the one band state with the footer control. */}
            <BandControl variant="header" />
            <div
              className="nav-more"
              ref={moreWrap}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMoreOpen(false);
              }}
            >
              <button
                ref={moreButton}
                type="button"
                className="nav-more-btn"
                aria-expanded={moreOpen}
                aria-haspopup="true"
                onClick={() => setMoreOpen(!moreOpen)}
              >
                <span className="nav-ic nav-ic-plum" aria-hidden="true">
                  {gridIcon}
                </span>
                More
                <span className={moreOpen ? 'nav-chev open' : 'nav-chev'} aria-hidden="true">
                  {chevronIcon}
                </span>
              </button>
              <div className={moreOpen ? 'nav-more-menu open' : 'nav-more-menu'}>
                {save && worldLink(save)}
                {extraLink('/printables/', printablesIcon, 'Printables')}
                {extraLink('/stem/', stemIcon, 'STEM')}
                {extraLink('/watch/', watchIcon, 'Watch & Follow')}
              </div>
            </div>
            <span className="nav-search-row">{extraLink('/search/', searchIcon, 'Search')}</span>
          </div>
          <Link className="button nav-quiz-mobile" href="/quiz/#play-panel" onClick={() => close()}>
            Today’s quiz <span aria-hidden="true">↗</span>
          </Link>
        </nav>
      </div>
    </header>
  );
}
