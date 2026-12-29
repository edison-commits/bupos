-- Every database should enforce the same rules, whether it was built from this
-- folder or partly by hand. Each step below checks first, so it does nothing
-- where the rule is already in place. No rows are changed.
BEGIN;

-- Adds a constraint unless the table already has that exact one. A constraint
-- with the same name but a different rule is replaced.
CREATE OR REPLACE FUNCTION pg_temp.ensure_constraint(p_table text, p_name text, p_rule text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = ('public.' || p_table)::regclass AND conname = p_name
       AND pg_get_constraintdef(oid) = p_rule
  ) THEN
    RETURN;
  END IF;
  EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I', p_table, p_name);
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', p_table, p_name, p_rule);
END;
$$;

-- History outlives the employee who made it (same as 039).
ALTER TABLE audit_events ALTER COLUMN actor_employee_id DROP NOT NULL;
ALTER TABLE transaction_events ALTER COLUMN actor_employee_id DROP NOT NULL;
SELECT pg_temp.ensure_constraint('audit_events', 'audit_events_actor_employee_id_fkey',
  'FOREIGN KEY (actor_employee_id) REFERENCES employees(id) ON DELETE SET NULL');
SELECT pg_temp.ensure_constraint('transaction_events', 'transaction_events_actor_employee_id_fkey',
  'FOREIGN KEY (actor_employee_id) REFERENCES employees(id) ON DELETE SET NULL');

-- Balances (same as 035).
SELECT pg_temp.ensure_constraint('customers', 'customers_store_credit_nonneg', 'CHECK ((store_credit_balance >= (0)::numeric))');
SELECT pg_temp.ensure_constraint('customers', 'customers_loyalty_points_nonneg', 'CHECK ((loyalty_points >= 0))');
SELECT pg_temp.ensure_constraint('gift_cards', 'gift_cards_balance_nonneg', 'CHECK ((balance >= (0)::numeric))');

-- One customer per email address in a company.
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_org_email
  ON customers (organization_id, lower(email)) WHERE email IS NOT NULL AND email <> '';

-- Rows that point at another table must point at something that exists.
SELECT pg_temp.ensure_constraint('register_session_exceptions', 'register_session_exceptions_register_session_id_fkey',
  'FOREIGN KEY (register_session_id) REFERENCES register_sessions(id) ON DELETE CASCADE');
SELECT pg_temp.ensure_constraint('register_session_exceptions', 'register_session_exceptions_approved_by_fkey',
  'FOREIGN KEY (approved_by) REFERENCES employees(id) ON DELETE SET NULL');
SELECT pg_temp.ensure_constraint('scheduled_shifts', 'scheduled_shifts_organization_id_fkey', 'FOREIGN KEY (organization_id) REFERENCES organizations(id)');
SELECT pg_temp.ensure_constraint('scheduled_shifts', 'scheduled_shifts_location_id_fkey', 'FOREIGN KEY (location_id) REFERENCES locations(id)');
SELECT pg_temp.ensure_constraint('scheduled_shifts', 'scheduled_shifts_employee_id_fkey', 'FOREIGN KEY (employee_id) REFERENCES employees(id)');
SELECT pg_temp.ensure_constraint('scheduled_shifts', 'scheduled_shifts_created_by_fkey', 'FOREIGN KEY (created_by) REFERENCES employees(id)');
SELECT pg_temp.ensure_constraint('time_off_requests', 'time_off_requests_organization_id_fkey', 'FOREIGN KEY (organization_id) REFERENCES organizations(id)');
SELECT pg_temp.ensure_constraint('time_off_requests', 'time_off_requests_employee_id_fkey', 'FOREIGN KEY (employee_id) REFERENCES employees(id)');
SELECT pg_temp.ensure_constraint('time_off_requests', 'time_off_requests_reviewed_by_fkey', 'FOREIGN KEY (reviewed_by) REFERENCES employees(id)');

-- Deleting a supplier leaves its products in place without a supplier.
SELECT pg_temp.ensure_constraint('products', 'products_supplier_id_fkey',
  'FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL');
SELECT pg_temp.ensure_constraint('pay_in_outs', 'pay_in_outs_organization_id_fkey',
  'FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE');
SELECT pg_temp.ensure_constraint('sessions', 'sessions_organization_id_fkey',
  'FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE');

-- The company is always given, never guessed, and tax is only what someone set.
ALTER TABLE pay_in_outs ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE register_sessions ALTER COLUMN organization_id DROP DEFAULT;
ALTER TABLE locations ALTER COLUMN tax_rate SET DEFAULT 0;

-- Rules the app already counts on that no migration had written down.
CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_orders_org_po_number
  ON purchase_orders (organization_id, po_number);
SELECT pg_temp.ensure_constraint('scheduled_shifts', 'scheduled_shifts_location_id_employee_id_shift_date_start_t_key',
  'UNIQUE (location_id, employee_id, shift_date, start_time)');
SELECT pg_temp.ensure_constraint('returns', 'returns_status_check',
  'CHECK ((status = ANY (ARRAY[''pending''::text, ''approved''::text, ''completed''::text, ''rejected''::text])))');

-- The app only connects through its own server role (same as 067).
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;

COMMIT;
