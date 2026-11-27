/**
 * sandbox-seed.mjs — WEB-1 (card t_fd639123) sandbox store seed.
 *
 * Seeds EXACTLY ONE org + ONE location + minimal catalog (20 variants w/
 * barcodes) + 3 employees (owner/manager/cashier) with TEST-ONLY credentials
 * documented in docs/evidence/t_fd639123.md. Runs against the local docker
 * Postgres (compose `postgres` service, db bupos_test) AFTER
 * scripts/docker-migrate.sh. Idempotent: truncates tenanted state, then
 * inserts fixed-UUID rows so re-runs converge to the same state.
 *
 * Node 18+, `pg` from the repo's node_modules. Usage:
 *   node supabase/seed/sandbox-seed.mjs   # DATABASE_URL from env or default below
 */
import { pbkdf2Sync, randomBytes } from "node:crypto";
import pg from "pg";

const DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54329/bupos_test";

// ── PBKDF2 — must match src/lib/auth/crypto.ts hashSecret/verifySecret:
//    PBKDF2-SHA-256, 100k iterations, 16-byte salt, 64-byte key,
//    stored as `{saltHex}:{derivedHex}`.
const PBKDF2_ITERATIONS = 100_000;
const KEY_LEN = 64;
function hashSecret(secret) {
  const salt = randomBytes(16);
  const dk = pbkdf2Sync(secret, salt, PBKDF2_ITERATIONS, KEY_LEN, "sha256");
  return `${salt.toString("hex")}:${dk.toString("hex")}`;
}

// ── Fixed identifiers (sandbox lane; v4-shaped, deterministic) ──
const ORG = "5a1b0000-0000-4000-8000-000000000001";
const LOC = "5a1b0000-0000-4000-8000-000000000002";
const EMP = {
  owner: "5a1b0000-0000-4000-8000-000000000003",
  manager: "5a1b0000-0000-4000-8000-000000000004",
  cashier: "5a1b0000-0000-4000-8000-000000000005",
};
// TEST-ONLY credentials for the disposable sandbox — documented in the
// card receipt. Never used against any production system.
const CREDS = {
  owner: { pin: "246810", password: "Sandbox!Owner1", email: "owner@bupos-sandbox.test" },
  manager: { pin: "135790", password: "Sandbox!Manager1", email: "manager@bupos-sandbox.test" },
  cashier: { pin: "1234", password: null, email: null },
};

const CATS = [
  { id: "5a1b0000-0000-4000-8000-000000000011", slug: "tees", name: "Tees" },
  { id: "5a1b0000-0000-4000-8000-000000000012", slug: "denim", name: "Denim" },
  { id: "5a1b0000-0000-4000-8000-000000000013", slug: "accessories", name: "Accessories" },
];
// 5 products x 4 sizes = 20 variants, every variant carries a unique barcode.
const PRODUCTS = [
  { id: "5a1b0000-0000-4000-8000-000000000021", cat: CATS[0].id, name: "Classic Crew Tee", slug: "classic-crew-tee", color: "Black", price: "24.99", fav: true },
  { id: "5a1b0000-0000-4000-8000-000000000022", cat: CATS[0].id, name: "Heavyweight Hoodie", slug: "heavyweight-hoodie", color: "Gray", price: "59.99", fav: false },
  { id: "5a1b0000-0000-4000-8000-000000000023", cat: CATS[1].id, name: "Straight Jean", slug: "straight-jean", color: "Indigo", price: "89.99", fav: true },
  { id: "5a1b0000-0000-4000-8000-000000000024", cat: CATS[1].id, name: "Canvas Chore Pant", slug: "canvas-chore-pant", color: "Olive", price: "69.99", fav: false },
  { id: "5a1b0000-0000-4000-8000-000000000025", cat: CATS[2].id, name: "Wool Beanie", slug: "wool-beanie", color: "Rust", price: "29.99", ping: false, fav: false },
].map((p) => ({ ...p, fav: !!p.fav }));
const SIZES = ["S", "M", "L", "XL"];

async function main() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN");

    // Wipe tenanted state (mirrors src/__tests__/integration/seed.sql scope:
    // organizations CASCADE + the non-cascading / SET-NULL-FK tables).
    await client.query("SET session_replication_role = replica");
    await client.query("TRUNCATE organizations CASCADE");
    for (const t of [
      "auth_credentials", "sessions", "register_sessions",
      "pending_signups", "rate_limit_buckets",
    ]) {
      await client.query(`TRUNCATE ${t} CASCADE`);
    }
    await client.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.tables
                   WHERE table_schema='public' AND table_name='time_clock_entries') THEN
          EXECUTE 'TRUNCATE time_clock_entries CASCADE';
        END IF;
      END $$;`);
    await client.query("SET session_replication_role = DEFAULT");

    const now = new Date().toISOString();

    await client.query(
      `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, plan, is_active)
       VALUES ($1, 'Sandbox Trial', 'sandbox-trial', 'Sandbox Trial LLC', 'America/Los_Angeles', 'USD', 'free', true)`,
      [ORG],
    );

    await client.query(
      `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate, is_active)
       VALUES ($1, $2, 'Sandbox Main', 'SBX-1', '1 Test Aisle', 'Bellflower', 'CA', '90706', 0.0875, true)`,
      [LOC, ORG],
    );

    for (const role of Object.keys(EMP)) {
      const c = CREDS[role];
      const names = { owner: ["Olivia", "Owner", "Olivia O."], manager: ["Morgan", "Manager", "Morgan M."], cashier: ["Casey", "Cashier", "Casey C."] }[role];
      await client.query(
        `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'sandbox test pin', true, ARRAY[$8]::uuid[])`,
        [EMP[role], ORG, role, names[0], names[1], names[2], c.email, LOC],
      );
      // Credentials live in auth_credentials (employee_id PK) — pin_hash for
      // all three roles; password_hash additionally for owner/manager.
      if (c.password) {
        await client.query(
          `INSERT INTO auth_credentials (employee_id, email, password_hash, pin_hash, password_last_rotated_at, pin_last_rotated_at)
           VALUES ($1, $2, $3, $4, $5, $5)`,
          [EMP[role], c.email, hashSecret(c.password), hashSecret(c.pin), now],
        );
      } else {
        await client.query(
          `INSERT INTO auth_credentials (employee_id, email, password_hash, pin_hash, pin_last_rotated_at)
           VALUES ($1, NULL, NULL, $2, $3)`,
          [EMP[role], hashSecret(c.pin), now],
        );
      }
    }

    for (const c of CATS) {
      await client.query(
        `INSERT INTO categories (id, organization_id, name, slug, sort_order)
         VALUES ($1, $2, $3, $4, 0)`,
        [c.id, ORG, c.name, c.slug],
      );
    }

    let variantNo = 0;
    const variantsByProduct = new Map();
    for (const p of PRODUCTS) {
      await client.query(
        `INSERT INTO products (id, organization_id, category_id, name, slug, is_active, is_touch_favorite, modifier_group_ids)
         VALUES ($1, $2, $3, $4, $5, true, $6, '{}'::uuid[])`,
        [p.id, ORG, p.cat, p.name, p.slug, p.fav],
      );
      const vars = [];
      for (const size of SIZES) {
        variantNo += 1;
        const vid = `5a1b0000-0000-4000-8000-0000000001${String(variantNo).padStart(2, "0")}`;
        const sku = `SBX-${p.slug.toUpperCase().replace(/-/g, "")}-${size}`;
        const barcode = `2000000000${String(variantNo * 7).padStart(4, "0")}`;
        await client.query(
          `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, size_label, color_label, price, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)`,
          [vid, ORG, p.id, sku, barcode, `${p.name} ${size} ${p.color}`, size, p.color, p.price],
        );
        await client.query(
          `INSERT INTO inventory_levels (id, organization_id, location_id, product_variant_id, on_hand, reserved, reorder_point)
           VALUES ($1, $2, $3, $4, 25, 0, 5)`,
          [`5a1b0000-0000-4000-8000-0000000002${String(variantNo).padStart(2, "0")}`, ORG, LOC, vid],
        );
        vars.push(vid);
      }
      variantsByProduct.set(p.id, vars);
    }
    // default_variant_id = the M variant of each product
    for (const p of PRODUCTS) {
      await client.query(`UPDATE products SET default_variant_id = $1 WHERE id = $2`, [
        variantsByProduct.get(p.id)[1], p.id,
      ]);
    }

    await client.query("COMMIT");

    // ── Verification census (printed for the receipt) ──
    const expect = {
      organizations: 1, locations: 1, employees: 3, auth_credentials: 3,
      categories: 3, products: 5, product_variants: 20, inventory_levels: 20,
      transactions: 0,
    };
    const counts = {};
    for (const [t, want] of Object.entries(expect)) {
      const r = await client.query(`SELECT count(*)::int AS c FROM ${t}`);
      counts[t] = r.rows[0].c;
      if (counts[t] !== want) throw new Error(`count mismatch ${t}: got ${counts[t]} want ${want}`);
    }
    const barcodeless = await client.query(
      `SELECT count(*)::int AS c FROM product_variants WHERE barcode IS NULL OR barcode = ''`,
    );
    counts.variants_without_barcode = barcodeless.rows[0].c;
    console.log("[sandbox-seed] OK", JSON.stringify(counts));
    console.log("[sandbox-seed] org=%s location=%s", ORG, LOC);
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[sandbox-seed] FAILED:", e.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

main();
