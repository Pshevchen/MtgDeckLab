import { defOf, legalTargets, mentionedTokens, nameOf, typesOf } from "@mdl/engine";
import type { Answer, GameState, Pending } from "@mdl/engine";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { CardImage, CardPicker, hoverProps, ManaText, Rules } from "../../components/cards.tsx";
import { askClaude, viewCard } from "../../lib/store.ts";
import { tokenLabel } from "./dialogs.tsx";
import type { Mentioned } from "./dialogs.tsx";
import { act } from "./useGame.ts";

const send = (answer: Answer) => void act({ type: "answer", answer }, { noForce: true });

/** A panel over the lower middle of the table. It can be folded away to look at the board. */
export function Sheet({ title, children, footer, onClose }: { title: ReactNode; children?: ReactNode; footer?: ReactNode; onClose?: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={typeof title === "string" ? title : "Choice"} className="absolute bottom-2 left-1/2 z-20 flex max-h-[min(78%,620px)] w-[min(820px,96%)] -translate-x-1/2 flex-col rounded-xl border border-gold bg-panel shadow-(--shadow)">
      <header className="flex items-center gap-3 px-4 py-2">
        <h2 className="min-w-0 flex-1 text-lg leading-tight font-bold">{title}</h2>
        <button className="btn btn-quiet btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <><ChevronDown size={16} /> Show board</> : <><ChevronUp size={16} /> Show choices</>}</button>
        {onClose && <button className="btn btn-sm" onClick={onClose}>Close</button>}
      </header>
      {open && children && <div className="min-h-0 overflow-y-auto px-4 pb-3">{children}</div>}
      {open && footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-2">{footer}</footer>}
    </section>
  );
}

export function CardGrid({ s, ids, picked, onClick, onMenu }: { s: GameState; ids: string[]; picked?: string[]; onClick: (id: string, e: React.MouseEvent) => void; onMenu?: (id: string, e: React.MouseEvent) => void }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(100px,1fr))] gap-2 p-1">
      {ids.map((id) => {
        const c = s.cards[id];
        const n = picked?.indexOf(id) ?? -1;
        if (!c) return <button key={id} className={`btn h-12 ${n >= 0 ? "border-gold" : ""}`} aria-pressed={n >= 0} onClick={(e) => onClick(id, e)}>{nameOf(s, id)}</button>;
        const def = defOf(s, c);
        return (
          <button
            key={id} className={`card w-full cursor-pointer ${n >= 0 ? "ring-4 ring-gold" : ""}`} aria-label={nameOf(s, id)} aria-pressed={picked ? n >= 0 : undefined} onClick={(e) => onClick(id, e)}
            onContextMenu={(e) => { e.preventDefault(); if (onMenu) onMenu(id, e); else viewCard(def, c.face); }} {...hoverProps(def, c.face)}
          >
            <CardImage def={def} face={c.face} />
            {n >= 0 && (picked?.length ?? 0) > 1 && <span className="badge top-1 left-1">{n + 1}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Things the player can do by hand while a card waits. */
export interface HandTools { token: (start?: Mentioned) => void; counters: () => void; stats: () => void; life: () => void; draw: () => void; search: () => void }

export function PendingPanel({ s, p, tools }: { s: GameState; p: Pending; tools: HandTools }) {
  switch (p.kind) {
    case "cards": case "legend": case "host": case "handSize": return <Pick key={p.title + p.from.length} s={s} p={p} />;
    case "arrange": return <Arrange key={p.cards.join()} s={s} title={p.title} cards={p.cards} allow={p.allow} onDone={send} />;
    case "yesno": return <Sheet title={p.title} footer={<><button className="btn" onClick={() => send({ yes: false })}>No</button><button className="btn btn-primary" autoFocus onClick={() => send({ yes: true })}>Yes</button></>} />;
    case "commander": return <Sheet title={p.title} footer={<><button className="btn" onClick={() => send({ yes: false })}>Leave it there</button><button className="btn btn-primary" autoFocus onClick={() => send({ yes: true })}>Command zone</button></>} />;
    case "option": return <Options key={p.title} title={p.title} options={p.options} min={p.min} max={p.max} />;
    case "modes": return <Options key={p.stackId} title={`${p.title}: choose ${p.min === p.max ? p.min : `${p.min} to ${p.max}`}`} options={p.options} min={p.min} max={p.max} />;
    case "name": return <NameCard title={p.title} s={s} />;
    case "creatureType": return <CreatureType title={p.title} s={s} />;
    case "manual": return (
      <Sheet
        title={`${p.title}: do this by hand`}
        footer={<><button className="btn" onClick={() => askClaude(`Help me resolve ${p.title}. Suggest the moves for the current board.`)}>Ask Claude to do it</button><button className="btn btn-primary" onClick={() => send({})}>Done</button></>}
      >
        <Rules text={p.text.replaceAll("~", p.title)} />
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Do it by hand">
          {mentionedTokens(p.text).map((m) => <button key={tokenLabel(m)} className="btn border-gold" onClick={() => tools.token(m)}>Create {tokenLabel(m)}…</button>)}
          <button className="btn" onClick={() => tools.token()}>{mentionedTokens(p.text).length ? "Other token…" : "Create a token…"}</button>
          <button className="btn" onClick={tools.counters}>Counters…</button>
          <button className="btn" onClick={tools.stats}>Power or keywords…</button>
          <button className="btn" onClick={tools.life}>Life…</button>
          <button className="btn" onClick={tools.draw}>Draw…</button>
          <button className="btn" onClick={tools.search}>Search library</button>
        </div>
        <p className="mt-2 text-muted">You can also drag, tap and right-click cards. Press Done when the card's text has happened.</p>
      </Sheet>
    );
    case "targets": return <GraveyardTargets s={s} p={p} />;
  }
}

function Pick({ s, p }: { s: GameState; p: Extract<Pending, { kind: "cards" | "legend" | "host" | "handSize" }> }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const inLibrary = p.from.some((id) => s.cards[id]?.zone === "library");
  // Sorted by name when searching the library, so the list says nothing about the order.
  const sorted = inLibrary ? [...p.from].sort((a, b) => nameOf(s, a).localeCompare(nameOf(s, b))) : p.from;
  // More copies of a basic than could be chosen are just clutter.
  const seen = new Map<string, number>();
  const ids = sorted.filter((id) => {
    if (!nameOf(s, id).toLowerCase().includes(filter.toLowerCase())) return false;
    if (!inLibrary) return true;
    const key = s.cards[id]!.def;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n <= p.max;
  });
  const toggle = (id: string) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : p.max === 1 ? [id] : l.length < p.max ? [...l, id] : l));
  const ok = picked.length >= p.min && picked.length <= p.max;
  return (
    <Sheet title={p.title} footer={<><span className="mr-auto text-muted">{picked.length} of {p.max} chosen</span>{p.min === 0 && !picked.length ? <button className="btn" onClick={() => send({ ids: [] })}>Choose none</button> : <button className="btn btn-primary" disabled={!ok} onClick={() => send({ ids: picked })}>Confirm</button>}</>}>
      {p.from.length > 12 && <input className="input mb-2" aria-label="Filter by name" placeholder="Filter by name" autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <CardGrid s={s} ids={ids} picked={picked} onClick={toggle} />
    </Sheet>
  );
}

function Options({ title, options, min, max }: { title: string; options: string[]; min: number; max: number }) {
  const [picked, setPicked] = useState<number[]>([]);
  if (min === 1 && max === 1) {
    return <Sheet title={title}><div className="flex flex-wrap gap-2 pb-1">{options.map((o, i) => <button key={i} className="btn h-auto min-h-10 py-2 text-left whitespace-normal" onClick={() => send({ options: [i] })}><span><ManaText text={o} /></span></button>)}</div></Sheet>;
  }
  return (
    <Sheet title={title} footer={<button className="btn btn-primary" disabled={picked.length < min || picked.length > max} onClick={() => send({ options: picked })}>Confirm</button>}>
      <div className="space-y-2">
        {options.map((o, i) => (
          <label key={i} className="flex cursor-pointer items-start gap-2 rounded-md p-1 hover:bg-raised">
            <input type="checkbox" className="mt-1" checked={picked.includes(i)} onChange={() => setPicked((l) => (l.includes(i) ? l.filter((x) => x !== i) : [...l, i]))} /><span><ManaText text={o} /></span>
          </label>
        ))}
      </div>
    </Sheet>
  );
}

function NameCard({ title, s }: { title: string; s: GameState }) {
  const [name, setName] = useState("");
  const inDeck = Object.values(s.defs).some((d) => d.name === name);
  return (
    <Sheet title={title} footer={<button className="btn btn-primary" disabled={!name} onClick={() => send({ name })}>{name ? `Name ${name}` : "Name a card"}</button>}>
      <div className="min-h-72">
        <CardPicker label="Card to name" autoFocus onPick={(c) => setName(c.def.name)} />
        {name && <p className="mt-2">{name}{inDeck ? " is in this game's cards." : " is not in this game's cards."}</p>}
      </div>
    </Sheet>
  );
}

function CreatureType({ title, s }: { title: string; s: GameState }) {
  const counts = new Map<string, number>();
  for (const c of Object.values(s.cards)) {
    if (c.owner !== "p0") continue;
    const info = typesOf(s, { ...c, faceDown: false });
    if (info.types.includes("creature")) for (const t of info.subtypes) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const common = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t]) => t[0]!.toUpperCase() + t.slice(1));
  const [v, setV] = useState("");
  return (
    <Sheet title={title}>
      <div className="flex flex-wrap gap-2">{common.map((t) => <button key={t} className="btn" onClick={() => send({ name: t })}>{t}</button>)}</div>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (v.trim()) send({ name: v.trim() }); }}><input className="input" aria-label="Another type" placeholder="Another type" value={v} onChange={(e) => setV(e.target.value)} /><button className="btn" disabled={!v.trim()}>Choose</button></form>
    </Sheet>
  );
}

/** Scry, surveil, and looking at the top of the library: send each card somewhere and put the rest in order. */
export function Arrange({ s, title, cards, allow, onDone, onClose }: { s: GameState; title: string; cards: string[]; allow: ("top" | "bottom" | "graveyard")[]; onDone: (a: { top: string[]; bottom: string[]; graveyard: string[] }) => void; onClose?: () => void }) {
  const [place, setPlace] = useState({ top: cards, bottom: [] as string[], graveyard: [] as string[] });
  const send_ = (id: string, to: keyof typeof place) => setPlace((p) => {
    const next = { top: p.top.filter((x) => x !== id), bottom: p.bottom.filter((x) => x !== id), graveyard: p.graveyard.filter((x) => x !== id) };
    next[to] = [...next[to], id];
    return next;
  });
  const shift = (id: string, by: number) => setPlace((p) => {
    const l = [...p.top];
    const i = l.indexOf(id);
    if (i + by < 0 || i + by >= l.length) return p;
    [l[i], l[i + by]] = [l[i + by]!, l[i]!];
    return { ...p, top: l };
  });
  const names = { top: "Top of library (drawn first on the left)", bottom: "Bottom of library", graveyard: "Graveyard" };
  const short = { top: "Top", bottom: "Bottom", graveyard: "Graveyard" };
  return (
    <Sheet title={title} {...(onClose ? { onClose } : {})} footer={<button className="btn btn-primary" onClick={() => onDone(place)}>Done</button>}>
      {allow.map((zone) => (
        <section key={zone} className="mb-3">
          <h3 className="mb-1 text-muted">{names[zone]}</h3>
          <div className="flex min-h-10 flex-wrap gap-2">
            {!place[zone].length && <span className="text-muted">None</span>}
            {place[zone].map((id) => {
              const c = s.cards[id]!;
              return (
                <div key={id} className="w-28">
                  <button className="card w-full cursor-pointer" aria-label={`View ${nameOf(s, id)}`} onClick={() => viewCard(defOf(s, c))} {...hoverProps(defOf(s, c))}><CardImage def={defOf(s, c)} /></button>
                  <div className="mt-1 flex flex-wrap justify-center gap-1">
                    {zone === "top" && place.top.length > 1 && <><button className="btn btn-sm btn-icon" aria-label="Earlier" onClick={() => shift(id, -1)}><ArrowLeft size={14} /></button><button className="btn btn-sm btn-icon" aria-label="Later" onClick={() => shift(id, 1)}><ArrowRight size={14} /></button></>}
                    {allow.filter((z) => z !== zone).map((z) => <button key={z} className="btn btn-sm" onClick={() => send_(id, z)}>{short[z]}</button>)}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </Sheet>
  );
}

/** Graveyard targets can't be clicked on the board, so they get a panel. Other targets are picked on the table itself. */
function GraveyardTargets({ s, p }: { s: GameState; p: Extract<Pending, { kind: "targets" }> }) {
  const item = s.stack.find((i) => i.id === p.stackId);
  const [picked, setPicked] = useState<string[]>([]);
  if (!item || p.specs.some((x) => x.kind !== "graveyard")) return null;
  const ids = [...new Set(p.specs.flatMap((x) => legalTargets(s, x, item.controller, item.cardId)))];
  const required = p.specs.filter((x) => !x.optional).length;
  return (
    <Sheet title={`${p.title}: choose ${p.specs[0]!.text}`} footer={<button className="btn btn-primary" disabled={picked.length < required} onClick={() => send({ targets: p.specs.map((_, i) => picked[i] ?? null) })}>{picked.length ? "Confirm" : "Choose none"}</button>}>
      <CardGrid s={s} ids={ids} picked={picked} onClick={(id) => setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : p.specs.length === 1 ? [id] : l.length < p.specs.length ? [...l, id] : l))} />
    </Sheet>
  );
}
