import { describe, it, expect } from "vitest";
import {
  TournamentFormatEngine,
  openCup,
  prepareManualCups,
  rankedTeams,
  resolveSlots,
  classify,
  validateSchedule,
} from "../src/lib/engines/tournament";
import { DEFAULT_SETTINGS } from "../src/lib/domain";

const generate = (n: number, manualCups = true) =>
  new TournamentFormatEngine().generate(
    Array.from({ length: n }, (_, i) => `team-${i}`),
    {
      ...DEFAULT_SETTINGS,
      manualCups,
      start: "2026-12-12T11:00:00-03:00",
      end: "2026-12-12T23:59:00-03:00",
      courts: 3,
    },
    { competitionId: "comp", eventId: "event" },
  );
const complete = (n: number) => {
  const plan = generate(n);
  plan.matches = plan.matches.map((m) => ({
    ...m,
    status: "finished" as const,
    home_score: 14,
    away_score: 7,
    winner_id: m.home_id,
  }));
  return plan;
};
const start = "2026-12-12T15:00:00-03:00";
describe("Manual cup opening", () => {
  it("keeps only group fixtures until the organizer opens a cup", () => {
    const plan = generate(12);
    expect(plan.cups).toEqual([]);
    expect(plan.matches.every((m) => m.phase === "group")).toBe(true);
    expect(() => openCup(plan, "gold", 4, start)).toThrow(/grupos/);
  });
  it("opens gold and silver quarterfinals with distinct classified teams and valid schedules", () => {
    const original = complete(16),
      snapshot = structuredClone(original);
    const gold = openCup(original, "gold", 8, start);
    expect(original).toEqual(snapshot);
    expect(gold.matches.filter((m) => m.phase === "gold")).toHaveLength(7);
    const both = openCup(gold, "silver", 8, start);
    expect(both.matches.filter((m) => m.phase === "silver")).toHaveLength(7);
    expect(new Set(both.cups.flatMap((c) => c.seeds)).size).toBe(16);
    expect(both.matches.filter((m) => m.phase === "group")).toEqual(
      original.matches,
    );
    expect(both.matches.filter((m) => m.phase === "gold")).toEqual(
      gold.matches.filter((m) => m.phase === "gold"),
    );
    expect(validateSchedule(both.matches, both.settings.restMinutes)).toEqual(
      [],
    );
    expect(gold.matches.find((m) => m.phase === "gold")!.home_id).toBe(
      rankedTeams(original)[0],
    );
  });
  it("supports three cups with semifinal and final, and advances winners", () => {
    let plan = complete(12);
    for (const phase of ["gold", "silver", "milk"] as const)
      plan = openCup(plan, phase, 4, start);
    for (const phase of ["gold", "silver", "milk"] as const)
      expect(plan.matches.filter((m) => m.phase === phase)).toHaveLength(3);
    const first = plan.matches.find((m) => m.phase === "gold")!;
    first.status = "finished";
    first.home_score = 21;
    first.away_score = 7;
    first.winner_id = first.home_id;
    const resolved = resolveSlots(plan.matches, classify(plan));
    expect(
      resolved.find(
        (m) =>
          m.home_source === `winner:${first.id}` ||
          m.away_source === `winner:${first.id}`,
      ),
    ).toMatchObject({ home_id: first.winner_id });
  });
  it("blocks opening lower cups first, repeat opening and insufficient entrants", () => {
    const original = complete(5);
    expect(() => openCup(original, "silver", 2, start)).toThrow(/primero/);
    const gold = openCup(original, "gold", 4, start);
    expect(() => openCup(gold, "gold", 4, start)).toThrow(/abiertas/);
    expect(() => openCup(gold, "silver", 2, start)).toThrow(/Quedan 1/);
  });
  it("converts only unplayed legacy cups and preserves groups and results", () => {
    const legacy = generate(12, false);
    const manual = prepareManualCups(legacy);
    expect(manual.settings.manualCups).toBe(true);
    expect(manual.matches).toEqual(
      legacy.matches.filter((m) => m.phase === "group"),
    );
    legacy.matches.find((m) => m.phase === "gold")!.status = "live";
    expect(() => prepareManualCups(legacy)).toThrow(/iniciados/);
  });
  it("rejects a cup that exceeds the end of the event", () => {
    const plan = complete(12);
    expect(() => openCup(plan, "gold", 8, "2026-12-12T23:59:00-03:00")).toThrow(
      /fin máximo/,
    );
  });
});
