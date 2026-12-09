import pg from "pg";
import assert from "node:assert/strict";

if (process.stdin.isTTY) process.stdin.setRawMode(true);
console.log("Ready for live preparation connection on hidden stdin.");
process.stdin.resume();
const config = await new Promise((resolve) => {
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    if (/[\r\n]/.test(buffer)) resolve(JSON.parse(buffer.trim()));
  });
});
if (process.stdin.isTTY) process.stdin.setRawMode(false);
process.stdin.pause();
const db = new pg.Client({
  ...config,
  database: "postgres",
  port: 5432,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000,
});

try {
  const name = process.argv[2];
  assert.match(name, /^[0-9]{3}_[a-z_]+\.sql$/);
  const { readFile } = await import("node:fs/promises");
  await db.connect();
  await db.query("begin");
  await db.query(await readFile("supabase/migrations/" + name, "utf8"));
  await db.query("commit");
  console.log("Applied " + name);
} catch (error) {
  await db.query("rollback").catch(() => {});
  console.error(error.message?.replaceAll(config.password, "[redacted]"));
  process.exitCode = 1;
} finally {
  await db.end();
}
