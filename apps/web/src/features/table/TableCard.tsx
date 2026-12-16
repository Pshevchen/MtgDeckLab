import { chars, defOf, faceOf, isType, nameOf, onPermanent } from "@mdl/engine";
import type { Card, GameState } from "@mdl/engine";
import type { ReactNode } from "react";
import { CardImage, hoverProps } from "../../components/cards.tsx";

/** What the table needs to know about clicks, highlights and drags. Provided by TablePage. */
export interface TableApi {
  s: GameState;
  click: (id: string, e: React.MouseEvent) => void;
  menu: (id: string, e: React.MouseEvent) => void;
  drop: (id: string, to: DropTarget, e: React.DragEvent) => void;
  /** "choice": may be picked now. "picked": already picked. "playable": can be played. */
  mark: (id: string) => "choice" | "picked" | "playable" | null;
}
export type DropTarget = { zone: "battlefield" | "hand" | "graveyard" | "exile" | "command" | "library" | "stack"; player: string } | { before: string };

let dragging: string | null = null;
export const draggedCard = () => dragging;

export function TableCard({ t, c, width, children }: { t: TableApi; c: Card; width?: string; children?: ReactNode }) {
  const { s } = t;
  const def = defOf(s, c);
  const field = c.zone === "battlefield";
  const look = field ? chars(s, c) : null;
  const face = faceOf(s, c);
  const mark = t.mark(c.id);
  const counters = Object.entries(c.counters).filter(([, n]) => n);
  const changed = look && look.power !== null && (String(look.power) !== face.power || String(look.toughness) !== face.toughness || c.damage > 0);
  // Curses and the like sit in their controller's row, so say what they are on.
  const on = field && c.attachedTo && !onPermanent(s, c) ? nameOf(s, c.attachedTo) : null;
  const label = [
    look?.name ?? face.name, look?.power != null ? `${look.power}/${look.toughness}` : "", c.tapped ? "tapped" : "", ...counters.map(([k, n]) => `${n} ${k}`), c.attacking ? "attacking" : "", on ? `on ${on}` : "",
  ].filter(Boolean).join(", ");
  return (
    <div
      role="button" tabIndex={0} aria-label={label} data-card={c.id} data-name={face.name}
      className={`card table-card ${c.tapped ? "is-tapped" : ""} ${mark ? `is-${mark}` : ""}`} style={width ? { width } : undefined}
      draggable
      onDragStart={(e) => { dragging = c.id; e.dataTransfer.setData("text/plain", c.id); e.dataTransfer.effectAllowed = "move"; }}
      onDragEnd={() => { dragging = null; }}
      onDragOver={(e) => { if (dragging && dragging !== c.id) e.preventDefault(); }}
      onDrop={(e) => {
        const id = dragging;
        // Dropping a card from the same place reorders; anything else falls through to the zone behind.
        if (!id || id === c.id || s.cards[id]?.zone !== c.zone || s.cards[id]?.controller !== c.controller) return;
        e.preventDefault();
        e.stopPropagation();
        t.drop(id, { before: c.id }, e);
      }}
      onClick={(e) => t.click(c.id, e)} onContextMenu={(e) => { e.preventDefault(); t.menu(c.id, e); }}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); t.click(c.id, e as unknown as React.MouseEvent); } }}
      {...hoverProps(def, c.faceDown ? 0 : c.face)}
    >
      <CardImage def={def} face={c.face} faceDown={c.faceDown} />
      {counters.length > 0 && (
        <span className="absolute top-[14%] left-0.5 z-2 flex flex-col items-start gap-0.5">
          {counters.map(([k, n]) => <span key={k} className="badge static!" title={`${n} ${k}`}>{k === "loyalty" ? n : `${n} ${k}`}</span>)}
        </span>
      )}
      {changed && <span className={`badge right-0.5 bottom-0.5 ${c.damage ? "text-bad" : "text-gold"}`}>{look.power}/{(look.toughness ?? 0) - c.damage}</span>}
      {c.attacking && <span className="badge top-0.5 right-0.5 bg-[#7c2d22]!">Attacks</span>}
      {c.blocking && <span className="badge top-0.5 right-0.5">Blocks</span>}
      {field && c.sick && look?.info.types.includes("creature") && !look.keywords.includes("haste") && c.controller === "p0" && <span className="badge bottom-0.5 left-0.5 font-medium text-muted" title="Can't attack or tap for abilities until your next turn">New</span>}
      {on && <span className="badge inset-x-1 bottom-[20%] truncate text-center font-medium" title={`Attached to ${on}`}>On {on}</span>}
      {(c.note || c.chosenType) && <span className="badge inset-x-1 top-[44%] truncate text-center font-medium">{c.note || c.chosenType}</span>}
      {children}
    </div>
  );
}

/** A permanent with whatever is attached to it peeking out above. Tapped cards need more width. */
export function Permanent({ t, c, attached, style }: { t: TableApi; c: Card; attached: Card[]; style?: React.CSSProperties }) {
  const lift = attached.length * 18;
  return (
    <div className="relative flex flex-none items-end justify-center" style={{ width: c.tapped ? "calc(var(--card-w) * 1.4)" : "var(--card-w)", height: `calc(var(--card-w) * 1.4 + ${lift}px)`, ...style }}>
      {attached.map((a, i) => <div key={a.id} className="absolute" style={{ top: i * 18, left: c.tapped ? "calc(var(--card-w) * 0.2)" : 0 }}><TableCard t={t} c={a} /></div>)}
      <div className="relative"><TableCard t={t} c={c} /></div>
    </div>
  );
}

/** One row of the battlefield. Identical cards in the same state are stacked so big boards fit. */
export function Row({ t, ids, label }: { t: TableApi; ids: string[]; label: string }) {
  const { s } = t;
  const groups: Card[][] = [];
  const index = new Map<string, Card[]>();
  for (const id of ids) {
    const c = s.cards[id]!;
    const plain = !Object.values(c.counters).some(Boolean) && !s.battlefield.some((x) => s.cards[x]!.attachedTo === id) && !c.attacking && !c.blocking && !c.note && !c.mods.length && !c.faceDown && !c.attachedTo;
    const key = `${c.def}:${c.face}:${c.tapped}:${c.sick && isType(s, c, "creature")}:${c.chosenType ?? ""}`;
    const g = plain ? index.get(key) : undefined;
    if (g && g.length < 12) g.push(c);
    else {
      const fresh = [c];
      groups.push(fresh);
      if (plain) index.set(key, fresh);
    }
  }
  return (
    <div className="flex min-h-[calc(var(--card-w)*0.5)] flex-wrap items-end justify-center gap-x-2.5 gap-y-1.5" aria-label={label} role="group">
      {groups.map((g) => (
        <div key={g[0]!.id} className="flex flex-none">
          {g.map((c, i) => (
            <Permanent key={c.id} t={t} c={c} attached={s.battlefield.map((x) => s.cards[x]!).filter((x) => x.attachedTo === c.id)} style={i ? { marginLeft: `calc(var(--card-w) * ${c.tapped ? -1.16 : -0.78})` } : undefined} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Anything cards can be dropped on. */
export function DropZone({ t, to, className = "", children, ...rest }: { t: TableApi; to: DropTarget; className?: string; children?: ReactNode } & Omit<React.HTMLAttributes<HTMLDivElement>, "onDrop">) {
  return (
    <div
      {...rest} className={className}
      onDragOver={(e) => { if (dragging) { e.preventDefault(); e.currentTarget.classList.add("drop-on"); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.classList.remove("drop-on"); }}
      onDrop={(e) => {
        e.currentTarget.classList.remove("drop-on");
        if (!dragging) return;
        e.preventDefault();
        t.drop(dragging, to, e);
      }}
    >
      {children}
    </div>
  );
}
