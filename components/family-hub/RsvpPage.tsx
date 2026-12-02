// The public celebration page, shared by the shared-link route (/family/rsvp/<token>/)
// and the personal-link route (/family/rsvp/g/<guestToken>/). It renders ONLY what a
// guest may see: the event title, when, where, the host's guest note, the RSVP form
// and the album. No circle name, no member names, no other events — the data layer
// (lib/family-hub/celebrations.ts viewOf) is the boundary and this component never
// receives anything else.
import RsvpPersonalLink from '@/components/family-hub/RsvpPersonalLink';
import { formatWhen, GUEST_LIMITS, type Guest, type GuestEventView, type Photo } from '@/lib/family-hub/celebrations';
import type { GiftCard } from '@/lib/family-hub/deals';

const MESSAGES: Record<string, string> = {
  saved: 'Thank you — your reply is saved. You can change it any time with this link.',
  'name-taken': 'Someone with that name has already replied — if that was you, use your personal link, or add your last name so the host can tell.',
  invalid: 'Please add your name and pick one answer.',
  full: 'This celebration has reached its guest limit — please let the host know directly.',
  'photo-added': 'Photo added to the album — thank you for sharing it!',
  'photo-full': 'The album is full — the host can make room by deleting a photo.',
  'photo-no': 'That photo could not be added — photos must be JPG, PNG or WebP images up to 12 MB, with your name.',
};

export default function RsvpPage({
  view,
  me,
  photos,
  base,
  r,
  giftCards,
}: {
  view: GuestEventView;
  me: Guest | null;
  photos: Photo[];
  base: string;
  r?: string;
  // Partner gift cards (Phase 2.10). The routes pass these ONLY when the host
  // has switched gift ideas on for this event (view.showGiftIdeas); the block
  // below double-checks the flag, so a guest never sees commerce the host did
  // not choose.
  giftCards?: GiftCard[];
}) {
  const emoji = view.celebrationType === 'birthday' ? '🎂' : view.celebrationType === 'graduation' ? '🎓' : '🎉';
  return (
    <main>
      <p>SparkKindly · Family Hub</p>
      <h1>
        You&rsquo;re invited! {emoji} {view.title}
      </h1>
      <p>{formatWhen(view.startsAt, view.endsAt, view.timeZone)}</p>
      {view.location ? <p>📍 {view.location}</p> : null}
      {view.guestNote ? <p>💌 {view.guestNote}</p> : null}
      {r && MESSAGES[r] ? (
        <p id="result" role="status">
          {MESSAGES[r]}
        </p>
      ) : null}
      <RsvpPersonalLink />

      <h2>{me && me.status !== 'invited' ? 'Change your reply' : 'Can you make it?'}</h2>
      {view.hasPassed ? (
        <p>This celebration has already happened — replies are closed, but the album below is still here to enjoy.</p>
      ) : (
        <form method="post" action={`${base}respond/`}>
          <p>
            <label>
              Your name
              <br />
              <input name="name" required maxLength={80} defaultValue={me?.name ?? ''} placeholder="e.g. Aunt Rosa" />
            </label>
          </p>
          <p>
            <label>
              <input type="radio" name="status" value="attending" required defaultChecked={me?.status === 'attending'} /> I&rsquo;ll be
              there
            </label>
            <br />
            <label>
              <input type="radio" name="status" value="maybe" defaultChecked={me?.status === 'maybe'} /> Maybe
            </label>
            <br />
            <label>
              <input type="radio" name="status" value="declined" defaultChecked={me?.status === 'declined'} /> Sorry, can&rsquo;t make
              it
            </label>
          </p>
          <p>
            <label>
              How many of you, in total? (adults and children together)
              <br />
              <input name="party_size" type="number" min={1} max={20} defaultValue={me?.partySize ?? 1} />
            </label>
          </p>
          <p>
            <label>
              A note for the host (optional)
              <br />
              <input name="note" maxLength={300} defaultValue={me?.note ?? ''} placeholder="Bringing a salad!" />
            </label>
          </p>
          {!me ? (
            <p>
              <label>
                Your email (optional — only so the host can remind you)
                <br />
                <input name="email" type="email" maxLength={200} />
              </label>
            </p>
          ) : null}
          <button type="submit">Send my reply</button>
        </form>
      )}

      {view.showGiftIdeas && giftCards && giftCards.length > 0 ? (
        <>
          <h2>Gift ideas</h2>
          <p>
            Stuck for a gift? These gift cards from the host&rsquo;s local partners might help — buying happens on
            the partner&rsquo;s own site.
          </p>
          <ul>
            {giftCards.map((c) => (
              <li key={c.cardId}>
                <a href={c.purchaseUrl} target="_blank" rel="noreferrer">
                  {c.partner} — {c.cardName}
                </a>
                {c.denominations ? ` · ${c.denominations}` : ''}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <h2>Photo album ({photos.length} of {GUEST_LIMITS.photosPerEvent})</h2>
      <p>Everyone with this invite can see these. Please only share photos from this celebration.</p>
      {photos.length ? (
        <p>
          {photos.map((p) => (
            <span key={p.id} style={{ display: 'inline-block', margin: 4 }}>
              <img src={`${base}photos/${p.id}/`} alt={`Shared by ${p.uploaderLabel}`} width={180} />
              <br />
              <small>{p.uploaderLabel}</small>
            </span>
          ))}
        </p>
      ) : (
        <p>No photos yet — be the first to share one.</p>
      )}
      <form method="post" action={`${base}photos/`} encType="multipart/form-data">
        {!me ? (
          <p>
            <label>
              Your name
              <br />
              <input name="name" required maxLength={60} placeholder="e.g. Aunt Rosa" />
            </label>
          </p>
        ) : null}
        <p>
          <label>
            Add a photo <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required />
          </label>{' '}
          <button type="submit">Upload</button>
        </p>
      </form>
      <p>
        <small>
          Your reply and photos are shared only with the host&rsquo;s family circle on SparkKindly. They are never
          used for marketing.
        </small>
      </p>
    </main>
  );
}
