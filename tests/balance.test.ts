import { describe, it, expect } from "vitest";
import {
  generateBalancedTeams,
  suggestLateTeam,
  distributionCounts,
  type BalancePlayer,
} from "../src/lib/engines/balance";
const players = (n: number): BalancePlayer[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    level: (["A", "B", "C"] as const)[i % 3],
    group: i % 7 < 3 ? "forward" : "back",
    position: i % 7 === 3 ? "Medio scrum" : "Wing",
    paid: true,
    eligible: true,
    available: true,
  }));
const options = { playersPerTeam: 7, substitutes: 3, seed: 42 };
describe("Motor de equipos", () => {
  it("gives every team an A, B and C from each category when enough players exist", () => {
    const list: BalancePlayer[] = ["PS", "M19", "M17", "M14"].flatMap(
      (categoryId, c) =>
        (["A", "B", "C"] as const).flatMap((level, l) =>
          Array.from({ length: 4 }, (_, i) => ({
            ...players(1)[0],
            id: `${categoryId}-${level}-${i}`,
            categoryId,
            level,
            age: c < 2 ? 20 : 15,
            group: (i + l) % 2 ? ("back" as const) : ("forward" as const),
          })),
        ),
    );
    const result = generateBalancedTeams(list, {
      ...options,
      teamCount: 4,
      substitutes: 5,
    });
    for (const team of result.teams) {
      expect(team.playerIds).toHaveLength(12);
      for (const category of ["PS", "M19", "M17", "M14"])
        for (const level of ["A", "B", "C"])
          expect(team.categoryLevelCounts?.[`${category}:${level}`]).toBe(1);
    }
    expect(
      generateBalancedTeams(list, { ...options, teamCount: 4, substitutes: 5 }),
    ).toEqual(result);
  });
  it("spreads a scarce category-level combination without inventing players", () => {
    const list = players(42).map((p, i) => ({
      ...p,
      categoryId: i < 2 ? "M17" : "PS",
      level: i < 2 ? ("A" as const) : p.level,
    }));
    const result = generateBalancedTeams(list, {
      ...options,
      teamCount: 6,
      substitutes: 0,
    });
    expect(
      result.teams.map((t) => t.categoryLevelCounts?.["M17:A"] ?? 0).sort(),
    ).toEqual([0, 0, 0, 0, 1, 1]);
    expect(new Set(result.teams.flatMap((t) => t.playerIds)).size).toBe(42);
    expect(result.warnings.join(" ")).toMatch(/menos jugadores que equipos/);
  });
  it("preserves explicit locks even when they prevent perfect category distribution", () => {
    const list = players(28).map((p, i) => ({
      ...p,
      categoryId: i < 4 ? "PS" : "M19",
      level: i < 4 ? ("A" as const) : p.level,
      lockedTeam: i < 4 ? 0 : undefined,
    }));
    const result = generateBalancedTeams(list, { ...options, teamCount: 4 });
    expect(result.teams[0].playerIds).toEqual(
      expect.arrayContaining(["p0", "p1", "p2", "p3"]),
    );
  });
  it("suggests an existing team that lacks the incoming category-level combination", () => {
    const incoming = {
      ...players(1)[0],
      categoryId: "PS",
      level: "A" as const,
    };
    const teams = [
      {
        index: 0,
        playerIds: ["a", "b"],
        strength: 5,
        forwards: 1,
        backs: 1,
        ...distributionCounts([
          { categoryId: "PS", level: "A" },
          { categoryId: "M19", level: "B" },
        ]),
      },
      {
        index: 1,
        playerIds: ["c", "d"],
        strength: 5,
        forwards: 1,
        backs: 1,
        ...distributionCounts([
          { categoryId: "PS", level: "B" },
          { categoryId: "M19", level: "A" },
        ]),
      },
    ];
    const before = structuredClone(teams);
    expect(suggestLateTeam(incoming, teams, 15)[0].teamIndex).toBe(1);
    expect(teams).toEqual(before);
  });
  it("equilibra edades y niveles en un Seven con menores y adultos mezclados", () => {
    const list = players(20).map((p, i) => ({
      ...p,
      age: i < 14 ? 22 + (i % 10) : 14 + ((i - 14) % 4),
    }));
    const result = generateBalancedTeams(list, { ...options, teamCount: 2 });
    expect(result.teams.map((t) => t.playerIds.length)).toEqual([10, 10]);
    expect(result.teams.map((t) => t.minors)).toEqual([3, 3]);
    expect(
      Math.abs(result.teams[0].strength - result.teams[1].strength),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(result.teams[0].averageAge! - result.teams[1].averageAge!),
    ).toBeLessThanOrEqual(5);
  });
  it("es reproducible y reparte jugadores sin duplicados", () => {
    const a = generateBalancedTeams(players(31), options),
      b = generateBalancedTeams(players(31), options);
    expect(a).toEqual(b);
    const ids = a.teams.flatMap((t) => t.playerIds);
    expect(new Set(ids).size).toBe(31);
    expect(
      Math.max(...a.teams.map((t) => t.playerIds.length)) -
        Math.min(...a.teams.map((t) => t.playerIds.length)),
    ).toBeLessThanOrEqual(1);
  });
  it("excluye impagos, no elegibles y no disponibles", () => {
    const list = players(24);
    list[0].paid = false;
    list[1].eligible = false;
    list[2].available = false;
    expect(
      generateBalancedTeams(list, options).teams.flatMap((t) => t.playerIds),
    ).not.toEqual(expect.arrayContaining(["p0", "p1", "p2"]));
    expect(
      generateBalancedTeams(list, options).teams.flatMap((t) => t.playerIds)
        .length,
    ).toBe(21);
  });
  it("respeta juntos, separados y bloqueos", () => {
    const list = players(28);
    list[0].together = ["p1"];
    list[0].lockedTeam = 0;
    list[2].separate = ["p0"];
    const r = generateBalancedTeams(list, { ...options, teamCount: 4 });
    expect(r.teams[0].playerIds).toEqual(expect.arrayContaining(["p0", "p1"]));
    expect(r.teams[0].playerIds).not.toContain("p2");
  });
  it("rechaza restricciones contradictorias", () => {
    const list = players(14);
    list[0].together = ["p1"];
    list[0].separate = ["p1"];
    expect(() => generateBalancedTeams(list, options)).toThrow(
      /contradictorias/,
    );
  });
  it("advierte evaluaciones sin definir", () => {
    const list = players(14);
    list[0].level = null;
    expect(generateBalancedTeams(list, options).warnings.join(" ")).toMatch(
      /sin evaluar/,
    );
  });
  it("no modifica planteles publicados al sugerir un alta tardía", () => {
    const teams = generateBalancedTeams(players(28), {
      ...options,
      teamCount: 4,
    }).teams;
    const before = structuredClone(teams);
    expect(suggestLateTeam(players(1)[0], teams, 10).length).toBe(4);
    expect(teams).toEqual(before);
  });
  it("falla si no alcanza la cantidad mínima", () =>
    expect(() => generateBalancedTeams(players(13), options)).toThrow(
      /cantidad/,
    ));
});
