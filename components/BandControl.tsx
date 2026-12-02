'use client';
import { openBandPicker, storedBandLabel, useAgeBand } from '@/lib/age-band-client';

// The age-band control: shows the band this browser is exploring as and reopens the picker
// (BandPicker listens for 'sk-band-open'). It renders in two places — the header's world row
// (variant="header", immediately left of the More button; moved there 2 Dec 2026 from the
// standalone strip that used to sit under the header, which the owner found wasteful) and the
// footer (the default). Both instances share the one band state via useAgeBand/
// 'sk-band-changed', so changing the band through either updates both at once.
// With no band picked yet it is the invitation to pick one. Nothing is hidden by the band —
// it only leads listings and the daily question.
export default function BandControl({ variant = 'footer' }: { variant?: 'footer' | 'header' }) {
  const { band } = useAgeBand();
  if (variant === 'header') {
    if (band === null) {
      return (
        <p className="band-control band-control-header">
          Who&rsquo;s exploring?
          <button type="button" className="band-pill" onClick={openBandPicker}>
            Pick an age band
          </button>
        </p>
      );
    }
    return (
      <p className="band-control band-control-header">
        Exploring as: {storedBandLabel(band)}
        <button type="button" className="band-pill" onClick={openBandPicker}>
          Change
        </button>
      </p>
    );
  }
  if (band === null) {
    return (
      <p className="band-control">
        <button type="button" className="underlined" onClick={openBandPicker}>
          Choose an age band
        </button>
      </p>
    );
  }
  return (
    <p className="band-control">
      Exploring as: {storedBandLabel(band)} ·{' '}
      <button type="button" className="underlined" onClick={openBandPicker}>
        Change
      </button>
    </p>
  );
}
