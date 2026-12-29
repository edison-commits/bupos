-- Special orders taken, paid for and picked up at the register.
--
-- deposit_paid used to be a number typed in the back office. From here on only
-- register payments change it, so it always matches money that was counted in a
-- drawer or on the card terminal.
BEGIN;

ALTER TABLE special_orders
  -- The rate promised when the order was taken. NULL on older orders, which use
  -- the store's current rate.
  ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(7, 6) CHECK (tax_rate IS NULL OR (tax_rate >= 0 AND tax_rate < 1)),
  ADD COLUMN IF NOT EXISTS ordered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS customer_told_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fulfilled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sale_transaction_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
  -- Made once per order at the register, so a repeated tap takes one order.
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_special_orders_idempotency
  ON special_orders (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Each step's date is set by whoever moves the order there: the register, the
-- back office, or a delivery being received.
CREATE OR REPLACE FUNCTION stamp_special_order_step() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    CASE NEW.status
      WHEN 'ordered' THEN NEW.ordered_at := COALESCE(NEW.ordered_at, now());
      WHEN 'received' THEN NEW.received_at := COALESCE(NEW.received_at, now());
      WHEN 'ready' THEN
        NEW.received_at := COALESCE(NEW.received_at, now());
        NEW.customer_told_at := COALESCE(NEW.customer_told_at, now());
      WHEN 'fulfilled' THEN NEW.fulfilled_at := COALESCE(NEW.fulfilled_at, now());
      WHEN 'cancelled' THEN NEW.cancelled_at := COALESCE(NEW.cancelled_at, now());
      ELSE NULL;
    END CASE;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stamp_special_order_step ON special_orders;
CREATE TRIGGER trg_stamp_special_order_step
  BEFORE UPDATE OF status ON special_orders
  FOR EACH ROW EXECUTE FUNCTION stamp_special_order_step();

COMMIT;
