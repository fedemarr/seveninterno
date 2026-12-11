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
  const { TournamentFormatEngine } =
    await import("../src/lib/engines/tournament.ts");
  const { DEFAULT_SETTINGS } = await import("../src/lib/domain.ts");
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
  const category = (await db.query("select id from public.categories limit 1"))
    .rows[0].id;
  const comp = (
    await db.query(
      "insert into public.competitions(event_id,name,category_ids,min_age,max_age) values($1,'Rollback fixture deletion',$2,18,90) returning id",
      [event.id, [category]],
    )
  ).rows[0].id;
  const teams = [];
  for (let i = 0; i < 4; i++)
    teams.push(
      (
        await db.query(
          "insert into public.teams(event_id,competition_id,name,published) values($1,$2,$3,true) returning id",
          [event.id, comp, "Rollback deletion team " + i],
        )
      ).rows[0].id,
    );
  await db.query("update public.events set state='BORRADOR' where id=$1", [
    event.id,
  ]);
  const version = async () =>
    (
      await db.query("select version from public.events where id=$1", [
        event.id,
      ])
    ).rows[0].version;
  const apply = async (type, data, extra = {}) =>
    db.query("select public.admin_apply($1)", [
      { type, data, version: await version(), actor_id: actor, ...extra },
    ]);
  const plan = new TournamentFormatEngine().generate(
    teams,
    {
      ...DEFAULT_SETTINGS,
      gold: true,
      silver: false,
      milk: false,
      start: "2026-12-12T11:00:00-03:00",
      end: "2026-12-12T23:59:00-03:00",
    },
    { competitionId: comp, eventId: event.id },
  );
  await apply("tournament.save", { competition_id: comp, plan });
  await apply("tournament.publish", { competition_id: comp });
  const preserved = {};
  for (const table of [
    "players",
    "registrations",
    "player_evaluations",
    "payment_records",
    "teams",
    "team_members",
  ]) {
    preserved[table] = (
      await db.query(
        `select coalesce(jsonb_agg(x order by to_jsonb(x)::text),'[]') value from public.${table} x`,
      )
    ).rows[0].value;
  }
  const otherMatches = (
    await db.query(
      "select coalesce(jsonb_agg(x order by id),'[]') value from public.matches x where competition_id<>$1",
      [comp],
    )
  ).rows[0].value;
  const target = { competition_id: comp, confirmation: "ELIMINAR" };
  const reject = async (data, pattern, extra = {}) => {
    const before = await version();
    await db.query("savepoint rejected_delete");
    await assert.rejects(
      () => apply("tournament.delete", data, extra),
      pattern,
    );
    await db.query("rollback to savepoint rejected_delete");
    assert.equal(await version(), before);
    assert.ok(
      (
        await db.query(
          "select 1 from public.tournament_plans where competition_id=$1",
          [comp],
        )
      ).rowCount,
    );
  };
  await reject({ competition_id: comp }, /CONFIRM_DELETE_TOURNAMENT/);
  await reject(target, /STALE_VERSION/, { version: (await version()) - 1 });
  await db.query("update public.matches set status='live' where id=$1", [
    plan.matches[0].id,
  ]);
  await reject(target, /TOURNAMENT_STARTED/);
  await db.query(
    "update public.matches set status='finished',home_score=14,away_score=7,winner_id=home_id where id=$1",
    [plan.matches[0].id],
  );
  await reject(target, /TOURNAMENT_STARTED/);
  await db.query(
    "update public.matches set status='scheduled',home_score=null,away_score=null,winner_id=null where id=$1",
    [plan.matches[0].id],
  );
  for (const state of ["TORNEO_EN_CURSO", "TORNEO_FINALIZADO"]) {
    await db.query("update public.events set state=$2 where id=$1", [
      event.id,
      state,
    ]);
    await reject(target, /TOURNAMENT_STARTED/);
  }
  await db.query(
    "update public.events set state='TORNEO_CONFIGURADO' where id=$1",
    [event.id],
  );
  await apply("tournament.delete", target);
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from public.matches where competition_id=$1",
        [comp],
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from public.tournament_plans where competition_id=$1",
        [comp],
      )
    ).rows[0].n,
    0,
  );
  for (const table of Object.keys(preserved))
    assert.deepEqual(
      (
        await db.query(
          `select coalesce(jsonb_agg(x order by to_jsonb(x)::text),'[]') value from public.${table} x`,
        )
      ).rows[0].value,
      preserved[table],
    );
  assert.deepEqual(
    (
      await db.query(
        "select coalesce(jsonb_agg(x order by id),'[]') value from public.matches x where competition_id<>$1",
        [comp],
      )
    ).rows[0].value,
    otherMatches,
  );
  const current = (
    await db.query("select state from public.events where id=$1", [event.id])
  ).rows[0].state;
  assert.ok(["EQUIPOS_PUBLICADOS", "TORNEO_CONFIGURADO"].includes(current));
  const audit = (
    await db.query(
      "select before_data from public.audit_logs where event_id=$1 and target_id=$2 and action='tournament.delete' order by created_at desc limit 1",
      [event.id, comp],
    )
  ).rows[0];
  assert.ok(audit.before_data.matches.some((m) => m.competition_id === comp));
  await apply("tournament.save", { competition_id: comp, plan });
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from public.matches where competition_id=$1",
        [comp],
      )
    ).rows[0].n,
    plan.matches.length,
  );
  await db.query("rollback");
  console.log(
    "PASS: confirmed deletion, stale version, started/finished protections, preserved players/payments/teams and unrelated matches, audited backup and successful regeneration. All test changes rolled back.",
  );
} catch (error) {
  await db.query("rollback").catch(() => {});
  console.error(error.message?.replaceAll(config.password, "[redacted]"));
  process.exitCode = 1;
} finally {
  await db.end();
}
