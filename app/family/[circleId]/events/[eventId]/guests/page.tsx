// The celebration host page: the guest list (who is in, out, maybe and still to
// answer), the headcount, the invite link, email invitations, the one-tap reminder
// and the shared album with host moderation. Adult circle members only — the guest
// list is the host's private data and never appears in kid view.
import CelebrationInviteLink from '@/components/family-hub/CelebrationInviteLink';
import { getDb } from '@/lib/db';
import { getCircle } from '@/lib/family-hub/repo';
import { getCelebration, getInviteState, listGuests, listPhotosForMember, formatWhen, GUEST_LIMITS, type Guest } from '@/lib/family-hub/celebrations';
import { getDealSettings, giftCards, occasionForCelebration } from '@/lib/family-hub/deals';
import { requireHubAdult, circleOr404 } from '@/lib/family-hub/next';

export const metadata = { robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

const MESSAGES: Record<string, string> = {
  'invite-created': 'Invite link created — copy it below and share it with your guests.',
  'invite-regenerated': 'New invite link created. The old link, and every personal link emailed before now, no longer work.',
  'invite-revoked': 'Invite link revoked — nobody can reply or add photos until you create a new one.',
  'invite-exists': 'This celebration already has an invite link — use Regenerate to make a new one.',
  'guests-sent': 'Invitations sent.',
  'guests-none': 'No new invitations to send — check the addresses (each guest is emailed once per link).',
  'guests-failed': 'Those invitations could not be sent — please try again in a little while.',
  'guests-no-invite': 'Create the invite link first, then email invitations.',
  'guests-capped': 'You have reached today’s invitation limit (200 emails a day) — the rest can go out tomorrow.',
  'remind-sent': 'Reminders sent to everyone who was emailed an invitation and has not replied yet.',
  'remind-none': 'Nobody to remind right now — either everyone has replied, or the guests still to answer came through the shared link and have no email on file.',
  'photo-added': 'Photo added to the album.',
  'photo-full': `The album is full (${GUEST_LIMITS.photosPerEvent} photos) — delete one to make room.`,
  'photo-no': 'That photo could not be added — photos must be JPG, PNG or WebP images up to 12 MB.',
  'photo-saved': 'Photo updated.',
  'photo-deleted': 'Photo deleted.',
  'gift-on': 'Gift ideas are ON for your guest page — guests will see the gift cards below.',
  'gift-off': 'Gift ideas are OFF for your guest page.',
  no: 'That did not work — please try again.',
};

const GuestRows = ({ guests }: { guests: Guest[] }) => (
  <ul>
    {guests.map((g) => (
      <li key={g.id}>
        {g.name}
        {g.status === 'attending' && g.partySize ? ` — party of ${g.partySize}` : ''}
        {g.note ? ` — “${g.note}”` : ''}
      </li>
    ))}
  </ul>
);

export default async function GuestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ circleId: string; eventId: string }>;
  searchParams: Promise<{ r?: string }>;
}) {
  const { circleId, eventId } = await params;
  const { r } = await searchParams;
  const ctx = await requireHubAdult();
  const database = getDb();
  const circle = circleOr404(await getCircle(database, circleId, ctx.account.id));
  const event = circleOr404(await getCelebration(database, circleId, ctx.account.id, eventId));
  const invite = await getInviteState(database, circleId, ctx.account.id, eventId);
  const dash = circleOr404(await listGuests(database, circleId, ctx.account.id, eventId));
  const photos = (await listPhotosForMember(database, circleId, ctx.account.id, eventId)) ?? [];
  // Partner gift cards for this celebration's occasion — the host always sees
  // them here; guests see them only while the gift-ideas switch is on.
  const dealSettings = await getDealSettings(database, circleId, ctx.account.id);
  const cards = (await giftCards(database, { occasion: occasionForCelebration(event.celebrationType), zip: dealSettings?.homeZip ?? undefined })) ?? [];
  const { attending, declined, maybe, noReply: waiting, headcount } = dash;
  const emailedWaiting = waiting.filter((g) => g.email).length;
  const act = `/family/${circle.id}/events/${event.id}/guests/act/`;
  const base = `/family/${circle.id}/events/${event.id}/guests/`;
  return (
    <main>
      <p>
        <a href={`/family/${circle.id}/events/${event.id}/edit/`}>← Back to the event</a>
      </p>
      <h1>
        Guests &amp; photos — {event.title} {event.celebrationType === 'birthday' ? '🎂' : event.celebrationType === 'graduation' ? '🎓' : '🎉'}
      </h1>
      <p>
        {formatWhen(event.startsAt, event.endsAt, circle.timeZone)}
        {event.location ? ` · ${event.location}` : ''}
      </p>
      {r && MESSAGES[r] ? (
        <p id="result" role="status">
          {MESSAGES[r]}
        </p>
      ) : null}
      <CelebrationInviteLink />

      <h2>Who&rsquo;s coming</h2>
      <p>
        <strong>{headcount}</strong> coming so far · {attending.length} yes · {maybe.length} maybe · {declined.length}{' '}
        can&rsquo;t make it · {waiting.length} still to answer
      </p>
      <h3>Coming ({attending.length})</h3>
      {attending.length ? <GuestRows guests={attending} /> : <p>Nobody yet.</p>}
      <h3>Maybe ({maybe.length})</h3>
      {maybe.length ? <GuestRows guests={maybe} /> : <p>Nobody yet.</p>}
      <h3>Can&rsquo;t make it ({declined.length})</h3>
      {declined.length ? <GuestRows guests={declined} /> : <p>Nobody yet.</p>}
      <h3>Still to answer ({waiting.length})</h3>
      {waiting.length ? (
        <ul>
          {waiting.map((g) => (
            <li key={g.id}>
              {g.name}
              {g.email ? '' : ' — came via the shared link (no email, so reminders can’t reach them)'}
            </li>
          ))}
        </ul>
      ) : (
        <p>Everyone has answered.</p>
      )}

      <h2>Invite link</h2>
      {invite ? (
        <>
          <p>
            Your invite link is live. Anyone with it can reply and add photos — share it only with your guests. The
            link itself can&rsquo;t be shown again (we keep only a scrambled copy); if you lose it, regenerate.
          </p>
          <form method="post" action={act}>
            <input type="hidden" name="action" value="invite-regenerate" />
            <button type="submit">Regenerate link (retires the old one and every emailed personal link)</button>
          </form>
          <form method="post" action={act}>
            <input type="hidden" name="action" value="invite-revoke" />
            <button type="submit">Revoke link</button>
          </form>
        </>
      ) : (
        <form method="post" action={act}>
          <input type="hidden" name="action" value="invite-create" />
          <button type="submit">Create invite link</button>
        </form>
      )}

      <h2>Email invitations</h2>
      <p>
        One email per guest, with their own personal reply link. Guests you add here are the ones reminders can
        reach — people who only have the shared link can&rsquo;t be emailed.
      </p>
      <form method="post" action={act}>
        <input type="hidden" name="action" value="add-guests" />
        <p>
          <label>
            Guest email addresses (one per line, or separated by commas)
            <br />
            <textarea name="emails" rows={4} cols={48} maxLength={8000} placeholder={'aunt@example.com\nuncle@example.com'} />
          </label>
        </p>
        <button type="submit">Send invitations</button>
      </form>

      <h2>Reminders</h2>
      <p>
        {emailedWaiting > 0
          ? `${emailedWaiting} guest${emailedWaiting === 1 ? '' : 's'} who ${emailedWaiting === 1 ? 'was' : 'were'} emailed an invitation ${emailedWaiting === 1 ? 'has' : 'have'} not replied yet.`
          : 'Nobody emailable is waiting on a reply.'}{' '}
        Guests who only have the shared link have no email on file and can&rsquo;t be reminded by email.
        {event.autoRemind ? ' The automatic reminder 3 days before is ON for this event.' : ''}
      </p>
      <form method="post" action={act}>
        <input type="hidden" name="action" value="remind" />
        <button type="submit">Remind everyone who hasn&rsquo;t replied</button>
      </form>

      <h2>Gift ideas from our partners</h2>
      <p>
        Gift cards matched to this celebration. Buying happens on the partner&rsquo;s own site — SparkKindly never
        holds cards or takes payment.{' '}
        {event.showGiftIdeas
          ? 'Your guests can see these on the invite page.'
          : 'Only you can see these here — your guest page does not show them.'}
      </p>
      <form method="post" action={act}>
        <input type="hidden" name="action" value="gift-ideas" />
        <input type="hidden" name="show" value={event.showGiftIdeas ? 'false' : 'true'} />
        <button type="submit">{event.showGiftIdeas ? 'Hide gift ideas from guests' : 'Show gift ideas on the guest page'}</button>
      </form>
      {cards.length ? (
        <ul>
          {cards.map((c) => (
            <li key={c.cardId}>
              <a href={c.purchaseUrl} target="_blank" rel="noreferrer">
                {c.partner} — {c.cardName}
              </a>
              {c.denominations ? ` · ${c.denominations}` : ''}
              {c.expires ? ` · until ${c.expires}` : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p>No partner gift cards for this occasion yet.</p>
      )}

      <h2>Photo album ({photos.length} of {GUEST_LIMITS.photosPerEvent})</h2>
      <p>Photos are only ever visible to your circle&rsquo;s grown-ups and people with the invite link.</p>
      <form method="post" action={`${base}photos/`} encType="multipart/form-data">
        <p>
          <label>
            Add a photo <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required />
          </label>{' '}
          <button type="submit">Upload</button>
        </p>
      </form>
      {photos.length ? (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {photos.map((p) => (
            <li key={p.id} style={{ marginBottom: 16 }}>
              <img src={`${base}photos/${p.id}/`} alt={`Shared by ${p.uploaderLabel}`} width={240} />
              <br />
              Shared by {p.uploaderLabel}
              {p.hidden ? ' — hidden from guests' : ''}
              <form method="post" action={act} style={{ display: 'inline' }}>
                <input type="hidden" name="action" value={p.hidden ? 'photo-unhide' : 'photo-hide'} />
                <input type="hidden" name="photo_id" value={p.id} />{' '}
                <button type="submit">{p.hidden ? 'Unhide' : 'Hide'}</button>
              </form>{' '}
              <form method="post" action={act} style={{ display: 'inline' }}>
                <input type="hidden" name="action" value="photo-delete" />
                <input type="hidden" name="photo_id" value={p.id} />
                <button type="submit">Delete</button>
              </form>
            </li>
          ))}
        </ul>
      ) : (
        <p>No photos yet — yours or your guests&rsquo; pictures will appear here.</p>
      )}
    </main>
  );
}
