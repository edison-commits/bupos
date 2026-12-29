/** Migration 102: a database with the live site's old rules takes returns and gift cards again. */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";
import { createRegisterStore } from "./helpers/register-store";

const MIGRATION = readFileSync("supabase/migrations/102_returns_and_gift_card_drift_repair.sql", "utf8")
  // The test rolls everything back, so the file must not end the transaction.
  .replace(/^(BEGIN|COMMIT);$/gm, "");

let db: Pool;
beforeAll(() => {
  db = new Pool({
    connectionString: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test",
    max: 4,
  });
});
afterAll(() => db.end());

async function attempt(client: PoolClient, sql: string, params: unknown[]) {
  await client.query("SAVEPOINT attempt");
  try {
    await client.query(sql, params);
    return "saved";
  } catch (e) {
    await client.query("ROLLBACK TO SAVEPOINT attempt");
    return (e as { code: string }).code;
  }
}

it("accepts typed reasons, original-payment refunds and new gift cards", async () => {
  const store = await createRegisterStore(db);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(`
      ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_reason_check;
      ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_refund_method_check;
      ALTER TABLE returns ADD CONSTRAINT returns_reason_check
        CHECK (reason IN ('defective', 'wrong_size', 'wrong_item', 'changed_mind', 'other')) NOT VALID;
      ALTER TABLE returns ADD CONSTRAINT returns_refund_method_check
        CHECK (refund_method IN ('cash', 'card', 'store_credit', 'exchange')) NOT VALID;
      DROP INDEX IF EXISTS gift_cards_org_code_uniq;
    `);

    const saveReturn = (reason: string, method: string) => attempt(client,
      `INSERT INTO returns (organization_id, location_id, return_number, reason, refund_method) VALUES ($1, $2, $3, $4, $5)`,
      [store.org, store.location, `RET-${randomUUID()}`, reason, method]);
    const sellCard = (code: string) => attempt(client,
      `INSERT INTO gift_cards (id, organization_id, code, balance, initial_balance, status, activated_at)
       VALUES ($1, $2, $3, 25, 25, 'active', now()) ON CONFLICT (organization_id, lower(code)) DO NOTHING`,
      [randomUUID(), store.org, code]);

    const code = randomUUID();
    expect(await saveReturn("Too long in the leg", "cash")).toBe("23514");
    expect(await saveReturn("other", "original_tender")).toBe("23514");
    expect(await sellCard(code)).toBe("42P10");

    await client.query(MIGRATION);

    expect(await saveReturn("Too long in the leg", "cash")).toBe("saved");
    expect(await saveReturn("other", "original_tender")).toBe("saved");
    expect(await sellCard(code)).toBe("saved");
    // Running it again on a repaired database changes nothing.
    await client.query(MIGRATION);
    expect(await sellCard(code.toUpperCase())).toBe("saved");
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM gift_cards WHERE lower(code) = $1`, [code]);
    expect(rows[0].n).toBe(1);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
