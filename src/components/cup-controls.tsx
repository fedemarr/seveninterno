"use client";
import { useState } from "react";
import type { AdminCommand } from "@/lib/commands";
import type { FormatPlan } from "@/lib/engines/tournament";
import { phaseName } from "./tournament-view";
import { Button } from "./ui/button";

export function CupControls({
  plan,
  competitionId,
  busy,
  readOnly,
  inProgress,
  onCommand,
}: {
  plan: FormatPlan;
  competitionId: string;
  busy: boolean;
  readOnly: boolean;
  inProgress: boolean;
  onCommand: (command: AdminCommand, confirmation: string) => void;
}) {
  const [entries, setEntries] = useState<Record<string, 2 | 4 | 8>>({});
  const [start, setStart] = useState("");
  const groups = plan.matches.filter((m) => m.phase === "group");
  const remaining = groups.filter((m) => m.status !== "finished").length;
  const used = plan.settings.manualCups
    ? plan.cups.reduce((sum, c) => sum + c.seeds.length, 0)
    : 0;
  const available =
    plan.groups.reduce((sum, g) => sum + g.teamIds.length, 0) - used;
  const earliest = groups.length
    ? new Date(
        Math.max(
          ...groups.map(
            (m) =>
              Date.parse(m.starts_at) +
              (m.duration + plan.settings.restMinutes) * 60000,
          ),
        ),
      )
        .toLocaleString("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" })
        .replace(" ", "T")
        .slice(0, 16)
    : "";
  const started = plan.matches.some(
    (m) => m.phase !== "group" && m.status !== "scheduled",
  );
  return (
    <section className="admin-card cup-controls">
      <h2>Abrir llaves de las copas</h2>
      <p className="muted">
        La tabla se actualiza con cada resultado. Al terminar los grupos, abrí
        Oro, después Plata y luego Leche. Cada equipo participa en una sola
        copa.
      </p>
      {!plan.settings.manualCups ? (
        <>
          <p>
            Este fixture tiene cruces de copa automáticos. Activá la apertura
            manual para elegir cuartos, semifinales o final directa sin
            regenerar los grupos.
          </p>
          <Button
            disabled={busy || readOnly || started}
            onClick={() =>
              onCommand(
                {
                  type: "cups.prepare",
                  data: { competition_id: competitionId },
                },
                "¿Activar apertura manual? Se conservan los grupos y sus resultados. Se retiran únicamente los cruces de copa que todavía no se jugaron, para abrirlos después con el formato elegido.",
              )
            }
          >
            Activar apertura manual de copas
          </Button>
          {started && (
            <p className="muted">
              Ya hay una copa iniciada: se conservan sus llaves.
            </p>
          )}
        </>
      ) : (
        <>
          <p role="status">
            {remaining
              ? `Faltan ${remaining} partidos de grupos.`
              : "Grupos completos."}{" "}
            {available} equipos disponibles para nuevas copas.
          </p>
          {!inProgress && (
            <p className="muted">
              Para cargar resultados y abrir las copas, el evento debe estar en
              TORNEO EN CURSO.
            </p>
          )}
          <label>
            Inicio de las próximas llaves (hora de Buenos Aires)
            <input
              type="datetime-local"
              value={start || earliest}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <div className="cup-opening-grid">
            {(["gold", "silver", "milk"] as const)
              .filter((p) => plan.settings[p])
              .map((phase, index, enabled) => {
                const cup = plan.cups.find((c) => c.phase === phase);
                const count = entries[phase] ?? (available >= 4 ? 4 : 2);
                const prior = enabled
                  .slice(0, index)
                  .every((p) => plan.cups.some((c) => c.phase === p));
                return (
                  <article key={phase}>
                    <h3>{phaseName(phase)}</h3>
                    {cup ? (
                      <p>
                        Llaves abiertas · {cup.seeds.length} equipos. Los
                        ganadores avanzan al confirmar resultados.
                      </p>
                    ) : (
                      <>
                        <label>
                          Primera ronda
                          <select
                            value={count}
                            onChange={(e) =>
                              setEntries({
                                ...entries,
                                [phase]: Number(e.target.value) as 2 | 4 | 8,
                              })
                            }
                          >
                            <option value={8} disabled={available < 8}>
                              Cuartos de final · 8 equipos
                            </option>
                            <option value={4} disabled={available < 4}>
                              Semifinal directa · 4 equipos
                            </option>
                            <option value={2} disabled={available < 2}>
                              Final directa · 2 equipos
                            </option>
                          </select>
                        </label>
                        <Button
                          disabled={
                            busy ||
                            readOnly ||
                            !inProgress ||
                            remaining > 0 ||
                            !groups.length ||
                            !prior ||
                            available < count ||
                            !(start || earliest)
                          }
                          onClick={() =>
                            onCommand(
                              {
                                type: "cup.open",
                                data: {
                                  competition_id: competitionId,
                                  phase,
                                  entrants: count,
                                  start: new Date(
                                    `${start || earliest}:00-03:00`,
                                  ).toISOString(),
                                },
                              },
                              `¿Abrir ${phaseName(phase)} con ${count} equipos, según la clasificación de grupos? Se guardarán sus enfrentamientos y horarios. Si el fixture está publicado, estas llaves también se publican.`,
                            )
                          }
                        >
                          Abrir{" "}
                          {count === 8
                            ? "cuartos de final"
                            : count === 4
                              ? "semifinales"
                              : "final"}{" "}
                          · {phaseName(phase)}
                        </Button>
                        <small>
                          Esta opción usa {count} equipos; quedan{" "}
                          {Math.max(0, available - count)} para las otras copas.
                        </small>
                        {!prior && (
                          <small>Abrí primero la copa anterior.</small>
                        )}
                        {available < 2 && (
                          <small>
                            No quedan suficientes equipos para otra copa.
                          </small>
                        )}
                      </>
                    )}
                  </article>
                );
              })}
          </div>
        </>
      )}
    </section>
  );
}
