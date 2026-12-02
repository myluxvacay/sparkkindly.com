'use client';
// Turns the one-time calendar-feed token in the URL fragment (#c=…) into the subscribe
// buttons. The token is stored on the server only as a hash, so this moment — right
// after creating or regenerating — is the one time the link exists in the clear; the
// fragment is never sent to a server, and "Done" clears it from the address bar.
// If the link is lost, regenerating makes a fresh one (and disconnects the old).
import { useState, useSyncExternalStore } from 'react';

const readHashToken = (): string | null => {
  const m = /#c=([0-9a-f]{32,})/.exec(window.location.hash);
  return m ? m[1] : null;
};
const subscribe = (cb: () => void) => {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
};

export default function CalendarFeedLink() {
  const token = useSyncExternalStore(subscribe, readHashToken, () => null);
  const [dismissed, setDismissed] = useState(false);
  if (!token || dismissed) return null;
  const feedUrl = `${window.location.origin}/family/calendar/${token}.ics/`;
  const webcalUrl = feedUrl.replace(/^https?:\/\//, 'webcal://');
  const googleUrl = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(feedUrl)}`;
  return (
    <div style={{ border: '2px solid #6d28d9', borderRadius: 8, padding: 12, margin: '12px 0' }}>
      <p style={{ marginTop: 0 }}>
        <strong>Your calendar link is ready.</strong> Add it to your phone calendar now — for safety it is only shown once.
        If you lose it, use “Regenerate link” below (that disconnects the old link).
      </p>
      <p>
        <a href={webcalUrl}>Add to Apple Calendar</a> ·{' '}
        <a href={googleUrl} target="_blank" rel="noreferrer">
          Add to Google Calendar
        </a>
      </p>
      <p style={{ overflowWrap: 'anywhere' }}>
        <small>{feedUrl}</small>
      </p>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(feedUrl);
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
