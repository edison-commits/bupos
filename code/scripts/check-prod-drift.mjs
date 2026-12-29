#!/usr/bin/env node
/**
 * Guardrail: detect PRODUCTION schema drift — columns the migrations DEFINE
 * but the live prod DB is MISSING.
 *
 * Motivation: SIM-AUDIT8 found that prod's `returns` table was missing
 * transaction_id + updated_at, `organizations` was missing approval_thresholds
 * + loyalty_config, etc. — columns every migration file defines, but which
 * silently never applied to prod because early `CREATE TABLE IF NOT EXISTS` /
 * `ADD COLUMN IF NOT EXISTS` statements no-op'd against pre-existing objects.
 * Returns were 100% broken in prod for the app's entire life and NO guardrail
 * caught it: `check:schema` validates CODE-vs-MIGRATIONS, and both were
 * correct — only the LIVE DB diverged. This closes that gap.
 *
 * It also compares the RULES on each table: checks, unique indexes, links to
 * other tables, and required columns. A rule the live DB is missing lets bad
 * rows in. A rule only the live DB has refuses saves that every test accepts,
 * which is how gift card sales and some returns came to fail on the live site
 * while CI was green.
 *
 * Two modes (the self-test ALWAYS runs first so the diff logic is CI-tested
 * even where no prod DB is reachable):
 *
 *   - Self-test only (guardrails CI, local): no PROD_DATABASE_URL set ->
 *     run selfTest(), print "skipped (no PROD_DATABASE_URL)", exit 0.
 *   - Real check (deploy CI, post-migration): REFERENCE_DATABASE_URL (a
 *     freshly-migrated DB = the source of truth) + PROD_DATABASE_URL ->
 *     diff prod's columns against the reference. Exit 1 on drift.
 *
 * Must run AFTER migrations apply to prod (deploy.yml), else a PR that adds a
 * new column legitimately shows the reference ahead of prod (not drift).
 *
 * Connection failure to prod is treated as a SKIP (exit 0 + warning), not a
 * failure — so a transient prod-connectivity blip can't red a build. Only an
 * actual confirmed missing column fails.
 */
import pg from "pg";

/**
 * Pure diff: given the reference column set (migrations), prod's column set,
 * and the set of tables that actually exist in prod, return the columns that
 * are MISSING from prod for tables prod has. (Tables prod lacks entirely are
 * reported separately as warnings — a missing table is usually an intentional
 * not-yet-deployed feature, whereas a missing column on an existing table is
 * the dangerous silent-drift case.)
 *
 * @param {Set<string>} refCols  "table.column" present in the reference
 * @param {Set<string>} prodCols "table.column" present in prod
 * @param {Set<string>} prodTables table names that exist in prod
 * @returns {{ missingColumns: string[], missingTables: string[] }}
 */
export function findDrift(refCols, prodCols, prodTables) {
  const missingColumns = [];
  const missingTablesSet = new Set();
  for (const col of refCols) {
    if (prodCols.has(col)) continue;
    const table = col.slice(0, col.indexOf("."));
    if (prodTables.has(table)) missingColumns.push(col);
    else missingTablesSet.add(table);
  }
  return {
    missingColumns: missingColumns.sort(),
    missingTables: [...missingTablesSet].sort(),
  };
}

/**
 * Differences in wording that mean the same thing. Keep this list short, and
 * say why each entry is safe.
 */
const SAME_MEANING = new Set([
  // NULL already passes a CHECK, so spelling out "IS NULL OR" changes nothing.
  "expenses check recurrence_period is null or recurrence_period = any array[biweekly, monthly, quarterly, weekly, yearly]",
  "expenses check recurrence_period = any array[biweekly, monthly, quarterly, weekly, yearly]",
]);

/** One rule in a form that is equal whenever the rule is, whatever it is called. */
export function normalizeRule({ table, kind, definition }) {
  const text = definition
    .replace(/^CREATE UNIQUE INDEX .* USING /, "")
    .replace(/^(CHECK|UNIQUE) /, "")
    .replace(/ NOT VALID$/, "")
    .replace(/::(?:text|numeric|character varying)(?:\[\])?/g, "")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .replace(/ARRAY\[([^\]]*)\]/g, (_, list) => `ARRAY[${list.split(", ").sort().join(", ")}]`);
  // Extra brackets around a check say nothing; in a link or index they do.
  return `${table} ${kind} ${kind === "check" ? text.replace(/[()]/g, "").toLowerCase() : text}`.trim();
}

/**
 * Rules worth comparing. A required column that only this DB has is left out
 * when it has a default: the app never mentions it, so it fills itself in.
 */
export function rulesToCompare(rows, refCols) {
  return new Set(
    rows
      .filter((r) => !(r.kind === "required" && r.fills_itself && !refCols.has(`${r.table}.${r.definition}`)))
      .map(normalizeRule),
  );
}

/**
 * @param {Set<string>} refRules  normalized rules in the reference
 * @param {Set<string>} prodRules normalized rules in prod
 * @returns {{ missingRules: string[], extraRules: string[] }}
 *   An extra link to another table is left out: it can't refuse a row the app
 *   writes correctly.
 */
export function findRuleDrift(refRules, prodRules) {
  const only = (a, b) => [...a].filter((rule) => !b.has(rule) && !SAME_MEANING.has(rule)).sort();
  return {
    missingRules: only(refRules, prodRules),
    extraRules: only(prodRules, refRules).filter((rule) => rule.split(" ")[1] !== "link"),
  };
}

function selfTest() {
  selfTestRules();
  const ref = new Set(["returns.id", "returns.transaction_id", "returns.updated_at", "organizations.id", "future_feature.id"]);
  const prod = new Set(["returns.id", "organizations.id"]);
  const prodTables = new Set(["returns", "organizations"]);
  const { missingColumns, missingTables } = findDrift(ref, prod, prodTables);
  const expectCols = ["returns.transaction_id", "returns.updated_at"];
  const okCols = JSON.stringify(missingColumns) === JSON.stringify(expectCols);
  // future_feature table doesn't exist in prod -> reported as a missing table, not a column
  const okTables = JSON.stringify(missingTables) === JSON.stringify(["future_feature"]);
  // a clean comparison yields nothing
  const clean = findDrift(new Set(["a.b"]), new Set(["a.b"]), new Set(["a"]));
  const okClean = clean.missingColumns.length === 0 && clean.missingTables.length === 0;
  if (!okCols || !okTables || !okClean) {
    console.error("✗ check-prod-drift self-test FAILED", { missingColumns, missingTables, clean });
    process.exit(1);
  }
  console.log("✓ check-prod-drift self-test passed (detects missing columns + missing tables, clean is clean)");
}

function selfTestRules() {
  const rules = (...list) => new Set(list.map(([table, kind, definition]) => normalizeRule({ table, kind, definition })));
  const balance = ["gift_cards", "check", "CHECK ((balance >= (0)::numeric))"];
  const reason = ["returns", "check", "CHECK ((reason = ANY (ARRAY['other'::text, 'defective'::text])))"];
  const index = (name, on) => ["gift_cards", "unique", `CREATE UNIQUE INDEX ${name} ON public.gift_cards USING btree ${on}`];
  const actual = [
    findRuleDrift(rules(balance, index("a", "(organization_id, lower(code))")), rules(reason, index("a", "(lower(code))"))),
    // The same rules under another name, in another order, or not yet validated.
    findRuleDrift(
      rules(index("a", "(code)"), reason, balance),
      rules(index("b", "(code)"), ["returns", "check", "CHECK ((reason = ANY (ARRAY['defective'::text, 'other'::text]))) NOT VALID"], balance),
    ),
    findRuleDrift(rules(), rules(["returns", "link", "FOREIGN KEY (location_id) REFERENCES locations(id)"])),
  ];
  const expected = [
    {
      missingRules: ["gift_cards check balance >= 0", "gift_cards unique btree (organization_id, lower(code))"],
      extraRules: ["gift_cards unique btree (lower(code))", "returns check reason = any array[defective, other]"],
    },
    { missingRules: [], extraRules: [] },
    { missingRules: [], extraRules: [] },
  ];
  const required = (definition, fills_itself) => ({ table: "t", kind: "required", definition, fills_itself });
  // Only live has "extra_default" (harmless) and "extra_bare" (refuses every
  // save). "shared" is optional in the reference, so an empty value is refused.
  actual.push([...rulesToCompare(
    [required("extra_default", true), required("extra_bare", false), required("shared", true)], new Set(["t.shared"]),
  )]);
  expected.push(["t required extra_bare", "t required shared"]);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    console.error("✗ check-prod-drift rule self-test FAILED", JSON.stringify(actual, null, 2));
    process.exit(1);
  }
  console.log("✓ check-prod-drift rule self-test passed (detects missing and extra rules, ignores names and order)");
}

const RULES_SQL = `
  SELECT conrelid::regclass::text AS "table", CASE contype WHEN 'c' THEN 'check' ELSE 'link' END AS kind,
         pg_get_constraintdef(oid) AS definition, false AS fills_itself
    FROM pg_constraint
   WHERE connamespace = 'public'::regnamespace AND contype IN ('c', 'f') AND conrelid <> 0
  UNION ALL
  SELECT tablename, 'unique', indexdef, false FROM pg_indexes
   WHERE schemaname = 'public' AND indexdef LIKE 'CREATE UNIQUE INDEX%'
  UNION ALL
  SELECT table_name, 'required', column_name, column_default IS NOT NULL FROM information_schema.columns
   WHERE table_schema = 'public' AND is_nullable = 'NO'`;

async function dumpColumns(connectionString) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 20000, statement_timeout: 20000 });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name <> '_migrations'`,
    );
    const cols = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
    const tables = new Set(rows.map((r) => r.table_name));
    const { rows: ruleRows } = await client.query(RULES_SQL);
    return { cols, tables, rules: ruleRows.filter((r) => r.table !== "_migrations") };
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  selfTest();

  const PROD = process.env.PROD_DATABASE_URL;
  const REF = process.env.REFERENCE_DATABASE_URL;
  if (!PROD) {
    console.log("→ check-prod-drift: skipped (no PROD_DATABASE_URL) — self-test only.");
    return;
  }
  if (!REF) {
    console.error("✗ PROD_DATABASE_URL set but REFERENCE_DATABASE_URL is missing — cannot diff.");
    process.exit(1);
  }

  let ref, prod;
  try {
    ref = await dumpColumns(REF);
  } catch (err) {
    console.error(`✗ could not read REFERENCE DB: ${err.message}`);
    process.exit(1);
  }
  try {
    prod = await dumpColumns(PROD);
  } catch (err) {
    // Connectivity blips must not red the build — only confirmed drift does.
    console.warn(`⚠️  check-prod-drift: could not reach prod (${err.message}); SKIPPING (not failing).`);
    return;
  }

  const { missingColumns, missingTables } = findDrift(ref.cols, prod.cols, prod.tables);
  const prodRules = rulesToCompare(prod.rules, ref.cols);
  const { missingRules, extraRules } = findRuleDrift(rulesToCompare(ref.rules, ref.cols), prodRules);
  // This check runs in deploy.yml AFTER migrations apply to prod, so every
  // table/column the migrations define MUST exist in prod by now. Both a
  // missing column (on an existing table) and a missing table are drift —
  // customer_display_state was a code-referenced table entirely absent from
  // prod, 500ing the whole customer-display feature (found by this guardrail).
  if ([missingColumns, missingTables, missingRules, extraRules].every((list) => list.length === 0)) {
    console.log(`✓ no prod schema drift (${prod.cols.size} prod columns / ${prod.tables.size} tables / ${prodRules.size} rules checked against the migrated reference).`);
    return;
  }
  console.error(`\n✗ PRODUCTION SCHEMA DRIFT — the live DB differs from what the migrations define:`);
  if (missingTables.length) {
    console.error(`  ${missingTables.length} TABLE(S) missing from prod:`);
    for (const t of missingTables) console.error(`    ${t}`);
  }
  if (missingColumns.length) {
    console.error(`  ${missingColumns.length} COLUMN(S) missing from prod:`);
    for (const c of missingColumns) console.error(`    ${c}`);
  }
  // The repository's build logs are public, so name the rules only where they
  // can be read privately. The query to list them is RULES_SQL above.
  if (missingRules.length) console.error(`  ${missingRules.length} RULE(S) missing from prod`);
  if (extraRules.length) console.error(`  ${extraRules.length} RULE(S) only in prod, which can refuse saves that tests accept`);
  if (process.env.SHOW_RULES === "1") for (const rule of [...missingRules, ...extraRules]) console.error(`    ${rule}`);
  console.error(`\nThese silently no-op'd on prod (CREATE TABLE / ADD COLUMN IF NOT EXISTS against a pre-existing/snapshot DB).`);
  console.error(`Write an idempotent repair migration (ADD COLUMN / CREATE TABLE IF NOT EXISTS) — see migrations 083/084/085, and 102/103 for rules.`);
  process.exit(1);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
