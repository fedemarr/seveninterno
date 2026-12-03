import { describe, it, expect } from "vitest";
import {
  matchesPayment,
  registrationStats,
} from "../src/lib/registration-stats";
import type { PaymentState } from "../src/lib/domain";

const player = (
  category_id: string,
  payment_status: PaymentState,
  active = true,
) => ({ category_id, payment_status, active });
describe("Registration statistics", () => {
  it("counts every active payment status once and excludes withdrawals", () => {
    const players = [
      player("m14", "PAGO_CONFIRMADO"),
      player("m14", "PENDIENTE_PAGO"),
      player("m15", "PAGO_EN_REVISION"),
      player("m15", "PAGO_RECHAZADO"),
      player("m15", "PAGO_CONFIRMADO", false),
    ];
    const stats = registrationStats(players, [
      { id: "m14", name: "M14" },
      { id: "m15", name: "M15" },
      { id: "m16", name: "M16" },
    ]);
    expect(stats).toMatchObject({ total: 4, paid: 1, unpaid: 3, inactive: 1 });
    expect(stats.categories.map((c) => [c.total, c.paid, c.unpaid])).toEqual([
      [2, 1, 1],
      [2, 0, 2],
      [0, 0, 0],
    ]);
    expect(
      players.filter(
        (p) => p.active && matchesPayment(p.payment_status, "SIN_CONFIRMAR"),
      ),
    ).toHaveLength(stats.unpaid);
  });
  it("combines the category and exact payment filters", () => {
    const players = [
      player("m14", "PAGO_CONFIRMADO"),
      player("m15", "PAGO_CONFIRMADO"),
      player("m14", "PAGO_EN_REVISION"),
    ];
    expect(
      players.filter(
        (p) =>
          p.category_id === "m14" &&
          matchesPayment(p.payment_status, "PAGO_CONFIRMADO"),
      ),
    ).toHaveLength(1);
    expect(matchesPayment("PAGO_CONFIRMADO", "SIN_CONFIRMAR")).toBe(false);
    expect(matchesPayment("PAGO_EN_REVISION", "PAGO_EN_REVISION")).toBe(true);
    expect(matchesPayment("PAGO_RECHAZADO", "")).toBe(true);
  });
});
