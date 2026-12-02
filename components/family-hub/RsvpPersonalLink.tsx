'use client';
// Shows a guest their personal RSVP link exactly once, from the #p= fragment the
// respond redirect carries after their first answer (the token is stored server-side
// only as a hash). The same token is bound in a cookie, so this browser remembers
// them anyway; the link is for coming back from another phone or computer.
import { useState, useSyncExternalStore } from 'react';

const readHashToken = (): string | null => {
  const m = /#p=([0-9a-f]{32,})/.exec(window.location.hash);
  return m ? m[1] : null;
};
const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

export default function RsvpPersonalLink() {
  const token = useSyncExternalStore(subscribe, readHashToken, () => null);
  const [dismissed, setDismissed] = useState(false);
  if (!token || dismissed) return null;
  const link = `${window.location.origin}/family/rsvp/g/${token}/`;
  return (
    <div style={{ border: '2px solid #6d28d9', borderRadius: 8, padding: 12, margin: '12px 0' }}>
      <p style={{ marginTop: 0 }}>
        <strong>Your personal link</strong> — keep it to change your answer later or add photos from another
        phone. This browser already remembers you.
      </p>
      <p style={{ overflowWrap: 'anywhere' }}>
        <a href={link}>{link}</a>
      </p>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(link);
        }}
      >
        Copy link
      </button>{' '}
      <button
        type="button"
        onClick={() => {
          history.replaceState(null, '', window.location.pathname + window.location.search);
          setDismissed(true);
        }}
      >
        Done
      </button>
    </div>
  );
}
