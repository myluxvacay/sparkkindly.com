-- Family Hub Phase 2.7 — phone-calendar sync (owner-approved, 1 December 2026;
-- files/family-hub-scope-2026-11-27.md in the goal workspace): a subscribable iCal feed
-- per (circle, adult member). The feed URL is the credential: calendar apps fetch it
-- without a session, so the row stores ONLY the sha256 hash of the token (the same
-- discipline as hub_circle_invites, lib/tokens.ts) and the plaintext exists solely in
-- the URL shown once to the member who created it. One row per (circle, user):
-- regenerating replaces the hash in place and the old URL dies immediately.
-- Membership is enforced again at feed-read time (lib/family-hub/calendar.ts joins
-- hub_circle_members), so a removed member's feed stops working even though the row
-- remains until the account or circle goes (CASCADE both ways).
-- Rollback: DROP TABLE hub_calendar_feeds;
--   DELETE FROM schema_migrations WHERE name = '054_family_hub_calendar_feeds.sql'.

CREATE TABLE hub_calendar_feeds (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  circle_id         uuid NOT NULL REFERENCES hub_circles (id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  token_hash        text NOT NULL UNIQUE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  regenerated_at    timestamptz,
  last_accessed_at  timestamptz,
  UNIQUE (circle_id, user_id)
);
