-- WEB-8 (t_ab10a320) — G2 + G3: the money-desk ledger tables.
--
-- G2 — committed-sale void, once (R5/R6 parity, c6e50e1 / SchemaV14.cs:27-37):
--   `transaction_voids` mirrors the WPF `sale_voids` contract — ONE row per
--   sale, ever (UNIQUE transaction_id is the once-guard; the store, not the
--   UI, keeps it), manager-approved, same-shift-only (enforced in the void
--   action), the sale's money columns untouched, `status` flipped once via the
--   G6 guard. The row freezes the receipt inputs at void time (`receipt_body`)
--   so a reprint is byte-stable, flags `card_refund_pending` when a card
--   tender must be refunded at the terminal, and carries the idempotency key
--   (WEB-6 convention) so a replayed/double-tapped void commit resolves to the
--   ONE winning row instead of a second void.
--
-- G3 — drawer ledger (R7 parity, SchemaV6.cs):
--   `pay_in_outs.direction` widens to carry the third WPF movement, the drawer
--   `drop` (cash to the safe mid-shift; distinct from a pay-out to a person).
--   `shift_no_sales` is the amount-less drawer-open record (WPF
--   `no_sale_opens`): the drawer opened, no money moved, audited.
--
-- Both tables: FORCE RLS org-isolation, app_user read/append (rows are
-- immutable once written — 067 doctrine), the shared 061 tamper guard, and the
-- audit row written inside the mutating transaction by the owning action.

BEGIN;

-- ── G2: transaction_voids ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS transaction_voids (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  shift_id UUID REFERENCES shifts(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  card_refund_pending BOOLEAN NOT NULL DEFAULT false,
  receipt_body JSONB NOT NULL,
  voided_by UUID REFERENCES employees(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

-- The once-guard (R5): a sale voids once, ever — at the store layer.
CREATE UNIQUE INDEX IF NOT EXISTS uq_transaction_voids_once
  ON transaction_voids (transaction_id);
-- Idempotency (WEB-6 convention): a replayed commit resolves to the winner.
CREATE UNIQUE INDEX IF NOT EXISTS uq_transaction_voids_idempotency
  ON transaction_voids (organization_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_transaction_voids_organization_id
  ON transaction_voids (organization_id);
CREATE INDEX IF NOT EXISTS idx_transaction_voids_shift_id
  ON transaction_voids (shift_id);

ALTER TABLE transaction_voids ENABLE ROW LEVEL SECURITY;
ALTER TABLE transaction_voids FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON transaction_voids
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

GRANT SELECT, INSERT ON transaction_voids TO app_user;

DROP TRIGGER IF EXISTS trg_transaction_voids_no_update ON transaction_voids;
CREATE TRIGGER trg_transaction_voids_no_update
  BEFORE UPDATE ON transaction_voids
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();
DROP TRIGGER IF EXISTS trg_transaction_voids_no_delete ON transaction_voids;
CREATE TRIGGER trg_transaction_voids_no_delete
  BEFORE DELETE ON transaction_voids
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();

COMMENT ON TABLE transaction_voids IS
  'WEB-8 G2: committed-sale void ledger; UNIQUE(transaction_id) is the once-guard; receipt_body frozen at void time.';

-- ── G3: shift_no_sales (amount-less drawer-open ledger) ─────────────────────
CREATE TABLE IF NOT EXISTS shift_no_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  shift_id UUID NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  employee_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  reason TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shift_no_sales_shift_id ON shift_no_sales (shift_id);
CREATE INDEX IF NOT EXISTS idx_shift_no_sales_organization_id ON shift_no_sales (organization_id);

ALTER TABLE shift_no_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_no_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON shift_no_sales
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

GRANT SELECT, INSERT ON shift_no_sales TO app_user;

DROP TRIGGER IF EXISTS trg_shift_no_sales_no_update ON shift_no_sales;
CREATE TRIGGER trg_shift_no_sales_no_update
  BEFORE UPDATE ON shift_no_sales
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();
DROP TRIGGER IF EXISTS trg_shift_no_sales_no_delete ON shift_no_sales;
CREATE TRIGGER trg_shift_no_sales_no_delete
  BEFORE DELETE ON shift_no_sales
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();

COMMENT ON TABLE shift_no_sales IS
  'WEB-8 G3: no-sale drawer opens (WPF no_sale_opens parity); no money moved, audited shift_no_sale.';

-- ── G3: the drawer drop movement (WPF cash_movements third kind) ────────────
ALTER TABLE pay_in_outs DROP CONSTRAINT IF EXISTS pay_in_outs_direction_check;
ALTER TABLE pay_in_outs
  ADD CONSTRAINT pay_in_outs_direction_check
  CHECK (direction IN ('pay_in', 'pay_out', 'drop'));

COMMENT ON CONSTRAINT pay_in_outs_direction_check ON pay_in_outs IS
  'WEB-8 G3: direction widened with the drawer drop (cash to safe), R7/c6e50e1 parity. Drops ride the pay-out approval gate (cash_payout exception, manager bypass) and audit cash_drop.';

COMMIT;
