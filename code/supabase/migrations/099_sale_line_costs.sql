-- Save what each item cost at the moment it was sold.
--
-- Margin reports read `product_variants.cost`, which is today's cost. Once a
-- cost changes, the margin on every earlier sale can no longer be worked out.
-- This table keeps one row per sale line with the cost at that moment.
--
-- A trigger on `transactions` writes the rows, so every path that records a
-- sale (checkout, offline replay, exchange) is covered in the same database
-- transaction without repeating the logic in each one.
--
--   * unit_cost is NULL when the item had no cost on file. NULL means unknown,
--     never free.
--   * A bundle line saves the summed cost of its parts, or NULL when any part
--     has no cost.
--   * A return line copies the cost saved with the original sale, so a refund
--     reverses the same cost. Without one it uses today's cost.
--   * An offline sale gets the cost on file when it reaches the server.
--
-- Costs live here and not in transactions.cart_snapshot because the register
-- reads that snapshot back for receipts and returns.
--
-- Sales made before this migration are left without rows on purpose: filling
-- them in with today's cost would look like history and be wrong.

BEGIN;

CREATE TABLE IF NOT EXISTS transaction_line_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  -- Position of the line in transactions.cart_snapshot->'items', from 1.
  line_number INTEGER NOT NULL,
  -- For a bundle line this is the bundle id, as it is in the cart snapshot.
  product_variant_id UUID NOT NULL,
  is_bundle BOOLEAN NOT NULL DEFAULT false,
  quantity INTEGER NOT NULL,
  unit_cost NUMERIC(12, 2),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (transaction_id, line_number)
);

CREATE INDEX IF NOT EXISTS idx_transaction_line_costs_org_variant
  ON transaction_line_costs (organization_id, product_variant_id);

ALTER TABLE transaction_line_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE transaction_line_costs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_isolation ON transaction_line_costs;
CREATE POLICY org_isolation ON transaction_line_costs
  USING (organization_id = current_setting('app.current_org_id', true)::uuid)
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

GRANT SELECT, INSERT ON transaction_line_costs TO app_user;

DROP TRIGGER IF EXISTS trg_transaction_line_costs_no_update ON transaction_line_costs;
CREATE TRIGGER trg_transaction_line_costs_no_update
  BEFORE UPDATE ON transaction_line_costs
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();
DROP TRIGGER IF EXISTS trg_transaction_line_costs_no_delete ON transaction_line_costs;
CREATE TRIGGER trg_transaction_line_costs_no_delete
  BEFORE DELETE ON transaction_line_costs
  FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_tamper();

CREATE OR REPLACE FUNCTION save_transaction_line_costs() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  uuid_re CONSTANT text := '^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$';
  original_id uuid;
BEGIN
  IF jsonb_typeof(NEW.cart_snapshot -> 'items') IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;

  -- The sale half of an exchange also names the original sale, but its items
  -- are new ones. Only the return half takes the old cost.
  IF NEW.cart_snapshot ->> 'isReturn' = 'true'
     AND NEW.cart_snapshot ->> 'originalTransactionId' ~ uuid_re THEN
    original_id := (NEW.cart_snapshot ->> 'originalTransactionId')::uuid;
  END IF;

  INSERT INTO transaction_line_costs
    (organization_id, transaction_id, line_number, product_variant_id, is_bundle, quantity, unit_cost)
  SELECT
    NEW.organization_id,
    NEW.id,
    line.line_number,
    line.item_id,
    line.is_bundle,
    line.quantity,
    CASE
      WHEN sold.quantity > 0 THEN sold.unit_cost
      WHEN line.is_bundle THEN bundle.unit_cost
      ELSE (SELECT pv.cost FROM product_variants pv
             WHERE pv.id = line.item_id AND pv.organization_id = NEW.organization_id)
    END
  FROM (
    SELECT
      e.ord::int AS line_number,
      COALESCE(e.item ->> 'bundleId', e.item ->> 'productVariantId')::uuid AS item_id,
      e.item ->> 'bundleId' IS NOT NULL AS is_bundle,
      (e.item ->> 'quantity')::int AS quantity
    FROM jsonb_array_elements(NEW.cart_snapshot -> 'items') WITH ORDINALITY AS e(item, ord)
    WHERE COALESCE(e.item ->> 'bundleId', e.item ->> 'productVariantId') ~ uuid_re
      AND e.item ->> 'quantity' ~ '^[0-9]{1,6}$'
  ) AS line
  -- The original sale can hold the item on more than one line: use the average.
  -- One line with an unknown cost makes the average unknown too.
  LEFT JOIN LATERAL (
    SELECT SUM(c.quantity) AS quantity,
           CASE WHEN bool_and(c.unit_cost IS NOT NULL)
                THEN ROUND(SUM(c.unit_cost * c.quantity) / NULLIF(SUM(c.quantity), 0), 2) END AS unit_cost
      FROM transaction_line_costs c
     WHERE c.transaction_id = original_id
       AND c.organization_id = NEW.organization_id
       AND c.product_variant_id = line.item_id
  ) AS sold ON true
  LEFT JOIN LATERAL (
    SELECT CASE WHEN bool_and(pv.cost IS NOT NULL)
                THEN SUM(pv.cost * bi.quantity) END AS unit_cost
      FROM bundle_items bi
      JOIN product_bundles pb ON pb.id = bi.bundle_id AND pb.organization_id = NEW.organization_id
      LEFT JOIN product_variants pv ON pv.id = bi.product_variant_id
     WHERE bi.bundle_id = line.item_id
  ) AS bundle ON line.is_bundle
  ON CONFLICT (transaction_id, line_number) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_save_transaction_line_costs ON transactions;
CREATE TRIGGER trg_save_transaction_line_costs
  AFTER INSERT ON transactions
  FOR EACH ROW EXECUTE FUNCTION save_transaction_line_costs();

COMMENT ON TABLE transaction_line_costs IS
  'Item cost at the moment of sale, one row per cart line. NULL unit_cost means the cost was unknown.';

COMMIT;
