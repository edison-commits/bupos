-- WEB-8 (t_ab10a320) — G1: append-only audit, completed.
--
-- ADR-0001 §3 G1 names two layers: (a) RLS reduced to SELECT/INSERT-only for
-- app roles, (b) a belt-and-braces abort trigger. Layer (b) already exists for
-- BOTH event tables — mig 061 created `audit_events_prevent_tamper()` +
-- no_update/no_delete/no_truncate on `audit_events`; mig 067 attached the same
-- function to `transaction_events`, `transaction_tenders`, `pay_in_outs` and
-- `layaway_payments`. This migration completes the pair:
--
--   1. Replaces the trigger function body with an FK-nullation-aware guard.
--      The 061/067 body aborts EVERY UPDATE — including the `ON DELETE SET NULL`
--      maintenance writes that mig 039 deliberately put on
--      audit_events/transaction_events.actor_employee_id (and location_id /
--      pay_in_outs.note et al). Net effect on master: a hard employee delete
--      aborts inside the RI cascade ("audit_events is append-only (no UPDATE…)")
--      — 039's "the trail survives the employee" promise is unreachable. The
--      replacement keeps every content mutation aborted but allows
--      (i) pure no-op updates (row unchanged) and (ii) updates whose changed
--      columns are all NULL-after — exactly the shape the RI SET NULL action
--      writes. Deletes/Truncates stay strict aborts (maintenance escape remains
--      the auditable `ALTER TABLE .. DISABLE TRIGGER USER`, per 061's doctrine).
--      ADR deviation, recorded: the abort is "content-immutable" rather than
--      "row-immutable" so the 039 FK design and the G1 lock can both hold; the
--      red-green checks pin both the abort and the RI survival.
--
--   2. Replaces the catch-all org policies (mig 009 `org_isolation` /
--      `parent_org_isolation`, which silently covered UPDATE/DELETE too) with
--      explicit FOR SELECT / FOR INSERT policies only. With no UPDATE/DELETE
--      policy, RLS default-dens those verbs for non-owner roles.
--
--   3. Narrows `app_user` (the role the app pool connects as; non-super, no
--      BYPASSRLS, so FORCE RLS binds it) to SELECT/INSERT on the event tables.
--      A client-context UPDATE/DELETE now refuses with `permission denied`
--      before RLS even runs; the trigger remains the second line for
--      owner/maintenance paths. No app code UPDATEs or DELETEs either table
--      (census 2026-11-27: zero sites in src/**) — nothing to re-point.
--
-- Service-role / maintenance mutatations of the audit history keep the
-- documented path: `ALTER TABLE audit_events DISABLE TRIGGER USER` (and the
-- matching trigger on the second table) inside the maintenance transaction —
-- an auditable DDL operation, per mig 061's own comment.

BEGIN;

-- ── 1. FK-nullation-aware guard (supersedes the 061 body; 067 triggers
--      inherit it by name) ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION audit_events_prevent_tamper() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  old_row jsonb;
  new_row jsonb;
  k text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    new_row := to_jsonb(NEW);
    old_row := to_jsonb(OLD);
    -- Pure no-op (e.g. a redundant save) mutates nothing: pass.
    IF new_row = old_row THEN
      RETURN NEW;
    END IF;
    -- Allow only updates whose every changed column is NULL afterwards —
    -- precisely the RI `ON DELETE SET NULL` action shape (mig 039).
    FOR k IN SELECT jsonb_object_keys(new_row) LOOP
      IF new_row -> k IS DISTINCT FROM old_row -> k
         AND jsonb_typeof(new_row -> k) <> 'null' THEN
        RAISE EXCEPTION '% is append-only (no content %; only FK ON DELETE SET NULL passes)',
          TG_TABLE_NAME, TG_OP
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END LOOP;
    RETURN NEW;
  END IF;
  -- DELETE / TRUNCATE: strict abort (unchanged 061 doctrine).
  RAISE EXCEPTION '% is append-only (no %, use a new row)',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- ── 2. Verb-narrowed RLS ─────────────────────────────────────────────────────
-- audit_events: org column lives on the row (001:327-337).
DROP POLICY IF EXISTS org_isolation ON audit_events;
CREATE POLICY audit_select ON audit_events FOR SELECT
  USING (organization_id = current_setting('app.current_org_id', true)::uuid);
CREATE POLICY audit_insert ON audit_events FOR INSERT
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);

-- transaction_events: child of transactions, scoped through the parent
-- (009:134 / 024:92 shape, now split per verb).
DROP POLICY IF EXISTS parent_org_isolation ON transaction_events;
CREATE POLICY tevents_select ON transaction_events FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM transactions t
    WHERE t.id = transaction_events.transaction_id
      AND t.organization_id = current_setting('app.current_org_id', true)::uuid
  ));
CREATE POLICY tevents_insert ON transaction_events FOR INSERT
  WITH CHECK (EXISTS (
    SELECT 1 FROM transactions t
    WHERE t.id = transaction_events.transaction_id
      AND t.organization_id = current_setting('app.current_org_id', true)::uuid
  ));

-- ── 2b. Role bootstrap: the deploy path (CI Deploy job / runbook manual
--        section) applies migrations WITHOUT docker-migrate.sh's provisioning,
--        so the tracked set must be self-contained. No-op where app_user
--        already exists (sandbox/test path creates it WITH LOGIN).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOINHERIT;
  END IF;
END
$$;

-- ── 3. App-role grant discipline: history is read/append only ────────────────
REVOKE UPDATE, DELETE ON audit_events FROM app_user;
REVOKE UPDATE, DELETE ON transaction_events FROM app_user;
GRANT SELECT, INSERT ON audit_events TO app_user;
GRANT SELECT, INSERT ON transaction_events TO app_user;

COMMIT;
