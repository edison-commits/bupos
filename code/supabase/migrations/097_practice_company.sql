-- 097 — practice mode for the register.
--
-- Staff practice in a SEPARATE company (an organizations row of its own), not
-- in the real one with a "practice" flag on each sale. Every register query is
-- already scoped by organization_id, so a practice sale cannot reach the real
-- company's stock, drawer, reports or customers: it lives in another tenant.
--
--   is_practice                  the register shows the practice banner and
--                                marks receipts; no email leaves the building.
--   practice_of_organization_id  the real company this one is a copy of.
--
-- Money ledgers are append-only (061/094), so a practice company is never
-- emptied. "Reset" retires it (is_active = false) and creates a fresh copy; the
-- partial unique index keeps at most one live practice company per real one.

BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS is_practice BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS practice_of_organization_id UUID
    REFERENCES organizations(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'organizations_practice_link_check'
  ) THEN
    ALTER TABLE organizations
      ADD CONSTRAINT organizations_practice_link_check CHECK (
        is_practice = (practice_of_organization_id IS NOT NULL)
        AND (practice_of_organization_id IS NULL OR practice_of_organization_id <> id)
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_organizations_active_practice
  ON organizations (practice_of_organization_id)
  WHERE is_practice AND is_active;

COMMIT;
