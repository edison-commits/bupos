/**
 * OFF-6 read-only post-deploy smoke (kiosk-safe: GETs only, no creds, no writes).
 *
 * Usage: node scripts/smoke-off6-readonly.mjs [baseUrl]   (default https://basicuniformpos.com)
 *
 * Legs:
 *   1  GET /                          200
 *   2  GET /login                     200
 *   3  GET /register                  200 + bp-register-scope + default theme bp-theme-bupos
 *   4  GET /register/customer-display 200
 *   5  GET /register/astryx-lab       200 (theme lab surface reachable)
 *   6  GET /api/health                200 + parseable JSON liveness (DB + KV binding status)
 *
 * Data writes: none. The only write-flavored legs in the release live in the
 * CI smoke (scripts/smoke-test.js, login walk) and the witnessed offline
 * drill — no test-mode sale path exists in the app (OFF-6 finding); the
 * drill's writes are real operator sales, never synthetic rows.
 */
const BASE = process.argv[2] ?? "https://basicuniformpos.com";
const legs = [];
let failed = 0;

function record(name, ok, detail) {
  legs.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail ?? ""}`);
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { redirect: "follow" });
  const text = await res.text();
  return { status: res.status, text };
}

// 1-2: public chrome
for (const p of ["/", "/login"]) {
  const r = await get(p).catch((e) => ({ status: 0, text: String(e) }));
  record(`GET ${p}`, r.status === 200, `status=${r.status}`);
}

// 3: register shell — server-rendered theme scope + live default theme class
{
  const r = await get("/register").catch((e) => ({ status: 0, text: String(e) }));
  const ok =
    r.status === 200 &&
    r.text.includes("bp-register-scope") &&
    r.text.includes("bp-theme-bupos");
  record(
    "GET /register (scope + default theme bupos)",
    ok,
    `status=${r.status} scope=${r.text.includes("bp-register-scope")} theme=bupos:${r.text.includes("bp-theme-bupos")}`,
  );
}

// 4-5: register sub-surfaces render
for (const p of ["/register/customer-display", "/register/astryx-lab"]) {
  const r = await get(p).catch((e) => ({ status: 0, text: String(e) }));
  record(`GET ${p}`, r.status === 200, `status=${r.status}`);
}

// 6: liveness JSON (no auth) — DB executable + KV binding surfaced
{
  const r = await get("/api/health").catch((e) => ({ status: 0, text: String(e) }));
  let parsed = null;
  try {
    parsed = JSON.parse(r.text);
  } catch {}
  record("GET /api/health (json liveness)", r.status === 200 && parsed !== null, `status=${r.status}`);
}

console.log(`\nsmoke-off6-readonly: ${legs.length - failed}/${legs.length} PASS against ${BASE}`);
process.exit(failed === 0 ? 0 : 1);
