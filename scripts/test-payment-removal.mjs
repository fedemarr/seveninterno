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
  await db.connect();
  await db.query("begin");
  const event = (
    await db.query("select * from public.events where active for update")
  ).rows[0];
  const actor = (
    await db.query(
      "select id from auth.users where email='fede@administradorlc.com'",
    )
  ).rows[0].id;
  const category = (
    await db.query(
      "select id from public.categories where name='Plantel Superior'",
    )
  ).rows[0].id;
  const position = (
    await db.query("select id from public.positions where name='Wing'")
  ).rows[0].id;
  const competition = (
    await db.query(
      "insert into public.competitions(event_id,name,category_ids,min_age,max_age,automatic_teams) values($1,'Rollback payment removal',$2,18,90,true) returning id",
      [event.id, [category]],
    )
  ).rows[0].id;
  const team = (
    await db.query(
      "insert into public.teams(event_id,competition_id,name) values($1,$2,'Rollback payment team') returning id",
      [event.id, competition],
    )
  ).rows[0].id;
  const matchSnapshot = async () =>
    (
      await db.query(
        "select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]') value from public.matches m where event_id=$1",
        [event.id],
      )
    ).rows[0].value;
  const beforeMatches = await matchSnapshot();
  const version = async () =>
    (
      await db.query("select version from public.events where id=$1", [
        event.id,
      ])
    ).rows[0].version;
  const apply = async (type, data, extra = {}) =>
    db.query("select public.admin_apply($1)", [
      { type, data, actor_id: actor, version: await version(), ...extra },
    ]);
  const { randomUUID } = await import("node:crypto");
  const last = randomUUID();
  await apply("player.create", {
    first_name: "TEST PAYMENT ROLLBACK",
    last_name: last,
    age: 25,
    category_id: category,
    position_id: position,
    phone: "0000098877",
    consent: true,
    public_consent: false,
    website: "",
  });
  const registration = (
    await db.query(
      "select r.id from public.registrations r join public.players p on p.id=r.player_id where r.event_id=$1 and p.last_name=$2",
      [event.id, last],
    )
  ).rows[0].id;
  let checks = 0;
  for (const published of [false, true]) {
    await db.query("update public.teams set published=$2 where id=$1", [
      team,
      published,
    ]);
    for (const status of [
      "PAGO_EN_REVISION",
      "PENDIENTE_PAGO",
      "PAGO_RECHAZADO",
    ]) {
      await apply("payment.update", {
        id: registration,
        status: "PAGO_CONFIRMADO",
      });
      await apply("member.move", {
        registration_id: registration,
        team_id: team,
        captain: true,
        substitute: false,
        locked: true,
        override_lock: true,
        impact_confirmed: true,
      });
      await apply("payment.update", { id: registration, status });
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.team_members where registration_id=$1",
            [registration],
          )
        ).rows[0].n,
        0,
      );
      checks++;
      assert.equal(
        (
          await db.query(
            "select payment_status from public.registrations where id=$1",
            [registration],
          )
        ).rows[0].payment_status,
        status,
      );
      checks++;
      assert.equal(
        (
          await db.query("select published from public.teams where id=$1", [
            team,
          ])
        ).rows[0].published,
        published,
      );
      checks++;
    }
  }
  await apply("payment.update", {
    id: registration,
    status: "PAGO_CONFIRMADO",
  });
  await apply("member.move", {
    registration_id: registration,
    team_id: team,
    captain: false,
    substitute: false,
    locked: false,
    override_lock: true,
    impact_confirmed: true,
  });
  const beforeVersion = await version();
  const paymentCount = (
    await db.query(
      "select count(*)::int n from public.payment_records where registration_id=$1",
      [registration],
    )
  ).rows[0].n;
  await db.query("savepoint atomic_removal");
  await assert.rejects(
    () =>
      apply(
        "payment.update",
        { id: registration, status: "PAGO_EN_REVISION" },
        {
          automatic_teams: {
            competition_id: competition,
            mode: "invalid",
            teams: [],
          },
        },
      ),
    /INVALID_AUTO_PLAN/,
  );
  checks++;
  await db.query("rollback to savepoint atomic_removal");
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from public.team_members where registration_id=$1",
        [registration],
      )
    ).rows[0].n,
    1,
  );
  checks++;
  assert.equal(
    (
      await db.query(
        "select payment_status from public.registrations where id=$1",
        [registration],
      )
    ).rows[0].payment_status,
    "PAGO_CONFIRMADO",
  );
  checks++;
  assert.equal(await version(), beforeVersion);
  checks++;
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from public.payment_records where registration_id=$1",
        [registration],
      )
    ).rows[0].n,
    paymentCount,
  );
  checks++;
  assert.deepEqual(await matchSnapshot(), beforeMatches);
  checks++;
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from public.audit_logs where action='teams.auto.removed' and target_id=$1",
        [registration],
      )
    ).rows[0].n,
    6,
  );
  checks++;
  await db.query("rollback");
  console.log(
    `PASS: ${checks} payment reversal checks; drafts, published rosters, locks, audit and atomic rollback. All test changes rolled back.`,
  );
} catch (error) {
  await db.query("rollback").catch(() => {});
  console.error(error.message?.replaceAll(config.password, "[redacted]"));
  process.exitCode = 1;
} finally {
  await db.end();
}
