import assert from "node:assert/strict";
const base = process.env.SEVEN_TEST_URL ?? "http://localhost:3000";
if (process.stdin.isTTY) process.stdin.setRawMode(true);
console.log("Ready for test login on hidden stdin.");
process.stdin.resume();
const credentials = await new Promise((resolve) => {
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    if (/[\r\n]/.test(buffer)) resolve(JSON.parse(buffer.trim()));
  });
});
if (process.stdin.isTTY) process.stdin.setRawMode(false);
process.stdin.pause();
const login = await fetch(base + "/api/auth", {
  method: "POST",
  headers: { Origin: base, "Content-Type": "application/json" },
  body: JSON.stringify(credentials),
});
assert.equal(login.status, 200);
const cookie = login.headers
  .getSetCookie()
  .map((c) => c.split(";")[0])
  .join("; ");
const response = await fetch(base + "/admin/inscripciones", {
  headers: { cookie },
});
assert.equal(response.status, 200);
const html = await response.text();
for (const expected of [
  "registration-stats-title",
  "registration-stat-totals",
  "registration-stat-table",
  "SIN_CONFIRMAR",
  "Limpiar filtros",
  "Solo activas",
  "Solo bajas",
]) {
  assert.ok(
    html.includes(expected),
    "Missing registrations control: " + expected,
  );
}
const { createClient } = await import("@supabase/supabase-js");
const { registrationStats } = await import("../src/lib/registration-stats.ts");
const db = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const { data: players, error: playerError } = await db
  .from("registrations")
  .select("active,category_id,payment_status");
const { data: categories, error: categoryError } = await db
  .from("categories")
  .select("id,name");
assert.equal(playerError, null);
assert.equal(categoryError, null);
const stats = registrationStats(players, categories);
for (const c of stats.categories) {
  for (const [value, label] of [
    [c.total, "anotados"],
    [c.paid, "con pago confirmado"],
    [c.unpaid, "sin pago confirmado"],
  ]) {
    assert.ok(
      html.includes(`aria-label="Ver ${c.name}: ${value} ${label}"`),
      "Incorrect category totals: " + c.name,
    );
  }
}
console.log(
  JSON.stringify({
    verified: true,
    active: stats.total,
    paid: stats.paid,
    unconfirmed: stats.unpaid,
    categories: stats.categories.length,
    readOnly: true,
  }),
);
await fetch(base + "/api/auth", {
  method: "DELETE",
  headers: { Origin: base, cookie },
});
