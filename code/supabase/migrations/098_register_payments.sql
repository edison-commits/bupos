-- Money taken at the register that is not a sale yet: layaway payments, gift
-- cards sold, special order deposits.
--
-- Until now cash for these reached the drawer count as a pay-in, but a card
-- payment for the same thing appeared in no shift total, so the register could
-- not be matched to the card terminal's batch.
--
-- `register_payments` holds one row per payment, cash or card, tied to the
-- drawer that took it. A cash row also gets a `pay_in_outs` row with the SAME
-- id, so expected cash keeps its one source and is never counted twice.
-- Rows are append-only: money handed back is a second row, direction 'out'.

BEGIN;

CREATE TABLE IF NOT EXISTS register_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  employee_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('layaway_payment', 'gift_card_sale', 'special_order_deposit')),
  direction TEXT NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
  tender_type TEXT NOT NULL CHECK (tender_type IN ('cash', 'card')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  -- The layaway, gift card or special order this money is for.
  reference_id UUID,
  -- The slip number printed by the card terminal.
  card_reference TEXT,
  note TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_register_payments_idempotency
  ON register_payments (organization_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_register_payments_shift
  ON register_payments (organization_id, shift_id);
CREATE INDEX IF NOT EXISTS idx_register_payments_reference
  ON register_payments (organization_id, kind, reference_id);
CREATE INDEX IF NOT EXISTS idx_register_payments_location_created
  ON register_payments (organization_id, location_id, created_at);

ALTER TABLE register_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE register_payments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON register_payments;
CREATE POLICY org_isolation ON register_payments
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT ON register_payments TO app_user;
  END IF;
END$$;

DROP TRIGGER IF EXISTS trg_register_payments_no_update ON register_payments;
CREATE TRIGGER trg_register_payments_no_update
  BEFORE UPDATE ON register_payments
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();
DROP TRIGGER IF EXISTS trg_register_payments_no_delete ON register_payments;
CREATE TRIGGER trg_register_payments_no_delete
  BEFORE DELETE ON register_payments
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();

COMMENT ON TABLE register_payments IS
  'Cash and card taken at the register that is not a sale yet (layaway payments, gift card sales, special order deposits). A cash row shares its id with its pay_in_outs row.';

-- ── Layaway pickup becomes a sale ───────────────────────────────────────────
-- A picked-up layaway is recorded as a completed transaction, so the sale and
-- its tax reach the reports on the day the customer takes the goods. The money
-- was taken earlier, so it is settled with its own tender type: a 'cash' row
-- here would be counted in today's drawer a second time. Special order deposits
-- use the same type.
ALTER TABLE transaction_tenders DROP CONSTRAINT IF EXISTS transaction_tenders_tender_type_check;
ALTER TABLE transaction_tenders
  ADD CONSTRAINT transaction_tenders_tender_type_check
  CHECK (tender_type IN ('cash', 'card', 'store_credit', 'loyalty', 'gift_card', 'split', 'deposit'));

-- A double tap or a retry after a dropped connection must not start a second
-- layaway or take a payment twice.
ALTER TABLE layaways ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_layaways_idempotency
  ON layaways (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE layaway_payments ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_layaway_payments_idempotency
  ON layaway_payments (layaway_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

COMMIT;
