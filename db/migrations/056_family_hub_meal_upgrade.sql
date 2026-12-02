-- Family Hub Phase 2.9 — meal-planner upgrade (owner-approved 2 December 2026;
-- files/family-hub-scope-2026-11-27.md in the goal workspace): favourite meals gain
-- an ingredient list, and every circle receives a 50-meal starter pack.
--
-- ingredients is a jsonb array of short shopping item names ("Eggs", "Plain flour",
-- "Maple syrup") — the things a shopper would actually buy for the meal, never
-- quantities beyond an optional short note inside the string. It lives on the
-- favourite row (not a child table) because the list is small (<= 24 entries),
-- always read and written whole, and never queried by ingredient. The CHECK keeps
-- the column an array even against a hand-written SQL slip; entry shape is
-- validated in lib/family-hub/rules.ts (parseIngredients).
--
-- meals_seeded_at is the starter-pack marker on the circle: NULL means "not yet
-- seeded". Seeding is lazy (first parent visit to the meals page) and happens
-- inside a transaction that locks the circle row, so concurrent first visits seed
-- exactly once; once stamped, the pack never re-seeds — a starter meal a family
-- deleted stays deleted. Seeded rows are ordinary hub_favourite_meals rows
-- (created_by NULL: system-provided), editable and deletable like any favourite.
--
-- Rollback: ALTER TABLE hub_favourite_meals DROP COLUMN ingredients;
--   ALTER TABLE hub_circles DROP COLUMN meals_seeded_at;
--   DELETE FROM schema_migrations WHERE name = '056_family_hub_meal_upgrade.sql'.
--   Note the rollback is structural only: starter rows a circle has already been
--   seeded with remain behind as ordinary favourites (they are the family's data
--   by then, indistinguishable from hand-created ones).

ALTER TABLE hub_favourite_meals
  ADD COLUMN ingredients jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT hub_favourite_meals_ingredients_array CHECK (jsonb_typeof(ingredients) = 'array');

ALTER TABLE hub_circles
  ADD COLUMN meals_seeded_at timestamptz;
