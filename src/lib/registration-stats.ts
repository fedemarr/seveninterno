import type { Category, Registration } from "./domain";

export function matchesPayment(status: string, filter: string) {
  return (
    !filter ||
    (filter === "SIN_CONFIRMAR"
      ? status !== "PAGO_CONFIRMADO"
      : status === filter)
  );
}

export function registrationStats(
  players: Pick<Registration, "active" | "category_id" | "payment_status">[],
  categories: Pick<Category, "id" | "name">[],
) {
  const active = players.filter((p) => p.active);
  const counts = (rows: typeof active) => {
    const paid = rows.filter(
      (p) => p.payment_status === "PAGO_CONFIRMADO",
    ).length;
    return { total: rows.length, paid, unpaid: rows.length - paid };
  };
  return {
    ...counts(active),
    inactive: players.length - active.length,
    categories: categories.map((c) => ({
      ...c,
      ...counts(active.filter((p) => p.category_id === c.id)),
    })),
  };
}
