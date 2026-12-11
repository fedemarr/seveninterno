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
  const { TournamentFormatEngine, prepareManualCups, openCup } =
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
  await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
  const allBefore = (
    await db.query(
      "select coalesce(jsonb_agg(m order by id),'[]') value from public.matches m where event_id=$1",
      [event.id],
    )
  ).rows[0].value;
  const category = (await db.query("select id from public.categories limit 1"))
    .rows[0].id;
  const comp = (
    await db.query(
      "insert into public.competitions(event_id,name,category_ids,min_age,max_age) values($1,'Rollback manual cups',$2,18,90) returning id",
      [event.id, [category]],
    )
  ).rows[0].id;
  const teams = [];
  for (let i = 0; i < 16; i++)
    teams.push(
      (
        await db.query(
          "insert into public.teams(event_id,competition_id,name,published) values($1,$2,$3,true) returning id",
          [event.id, comp, "Rollback cup " + i],
        )
      ).rows[0].id,
    );
  await db.query("update public.events set state='BORRADOR' where id=$1", [
    event.id,
  ]);
  const snapshot = async () =>
    (await db.query("select public.admin_snapshot() value")).rows[0].value;
  const apply = async (type, data) =>
    db.query("select public.admin_apply($1)", [
      {
        type,
        data,
        actor_id: actor,
        version: (await snapshot()).event.version,
      },
    ]);
  const settings = {
    ...DEFAULT_SETTINGS,
    manualCups: false,
    milk: false,
    courts: 3,
    start: "2026-12-12T11:00:00-03:00",
    end: "2026-12-12T23:59:00-03:00",
  };
  const original = new TournamentFormatEngine().generate(teams, settings, {
    eventId: event.id,
    competitionId: comp,
  });
  await apply("tournament.save", { competition_id: comp, plan: original });
  await apply("tournament.publish", { competition_id: comp });
  let state = await snapshot();
  const current = () => ({
    ...state.plans.find((p) => p.competition_id === comp).plan,
    matches: state.matches
      .filter((m) => m.competition_id === comp)
      .sort((a, b) => a.number - b.number),
  });
  const groupBefore = current().matches.filter((m) => m.phase === "group");
  await apply("cups.save", {
    competition_id: comp,
    phase: null,
    plan: prepareManualCups(current()),
  });
  state = await snapshot();
  assert.deepEqual(current().matches, groupBefore);
  assert.equal(
    state.plans.find((p) => p.competition_id === comp).published,
    true,
  );
  await db.query(
    "update public.events set state='TORNEO_EN_CURSO' where id=$1",
    [event.id],
  );
  await db.query("savepoint unfinished_groups");
  await assert.rejects(
    () =>
      apply("cups.save", {
        competition_id: comp,
        phase: "gold",
        plan: current(),
      }),
    /FINISH_GROUPS_FIRST/,
  );
  await db.query("rollback to savepoint unfinished_groups");
  await apply("results.apply", {
    matches: current().matches.map((m) => ({
      ...m,
      status: "finished",
      home_score: 14,
      away_score: 7,
      winner_id: m.home_id,
    })),
  });
  state = await snapshot();
  const completedGroups = structuredClone(current().matches);
  const gold = openCup(current(), "gold", 8, "2026-12-12T15:00:00-03:00");
  await apply("cups.save", { competition_id: comp, phase: "gold", plan: gold });
  state = await snapshot();
  assert.deepEqual(
    current().matches.filter((m) => m.phase === "group"),
    completedGroups,
  );
  assert.equal(current().matches.filter((m) => m.phase === "gold").length, 7);
  assert.ok(
    current()
      .matches.filter((m) => m.phase === "gold")
      .every((m) => m.published),
  );
  const firstGold = current().matches.find((m) => m.phase === "gold");
  await apply("match.update", {
    id: firstGold.id,
    starts_at: firstGold.starts_at,
    court: firstGold.court,
    status: "live",
  });
  state = await snapshot();
  const goldBefore = structuredClone(
    current().matches.filter((m) => m.phase === "gold"),
  );
  const silver = openCup(current(), "silver", 8, "2026-12-12T15:00:00-03:00");
  await apply("cups.save", {
    competition_id: comp,
    phase: "silver",
    plan: silver,
  });
  state = await snapshot();
  assert.deepEqual(
    current().matches.filter((m) => m.phase === "gold"),
    goldBefore,
  );
  assert.deepEqual(
    current().matches.filter((m) => m.phase === "group"),
    completedGroups,
  );
  assert.equal(current().matches.filter((m) => m.phase === "silver").length, 7);
  const beforeVersion = state.event.version;
  await db.query("savepoint duplicate_cup");
  await assert.rejects(
    () =>
      apply("cups.save", { competition_id: comp, phase: "gold", plan: silver }),
    /CUP_ALREADY_OPEN/,
  );
  await db.query("rollback to savepoint duplicate_cup");
  state = await snapshot();
  assert.equal(state.event.version, beforeVersion);
  const untouched = (
    await db.query(
      "select coalesce(jsonb_agg(m order by id),'[]') value from public.matches m where event_id=$1 and competition_id<>$2",
      [event.id, comp],
    )
  ).rows[0].value;
  assert.deepEqual(untouched, allBefore);
  await db.query("rollback");
  console.log(
    "PASS: manual cup conversion, completed-group gate, gold and silver quarterfinals, publication, preserved group results and live cup, duplicate protection and unrelated fixture preservation. All test changes rolled back.",
  );
} catch (error) {
  await db.query("rollback").catch(() => {});
  console.error(error.message?.replaceAll(config.password, "[redacted]"));
  process.exitCode = 1;
} finally {
  await db.end();
}
