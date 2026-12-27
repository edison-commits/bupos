-- The live database was partly created by hand, so it kept a few old rules that
-- earlier migrations in this folder skipped over. A fresh database never had
-- them, and nothing here changes one.
BEGIN;

-- The live returns table only took five fixed reasons, and did not know the
-- "original_tender" refund. The register sends the reason the cashier typed, so
-- a return saved offline was refused when it synced, and so was a back office
-- return to the original payment. The app checks both values before saving.
ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_reason_check;
ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_refund_method_check;

-- Selling a gift card relies on card numbers being unique within a company.
-- The live index was unique across every company, which that insert can't use.
CREATE UNIQUE INDEX IF NOT EXISTS gift_cards_org_code_uniq
  ON gift_cards (organization_id, lower(code));
DROP INDEX IF EXISTS idx_gift_cards_code_lower_unique;

COMMIT;
