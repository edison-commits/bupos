-- WEB-8 (t_ab10a320) — G6: the transaction status transition matrix, enforced
-- in exactly one place (this trigger) instead of per-callsite discipline.
--
-- ADR-0001 §3 G6: `transactions.status` must have one coherent map before the
-- G2 once-rule can refuse "return on voided". Census (probe P2, 2026-11-27):
-- NO app code UPDATEs transactions.status — every row is INSERTed
-- 'completed' (checkout / offline-sync / returns leg) and never mutated again;
-- the live CHECK already admits ('completed','voided','pending','refunded',
-- 'partial_refund') and admin/report layers derive "refunded" by sign, not
-- status. The matrix below therefore pins the state machine the books imply,
-- so the G2 void (completed→voided) and any future settlement writer
-- (completed→refunded / partial_refund) share one guard, and every illegal
-- transition refuses with a named error.
--
-- Matrix (also recorded as a table in ADR-0001 §6 appendix, this branch):
--
--   from        → to                                  legal  actor of record
--   pending     → completed                           yes    commit path (checkout / offline-sync), register.open
--   pending     → voided                              yes    pre-commit correction (cart_voided analogue)
--   pending     → refunded | partial_refund           no     settle a completed sale only
--   completed   → voided                              yes    G2 void action, manager/owner approval (§5.1)
--   completed   → refunded                            yes    full-return settlement (reserved; action-level gate)
--   completed   → partial_refund                      yes    partial-return settlement (reserved; action-level gate)
--   voided      → (anything)                          no     terminal — corrected once, by void
--   refunded    → (anything)                          no     terminal — corrected once, by return
--   partial_refund → voided | refunded | partial…     no     the return desk already owns per-line caps (WEB-7); no second correction
--   X           → X (no-op)                           yes    updated_at-style saves mutate nothing
--
-- Actor gates live in the server actions (ADR §4 layering: guard → permission
-- → RLS → constraints); this trigger is the state machine only — a stolen
-- session still cannot walk the books backwards through any action.

BEGIN;

CREATE FUNCTION transaction_status_transition_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;  -- no-op
  END IF;
  IF OLD.status = 'pending'
     AND NEW.status IN ('completed', 'voided') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'completed'
     AND NEW.status IN ('voided', 'refunded', 'partial_refund') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'illegal transaction status transition % -> % (ADR-0001 G6 matrix)',
    OLD.status, NEW.status
    USING ERRCODE = 'raise_exception';
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_status_guard ON transactions;
CREATE TRIGGER trg_transactions_status_guard
  BEFORE UPDATE ON transactions
  FOR EACH ROW
  EXECUTE FUNCTION transaction_status_transition_guard();

COMMENT ON TRIGGER trg_transactions_status_guard ON transactions IS
  'WEB-8 G6: single enforcement point of the transaction status matrix; see ADR-0001 appendix (branch web-register/web8-hardening).';

COMMIT;
