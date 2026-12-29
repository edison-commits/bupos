-- Discounts that switch themselves on and off, by weekday and time or between
-- two dates. The register takes them off matching items by itself.
--
-- A row's terms never change. Editing, pausing or deleting one sets retired_at
-- and, unless it was deleted, adds a new row. A sale rung up offline can reach
-- the server days later, and is then checked against the terms it was sold on.

BEGIN;

CREATE TABLE IF NOT EXISTS scheduled_discounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  mode TEXT NOT NULL CHECK (mode IN ('percent', 'fixed')),
  -- A percentage, or dollars off each unit.
  value NUMERIC(12, 2) NOT NULL CHECK (value > 0 AND (mode = 'fixed' OR value <= 100)),
  scope TEXT NOT NULL CHECK (scope IN ('all', 'category', 'products')),
  category_id UUID REFERENCES categories(id) ON DELETE CASCADE,
  product_ids UUID[] NOT NULL DEFAULT '{}',
  -- Weekdays (0 is Sunday) and times in the store's time zone. The end minute
  -- is included.
  weekdays SMALLINT[],
  start_time TIME,
  end_time TIME,
  -- Or a range of dates, both included.
  start_date DATE,
  end_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at TIMESTAMPTZ,
  CONSTRAINT scheduled_discounts_scope_matches CHECK (
    (scope = 'category') = (category_id IS NOT NULL)
    AND (scope = 'products') = (cardinality(product_ids) > 0)
  ),
  CONSTRAINT scheduled_discounts_one_schedule CHECK (
    (weekdays IS NOT NULL AND cardinality(weekdays) > 0 AND weekdays <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]
     AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time
     AND start_date IS NULL AND end_date IS NULL)
    OR
    (start_date IS NOT NULL AND end_date IS NOT NULL AND end_date >= start_date
     AND weekdays IS NULL AND start_time IS NULL AND end_time IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_scheduled_discounts_current
  ON scheduled_discounts (organization_id, created_at) WHERE retired_at IS NULL;

ALTER TABLE scheduled_discounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_discounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON scheduled_discounts;
CREATE POLICY org_isolation ON scheduled_discounts
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON scheduled_discounts TO app_user;
  END IF;
END$$;

COMMIT;
