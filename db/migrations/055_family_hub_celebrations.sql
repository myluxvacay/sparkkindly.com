-- Family Hub Phase 2.8 — celebrations with guest RSVPs and a shared photo album
-- (owner-approved 1 December 2026; files/family-hub-scope-2026-11-27.md in the goal
-- workspace, feature list entry #7).
--
-- A celebration is a hub_events row with celebration_type set. It is never a run and
-- never recurs (a birthday party is one occasion, planned once). hub_events.location
-- already exists and is the guest-facing place; guest_note is a SEPARATE column from
-- notes on purpose: notes are the family's private scratch space and must never reach
-- the guest page, so the page reads guest_note only.
--
-- Guests are not accounts and not circle members. hub_event_invites holds ONE bearer
-- invite per celebration: only the sha256 hash of the token is stored (the
-- hub_circle_invites / hub_calendar_feeds discipline), the plaintext is shown to the
-- host exactly once. `generation` starts at 1 and is bumped on every regeneration:
-- hub_event_guests rows remember the generation their personal link was issued under,
-- and a guest token resolves only while its generation is current — so regenerating
-- the invite link retires every previously emailed personal link too, while the
-- recorded answers themselves stay on the dashboard.
--
-- hub_event_guests: one row per guest. A row is created by the host (an emailed
-- invitation, status 'invited', with its own per-guest token, hash only) or by the
-- guest answering through the shared link. party_size is the total party (the guest
-- included); it is set for attending/maybe answers and NULL for declines and for
-- guests who have not answered.
--
-- hub_event_photos: the album. The database stores only the reference (repo policy):
-- the JPEG bytes live outside the release in the per-environment shared directory
-- named by HUB_MEDIA_DIR (the PUSH_MEDIA_DIR arrangement), named <id>.jpg. The
-- 50-per-event cap counts every stored photo, hidden ones included — it is a storage
-- control, so hiding a photo moderates the album but only deleting frees space.
-- Rollback: DROP TABLE hub_event_photos, hub_event_guests, hub_event_invites;
--   ALTER TABLE hub_events DROP COLUMN auto_remind, DROP COLUMN guest_note,
--     DROP COLUMN celebration_type;
--   DELETE FROM schema_migrations WHERE name = '055_family_hub_celebrations.sql'.

ALTER TABLE hub_events
  ADD COLUMN celebration_type text
    CHECK (celebration_type IS NULL OR celebration_type IN ('birthday', 'graduation', 'party', 'other')),
  ADD COLUMN guest_note text CHECK (guest_note IS NULL OR char_length(guest_note) <= 500),
  ADD COLUMN auto_remind boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT hub_events_celebration_shape
    CHECK (celebration_type IS NULL OR (NOT is_run AND recurrence IS NULL));

CREATE TABLE hub_event_invites (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL UNIQUE REFERENCES hub_events (id) ON DELETE CASCADE,
  token_hash       text NOT NULL UNIQUE,
  generation       integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  created_by       uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  regenerated_at   timestamptz,
  auto_reminded_at timestamptz
);

CREATE TABLE hub_event_guests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         uuid NOT NULL REFERENCES hub_events (id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  email            text CHECK (email IS NULL OR char_length(email) <= 254),
  guest_token_hash text UNIQUE,
  generation       integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  status           text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'attending', 'declined', 'maybe')),
  party_size       integer CHECK (party_size IS NULL OR (party_size BETWEEN 1 AND 20)),
  note             text CHECK (note IS NULL OR char_length(note) <= 500),
  invited_at       timestamptz,
  responded_at     timestamptz,
  reminded_at      timestamptz,
  -- Last time the host was emailed about this guest's answer; the notification
  -- cooldown claim (lib/family-hub/celebrations.ts notifyHostOfRsvp).
  host_notified_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'invited') = (responded_at IS NULL)),
  CHECK (status NOT IN ('attending', 'maybe') OR party_size IS NOT NULL)
);

CREATE INDEX hub_event_guests_event_idx ON hub_event_guests (event_id, status);
CREATE UNIQUE INDEX hub_event_guests_email_key ON hub_event_guests (event_id, email) WHERE email IS NOT NULL;

CREATE TABLE hub_event_photos (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id            uuid NOT NULL REFERENCES hub_events (id) ON DELETE CASCADE,
  uploaded_by_user_id uuid REFERENCES accounts (id) ON DELETE SET NULL,
  uploaded_by_guest_id uuid REFERENCES hub_event_guests (id) ON DELETE SET NULL,
  uploader_label      text NOT NULL CHECK (char_length(uploader_label) BETWEEN 1 AND 60),
  width               integer NOT NULL CHECK (width BETWEEN 1 AND 2048),
  height              integer NOT NULL CHECK (height BETWEEN 1 AND 2048),
  hidden              boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((uploaded_by_user_id IS NULL) <> (uploaded_by_guest_id IS NULL) OR (uploaded_by_user_id IS NULL AND uploaded_by_guest_id IS NULL))
);

CREATE INDEX hub_event_photos_event_idx ON hub_event_photos (event_id, created_at);
