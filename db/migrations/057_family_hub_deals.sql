-- Family Hub Phase 2.10 — partner commerce (owner-directed 2 December 2026;
-- files/deals-search-api-spec-2026-12-02.md, feature list entries #8 and #9):
-- partner offers behind the Deals Search API, the agent deal-hunting loop, the
-- admin review queue and the grocery shelf; partner gift cards on celebrations.
--
-- hub_partner_offers is the one offers table for every source. Partner-entered
-- offers (admin form, from a signed partner agreement) are born 'live'.
-- Agent-submitted candidates (POST /api/deals/candidates) are born 'pending'
-- and are NEVER served by search or shown on a grocery list until an admin
-- approves them in /admin/deals/ — a wrong or expired code must never reach a
-- parent. 'rejected' rows are kept on purpose: the candidate endpoint refuses
-- a resubmission of the same source_url for the same item, so a dead deal an
-- agent found once is not re-found forever. The status CHECK is the last line
-- of that gate; the serving queries in lib/family-hub/deals.ts filter on
-- status = 'live' AND the starts/expires window.
--
-- item_keywords is the match surface: search normalises both sides
-- (case, singular/plural, containment) in lib/family-hub/deals.ts. Dates are
-- plain dates — an offer is in window from starts_on (NULL = already started)
-- through expires_on (NULL = no end) in the server's current date.
--
-- hub_partner_gift_cards: link-out only. The purchase_url is the partner's own
-- checkout, used as stored; SparkKindly holds no card inventory and takes no
-- payment. occasion_tags is a subset of birthday|graduation|thank_you|general
-- ('general' matches every occasion at read time).
--
-- hub_circles.home_zip / deals_radius_miles: the family's coarse location for
-- the grocery shelf — a parent-entered ZIP only, never precise coordinates.
-- NULL home_zip means "no deals on this circle's list" (the shelf is opt-in
-- per circle). hub_events.show_gift_ideas: the celebration host's switch for
-- showing partner gift cards on the GUEST page (default false — a guest never
-- sees commerce the host did not choose). The host's own guests page always
-- shows the cards.
--
-- Rollback: DROP TABLE hub_partner_gift_cards, hub_partner_offers;
--   ALTER TABLE hub_events DROP COLUMN show_gift_ideas;
--   ALTER TABLE hub_circles DROP COLUMN deals_radius_miles, DROP COLUMN home_zip;
--   ALTER TABLE agents DROP CONSTRAINT agents_role_check,
--     ADD CONSTRAINT agents_role_check CHECK (role IN ('content', 'moderation', 'reviewer', 'promoter'));
--   DELETE FROM schema_migrations WHERE name = '057_family_hub_deals.sql'.

-- The Deals Search API gets two agent roles of its own (the /admin/agents and
-- lib/agents discipline: a role reaches only its own routes). 'deals-reader'
-- may search deals, uncovered items and gift cards; 'deals-submitter' may only
-- submit candidates. Neither is ever tied to a world. Same drop-and-re-add
-- pattern as 026 (reviewer) and 028 (promoter).
ALTER TABLE agents DROP CONSTRAINT agents_role_check,
  ADD CONSTRAINT agents_role_check
    CHECK (role IN ('content', 'moderation', 'reviewer', 'promoter', 'deals-reader', 'deals-submitter'));

CREATE TABLE hub_partner_offers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_name    text NOT NULL CHECK (char_length(partner_name) BETWEEN 1 AND 120),
  store_label     text CHECK (store_label IS NULL OR char_length(store_label) <= 120),
  store_zip       text NOT NULL CHECK (store_zip ~ '^\d{5}$'),
  item_keywords   text[] NOT NULL CHECK (cardinality(item_keywords) BETWEEN 1 AND 12),
  rate            text NOT NULL CHECK (char_length(rate) BETWEEN 1 AND 200),
  price_note      text CHECK (price_note IS NULL OR char_length(price_note) <= 200),
  image_url       text CHECK (image_url IS NULL OR char_length(image_url) <= 1000),
  coupon_code     text CHECK (coupon_code IS NULL OR char_length(coupon_code) <= 80),
  coupon_image_url text CHECK (coupon_image_url IS NULL OR char_length(coupon_image_url) <= 1000),
  source_url      text CHECK (source_url IS NULL OR char_length(source_url) <= 1000),
  source          text NOT NULL CHECK (source IN ('partner', 'agent', 'network')),
  status          text NOT NULL CHECK (status IN ('pending', 'live', 'rejected')),
  starts_on       date,
  expires_on      date,
  created_by      text,
  reviewed_by     text,
  reviewed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_on IS NULL OR starts_on IS NULL OR expires_on >= starts_on)
);

CREATE INDEX hub_partner_offers_serving_idx ON hub_partner_offers (status, expires_on);

CREATE TABLE hub_partner_gift_cards (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_name    text NOT NULL CHECK (char_length(partner_name) BETWEEN 1 AND 120),
  card_name       text NOT NULL CHECK (char_length(card_name) BETWEEN 1 AND 120),
  denominations   text CHECK (denominations IS NULL OR char_length(denominations) <= 120),
  purchase_url    text NOT NULL CHECK (char_length(purchase_url) <= 1000),
  occasion_tags   text[] NOT NULL CHECK (cardinality(occasion_tags) BETWEEN 1 AND 4),
  store_zip       text CHECK (store_zip IS NULL OR store_zip ~ '^\d{5}$'),
  active          boolean NOT NULL DEFAULT true,
  expires_on      date,
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE hub_circles
  ADD COLUMN home_zip text CHECK (home_zip IS NULL OR home_zip ~ '^\d{5}$'),
  ADD COLUMN deals_radius_miles integer NOT NULL DEFAULT 10 CHECK (deals_radius_miles BETWEEN 1 AND 50);

ALTER TABLE hub_events
  ADD COLUMN show_gift_ideas boolean NOT NULL DEFAULT false;
