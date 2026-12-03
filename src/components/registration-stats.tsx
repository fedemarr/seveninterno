import type { Category, Registration } from "@/lib/domain";
import { registrationStats } from "@/lib/registration-stats";

export function RegistrationStats({
  players,
  categories,
  category,
  status,
  onFilter,
}: {
  players: Registration[];
  categories: Category[];
  category: string;
  status: string;
  onFilter: (category: string, status: string) => void;
}) {
  const stats = registrationStats(players, categories);
  const metrics = [
    { label: "Anotados", value: stats.total, filter: "" },
    {
      label: "Pagos confirmados",
      value: stats.paid,
      filter: "PAGO_CONFIRMADO",
    },
    {
      label: "Sin pago confirmado",
      value: stats.unpaid,
      filter: "SIN_CONFIRMAR",
    },
  ];
  return (
    <section
      className="admin-card registration-stats"
      aria-labelledby="registration-stats-title"
    >
      <h2 id="registration-stats-title">Inscripciones por categoría</h2>
      <p className="muted">
        Resumen de inscripciones activas. Tocá una cantidad para filtrar la
        lista.
      </p>
      <div className="registration-stat-totals">
        {metrics.map((m) => (
          <button
            key={m.label}
            type="button"
            onClick={() => onFilter("", m.filter)}
            aria-pressed={!category && status === m.filter}
          >
            <span>{m.label}</span>
            <strong>{m.value}</strong>
          </button>
        ))}
      </div>
      <div className="table-scroll">
        <table className="admin-table registration-stat-table">
          <thead>
            <tr>
              <th scope="col">Categoría</th>
              <th scope="col">Anotados</th>
              <th scope="col">Pagados</th>
              <th scope="col">Sin confirmar</th>
            </tr>
          </thead>
          <tbody>
            {stats.categories.map((c) => (
              <tr
                key={c.id}
                className={category === c.id ? "selected" : undefined}
              >
                <th scope="row">
                  <button type="button" onClick={() => onFilter(c.id, "")}>
                    {c.name}
                  </button>
                </th>
                {[
                  { value: c.total, filter: "", label: "anotados" },
                  {
                    value: c.paid,
                    filter: "PAGO_CONFIRMADO",
                    label: "con pago confirmado",
                  },
                  {
                    value: c.unpaid,
                    filter: "SIN_CONFIRMAR",
                    label: "sin pago confirmado",
                  },
                ].map((m) => (
                  <td key={m.label}>
                    <button
                      type="button"
                      onClick={() => onFilter(c.id, m.filter)}
                      aria-label={`Ver ${c.name}: ${m.value} ${m.label}`}
                      aria-pressed={category === c.id && status === m.filter}
                    >
                      {m.value}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="admin-footnote">
        Sin confirmar incluye pendientes, en revisión y rechazados.{" "}
        {stats.inactive} bajas excluidas del resumen.
      </p>
    </section>
  );
}
