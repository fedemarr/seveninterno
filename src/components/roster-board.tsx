"use client";
import { useEffect, useId, useState, type CSSProperties } from "react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { ArrowRightLeft, GripVertical, LockKeyhole, Plus } from "lucide-react";
import type { AdminSnapshot } from "@/lib/data";
import type { Registration, Team } from "@/lib/domain";
import { Button } from "./ui/button";

export function RosterBoard({
  data,
  teams,
  busy,
  onMove,
  onAdd,
}: {
  data: AdminSnapshot;
  teams: Team[];
  busy: boolean;
  onMove: (playerId: string, teamId: string) => Promise<void>;
  onAdd?: (teamId: string) => void;
}) {
  const id = useId(),
    [active, setActive] = useState<string | null>(null),
    [expanded, setExpanded] = useState(false),
    [moving, setMoving] = useState(false),
    [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(
      null,
    );
  useEffect(() => {
    if (!expanded) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", close);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", close);
    };
  }, [expanded]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 220, tolerance: 8 },
    }),
  );
  const disabled = busy || moving || data.role === "scorer";
  async function move(playerId: string, teamId: string) {
    const current = data.members.find((m) => m.registration_id === playerId);
    if (!current || current.team_id === teamId || disabled) return;
    setMoving(true);
    setFeedback(null);
    try {
      await onMove(playerId, teamId);
      setFeedback({
        text: "Movimiento guardado. El automático va a respetar este equipo.",
        error: false,
      });
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo mover al jugador.",
        error: true,
      });
    } finally {
      setMoving(false);
    }
  }
  const dragged = data.registrations.find((p) => p.id === active);
  return (
    <div className={`roster-board ${expanded ? "roster-board-expanded" : ""}`}>
      <div className="roster-toolbar">
        <strong>{teams.length} equipos · A / B / C</strong>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Volver a la vista normal" : "Ver todos en pantalla"}
        </Button>
      </div>
      <p className="roster-help">
        Arrastrá el nombre de un jugador al equipo de destino. En celular,
        mantenelo apretado y movelo, o usá el botón ↔. El cambio se guarda y
        queda fijado para que el automático lo respete.
      </p>
      {feedback && (
        <p
          className={`roster-feedback ${feedback.error ? "error" : "success"}`}
          role={feedback.error ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}
      <DndContext
        id={id}
        sensors={sensors}
        collisionDetection={rectIntersection}
        onDragStart={(event) => {
          setActive(String(event.active.id));
          setFeedback(null);
        }}
        onDragCancel={() => setActive(null)}
        onDragEnd={(event) => {
          setActive(null);
          if (event.over)
            void move(String(event.active.id), String(event.over.id));
        }}
      >
        <div
          className="teams-grid automatic-team-grid roster-teams-grid"
          style={
            {
              "--roster-columns": Math.min(3, Math.max(1, teams.length)),
              "--roster-rows": Math.max(1, Math.ceil(teams.length / 3)),
            } as CSSProperties
          }
        >
          {teams.map((team) => (
            <TeamDropCard
              key={team.id}
              team={team}
              data={data}
              teams={teams}
              disabled={disabled}
              onMove={move}
              onAdd={onAdd}
            />
          ))}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged && (
            <div className="roster-drag-preview">
              <GripVertical size={18} />
              <strong>
                {dragged.first_name} {dragged.last_name}
              </strong>
              <b className={`level level-${dragged.level ?? "none"}`}>
                {dragged.level ?? "B*"}
              </b>
            </div>
          )}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
function TeamDropCard({
  team,
  data,
  teams,
  disabled,
  onMove,
  onAdd,
}: {
  team: Team;
  data: AdminSnapshot;
  teams: Team[];
  disabled: boolean;
  onMove: (playerId: string, teamId: string) => Promise<void>;
  onAdd?: (teamId: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: team.id, disabled });
  const members = data.members.filter((m) => m.team_id === team.id),
    players = members
      .map((m) => data.registrations.find((p) => p.id === m.registration_id))
      .filter((p) => p !== undefined)
      .sort((a, b) => {
        const order = { A: 0, B: 1, C: 2 };
        return (a.level ? order[a.level] : 3) - (b.level ? order[b.level] : 3);
      });
  return (
    <section
      ref={setNodeRef}
      className={`admin-card automatic-team-card roster-drop-card ${isOver ? "is-over" : ""}`}
      aria-label={`Plantel de ${team.name}`}
    >
      <div className="automatic-team-title">
        <h2>{team.name}</h2>
        <span>{players.length} jugadores</span>
      </div>
      <small className="automatic-team-state">
        {team.published
          ? "Publicado"
          : players.length < 7
            ? `En formación · faltan ${7 - players.length} para completar 7`
            : "Borrador listo"}
      </small>
      <details className="roster-category-summary">
        <summary>Distribución por categoría y nivel</summary>
        <div className="table-scroll">
          <table className="roster-category-table">
            <thead>
              <tr>
                <th>Categoría</th>
                <th>A</th>
                <th>B</th>
                <th>C</th>
                <th>Sin nivel</th>
              </tr>
            </thead>
            <tbody>
              {data.categories
                .filter((c) => players.some((p) => p.category_id === c.id))
                .map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{c.name}</th>
                    {(["A", "B", "C", null] as const).map((level) => (
                      <td key={level ?? "none"}>
                        {
                          players.filter(
                            (p) => p.category_id === c.id && p.level === level,
                          ).length
                        }
                      </td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
      <ul>
        {players.map((player) => (
          <PlayerRow
            key={player.id}
            player={player}
            categoryName={
              data.categories.find((c) => c.id === player.category_id)?.name ??
              ""
            }
            team={team}
            teams={teams}
            locked={Boolean(
              members.find((m) => m.registration_id === player.id)?.locked ||
              player.assignment_locked,
            )}
            disabled={disabled}
            onMove={onMove}
          />
        ))}
      </ul>
      {!players.length && (
        <p className="roster-empty-drop">
          Soltá un jugador acá para incorporarlo.
        </p>
      )}
      {onAdd && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="roster-add-player"
          disabled={disabled}
          onClick={() => onAdd(team.id)}
        >
          <Plus size={16} />
          Agregar jugador a este equipo
        </Button>
      )}
    </section>
  );
}
function PlayerRow({
  player,
  categoryName,
  team,
  teams,
  locked,
  disabled,
  onMove,
}: {
  player: Registration;
  categoryName: string;
  team: Team;
  teams: Team[];
  locked: boolean;
  disabled: boolean;
  onMove: (playerId: string, teamId: string) => Promise<void>;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } =
    useDraggable({ id: player.id, disabled });
  return (
    <li
      ref={setNodeRef}
      className={`roster-player ${isDragging ? "is-dragging" : ""}`}
    >
      <button
        type="button"
        className="roster-drag-handle"
        {...attributes}
        {...listeners}
        aria-label={`Arrastrar a ${player.first_name} ${player.last_name}`}
        disabled={disabled}
      >
        <GripVertical size={18} />
      </button>
      <button
        ref={setActivatorNodeRef}
        type="button"
        className="roster-player-name roster-name-handle"
        {...attributes}
        {...listeners}
        aria-label={`Arrastrar a ${player.first_name} ${player.last_name}`}
        disabled={disabled}
      >
        {player.first_name} {player.last_name}
        <small className="roster-player-category">{categoryName}</small>
        {locked && (
          <small className="roster-fixed">
            <LockKeyhole size={10} />
            Fijado
          </small>
        )}
      </button>
      <b className={`level level-${player.level ?? "none"}`}>
        {player.level ?? "B*"}
      </b>
      <details className="roster-move-menu">
        <summary
          aria-label={`Mover a ${player.first_name} ${player.last_name} a otro equipo`}
        >
          <ArrowRightLeft size={15} />
        </summary>
        <div>
          {teams
            .filter((t) => t.id !== team.id)
            .map((target) => (
              <button
                key={target.id}
                type="button"
                disabled={disabled}
                onClick={() => void onMove(player.id, target.id)}
              >
                {target.name}
              </button>
            ))}
        </div>
      </details>
    </li>
  );
}
