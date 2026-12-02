// One drawn icon set for the six worlds (Unslop polish pass, 2 Dec 2026): line icons in a
// single stroke (1.5, round caps and joins) on a 24 grid, coloured by currentColor so the
// surface decides the ink. They replace the dingbat glyphs (✳ ◎ ⌘ ↗ ◇ ☀) that used to sit in
// the world cards and story-card tiles — mixed symbol sets at mixed optical sizes, with
// Grow's mark doubling as the link arrow. Unknown slugs fall back to whatever glyph the
// caller passes, so database worlds beyond the six keep their mark.
const PATHS: Record<string, React.ReactNode> = {
  // Play — a kite: the diamond, its spars and nothing else.
  play: (
    <>
      <path d="M12 3l6.5 7L12 21l-6.5-11z" />
      <path d="M5.5 10h13" />
      <path d="M12 3v18" />
    </>
  ),
  // Discover — a compass: the ring and its needle.
  discover: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" />
    </>
  ),
  // Together — two circles, overlapping.
  together: (
    <>
      <circle cx="9" cy="12" r="5.5" />
      <circle cx="15" cy="12" r="5.5" />
    </>
  ),
  // Grow — a sprout: stem, two leaves.
  grow: (
    <>
      <path d="M12 21v-8" />
      <path d="M12 13c-3 0-5.8-2-6-5.8 3.5 0 6 2.2 6 5.8z" />
      <path d="M12 10c0-2.6 1.8-4.4 5-4.6 0 3.2-2 4.8-5 4.6z" />
    </>
  ),
  // Save — a savings jar with a coin inside.
  save: (
    <>
      <path d="M7 8h10v10a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3z" />
      <path d="M5.5 4.5h13" />
      <path d="M8.5 4.5V8M15.5 4.5V8" />
      <circle cx="12" cy="14" r="2.2" />
    </>
  ),
  // Kids — a sun: the disc and eight short rays.
  kids: (
    <>
      <circle cx="12" cy="12" r="3.6" />
      <path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6" />
    </>
  ),
};

export default function WorldIcon({ slug, fallback }: { slug?: string | null; fallback?: React.ReactNode }) {
  const paths = slug ? PATHS[slug] : undefined;
  if (!paths) return <>{fallback}</>;
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {paths}
    </svg>
  );
}
