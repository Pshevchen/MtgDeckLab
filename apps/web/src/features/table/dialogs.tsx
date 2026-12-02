import { defOf, nameOf, tokenDef } from "@mdl/engine";
import type { CardDef, Color, GameState, Player, PlayOption } from "@mdl/engine";
import { useState } from "react";
import { CardImage, CardPicker, Mana, ManaText } from "../../components/cards.tsx";
import { Dialog, Field, Segmented } from "../../components/ui.tsx";
import type { CardInfo } from "../../lib/api.ts";
import { CardGrid } from "./PendingPanel.tsx";
import { act, swap } from "./useGame.ts";

/** X and the cards used to pay a cost. */
export function CostDialog({ s, option, onConfirm, onClose }: { s: GameState; option: PlayOption; onConfirm: (x: number, ids: string[]) => void; onClose: () => void }) {
  const [x, setX] = useState(option.maxX);
  const [ids, setIds] = useState<string[]>([]);
  const ready = option.picks.every((p) => ids.filter((id) => p.from.includes(id)).length === p.n);
  return (
    <Dialog title={nameOf(s, option.id)} onClose={onClose} width={option.picks.length ? 720 : 420} footer={<button className="btn btn-primary" disabled={!ready} onClick={() => { onClose(); onConfirm(x, ids); }}>Confirm</button>}>
      <p className="mb-4"><ManaText text={option.label} /></p>
      {option.x && <Field label="Value of X" hint={`You can pay for up to ${option.maxX}.`}><input className="input w-28" type="number" autoFocus min={0} value={x} onChange={(e) => setX(Math.max(0, Math.floor(Number(e.target.value) || 0)))} /></Field>}
      {option.picks.map((p, i) => (
        <section key={i} className="mt-3">
          <h3 className="mb-1 font-bold">Choose {p.n} to {p.kind}</h3>
          <CardGrid s={s} ids={p.from} picked={ids.filter((id) => p.from.includes(id))} onClick={(id) => setIds((l) => {
            if (l.includes(id)) return l.filter((z) => z !== id);
            const others = l.filter((z) => !p.from.includes(z));
            const mine = l.filter((z) => p.from.includes(z));
            return [...others, ...(p.n === 1 ? [id] : mine.length < p.n ? [...mine, id] : mine)];
          })} />
        </section>
      ))}
    </Dialog>
  );
}

export function SwapDialog({ s, id, deckName, onClose }: { s: GameState; id: string; deckName: string | null; onClose: () => void }) {
  const c = s.cards[id]!;
  const [next, setNext] = useState<CardInfo | null>(null);
  const canSave = !!deckName && !c.isToken && c.owner === "p0";
  const [save, setSave] = useState<"game" | "deck">("game");
  const before = defOf(s, c);
  return (
    <Dialog title={`Swap ${before.name}`} onClose={onClose} width={560} footer={<button className="btn btn-primary" disabled={!next} onClick={() => { onClose(); void swap(id, next!.def.id, save === "deck"); }}>Swap card</button>}>
      <div className="min-h-80 space-y-4">
        <CardPicker label="Card to swap in" autoFocus placeholder="Card to swap in" onPick={setNext} />
        {next && <div className="flex items-center justify-center gap-5"><div className="card w-40"><CardImage def={before} /></div><span className="text-muted">becomes</span><div className="card w-40"><CardImage def={next.def} /></div></div>}
        {canSave ? (
          <div><span className="label">Keep this change</span><Segmented label="Keep this change" value={save} onChange={setSave} options={[{ value: "game", label: "This game only" }, { value: "deck", label: `Also save to ${deckName}` }]} /></div>
        ) : <p className="text-muted">This changes the current game only.</p>}
      </div>
    </Dialog>
  );
}

const simple = (name: string, text: string): CardDef => tokenDef({ name, colors: [], types: `Token Artifact — ${name}`, keywords: [], text });
const QUICK: CardDef[] = [
  simple("Treasure", "{T}, Sacrifice this token: Add one mana of any color."), simple("Food", "{2}, {T}, Sacrifice this token: You gain 3 life."), simple("Clue", "{2}, Sacrifice this token: Draw a card."), simple("Blood", "{1}, {T}, Discard a card, Sacrifice this token: Draw a card."),
];

export function TokenDialog({ player, onClose }: { player: Player; onClose: () => void }) {
  const [def, setDef] = useState<CardDef | null>(null);
  const [n, setN] = useState(1);
  const [custom, setCustom] = useState({ name: "", power: "1", toughness: "1", colors: [] as Color[] });
  const ready = def ?? (custom.name.trim() ? tokenDef({ name: custom.name.trim(), power: Number(custom.power) || 0, toughness: Number(custom.toughness) || 0, colors: custom.colors, types: `Token Creature — ${custom.name.trim()}`, keywords: [] }) : null);
  return (
    <Dialog title={`Create a token for ${player.name}`} onClose={onClose} width={520} footer={<button className="btn btn-primary" disabled={!ready} onClick={() => { onClose(); void act({ type: "createToken", def: ready!, n, player: player.id }); }}>Create {n > 1 ? `${n} ` : ""}{ready?.name ?? "token"}</button>}>
      <div className="min-h-72 space-y-5">
        <div className="flex flex-wrap gap-2">{QUICK.map((q) => <button key={q.id} className={`btn ${def?.id === q.id ? "border-gold" : ""}`} aria-pressed={def?.id === q.id} onClick={() => setDef(q)}>{q.name}</button>)}</div>
        <CardPicker label="Find a printed token" placeholder="Find a printed token" tokens onPick={(c) => setDef({ ...c.def, isToken: true })} />
        {def ? <p>Chosen: {def.name} <button className="underline" onClick={() => setDef(null)}>Make a custom one instead</button></p> : (
          <div className="grid grid-cols-[1fr_80px_80px] gap-3">
            <Field label="Custom creature"><input className="input" maxLength={60} value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} placeholder="Goblin" /></Field>
            <Field label="Power"><input className="input" type="number" value={custom.power} onChange={(e) => setCustom({ ...custom, power: e.target.value })} /></Field>
            <Field label="Toughness"><input className="input" type="number" value={custom.toughness} onChange={(e) => setCustom({ ...custom, toughness: e.target.value })} /></Field>
            <div className="col-span-3 flex gap-1">
              {(["W", "U", "B", "R", "G"] as Color[]).map((c) => <button key={c} className={`btn btn-icon ${custom.colors.includes(c) ? "border-gold" : ""}`} aria-pressed={custom.colors.includes(c)} aria-label={`Colour ${c}`} onClick={() => setCustom({ ...custom, colors: custom.colors.includes(c) ? custom.colors.filter((x) => x !== c) : [...custom.colors, c] })}><Mana symbol={c} /></button>)}
            </div>
          </div>
        )}
        <Field label="How many"><input className="input w-24" type="number" min={1} max={100} value={n} onChange={(e) => setN(Math.max(1, Math.min(100, Math.floor(Number(e.target.value) || 1))))} /></Field>
      </div>
    </Dialog>
  );
}

/** Puts any card into the game, mostly to give a dummy something to remove or block with. */
export function AddCardDialog({ player, onClose }: { player: Player; onClose: () => void }) {
  const [zone, setZone] = useState<"battlefield" | "hand" | "graveyard" | "library">("battlefield");
  const [c, setC] = useState<CardInfo | null>(null);
  return (
    <Dialog title={`Add a card for ${player.name}`} onClose={onClose} width={480} footer={<button className="btn btn-primary" disabled={!c} onClick={() => { onClose(); void act({ type: "addCard", def: c!.def, zone, player: player.id }); }}>Add {c?.def.name ?? "card"}</button>}>
      <div className="min-h-80 space-y-4">
        <CardPicker label="Card to add" autoFocus onPick={setC} />
        {!player.isDummy && <Segmented label="Where" value={zone} onChange={setZone} options={[{ value: "battlefield", label: "Battlefield" }, { value: "hand", label: "Hand" }, { value: "graveyard", label: "Graveyard" }, { value: "library", label: "Top of library" }]} />}
        {c && <div className="card mx-auto w-44"><CardImage def={c.def} /></div>}
      </div>
    </Dialog>
  );
}

export function NumberDialog({ title, label, start, action, onSave, onClose }: { title: string; label: string; start: number; action: string; onSave: (n: number) => void; onClose: () => void }) {
  const [v, setV] = useState(String(start));
  const save = () => { onClose(); onSave(Math.floor(Number(v) || 0)); };
  return (
    <Dialog title={title} onClose={onClose} width={340} footer={<button className="btn btn-primary" onClick={save}>{action}</button>}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}><Field label={label}><input className="input w-32" type="number" autoFocus value={v} onFocus={(e) => e.target.select()} onChange={(e) => setV(e.target.value)} /></Field></form>
    </Dialog>
  );
}

export function CounterDialog({ s, id, onClose }: { s: GameState; id: string; onClose: () => void }) {
  const [kind, setKind] = useState("+1/+1");
  const [n, setN] = useState("1");
  const has = Object.entries(s.cards[id]?.counters ?? {}).filter(([, k]) => k);
  return (
    <Dialog title={`Counters on ${nameOf(s, id)}`} onClose={onClose} width={420} footer={<button className="btn btn-primary" disabled={!kind.trim() || !Number(n)} onClick={() => { onClose(); void act({ type: "counter", id, kind: kind.trim().toLowerCase(), delta: Math.trunc(Number(n)) }); }}>Apply</button>}>
      <p className="mb-3 text-muted">{has.length ? `Now: ${has.map(([k, v]) => `${v} ${k}`).join(", ")}.` : "No counters yet."} Use a negative number to remove.</p>
      <div className="flex gap-3">
        <div className="flex-1"><Field label="Kind"><input className="input" list="counters" value={kind} onChange={(e) => setKind(e.target.value)} /></Field></div>
        <div className="w-24"><Field label="Change"><input className="input" type="number" value={n} onChange={(e) => setN(e.target.value)} /></Field></div>
      </div>
      <datalist id="counters">{["+1/+1", "-1/-1", "loyalty", "charge", "lore", "time", "shield", "stun", "oil"].map((k) => <option key={k} value={k} />)}</datalist>
    </Dialog>
  );
}

export function StatsDialog({ s, id, onClose }: { s: GameState; id: string; onClose: () => void }) {
  const [p, setP] = useState("0");
  const [t, setT] = useState("0");
  const [kw, setKw] = useState("");
  const [eot, setEot] = useState(true);
  return (
    <Dialog
      title={`Change ${nameOf(s, id)}`} onClose={onClose} width={420}
      footer={<><button className="btn mr-auto" onClick={() => { onClose(); void act({ type: "clearModifiers", id }, { force: true }); }}>Clear changes</button><button className="btn btn-primary" onClick={() => { onClose(); void act({ type: "modify", id, power: Math.trunc(Number(p) || 0), toughness: Math.trunc(Number(t) || 0), keywords: kw.split(",").map((k) => k.trim()).filter(Boolean), untilEndOfTurn: eot }, { force: true }); }}>Apply</button></>}
    >
      <div className="space-y-4">
        <div className="flex gap-3"><Field label="Power +/-"><input className="input w-28" type="number" autoFocus value={p} onChange={(e) => setP(e.target.value)} /></Field><Field label="Toughness +/-"><input className="input w-28" type="number" value={t} onChange={(e) => setT(e.target.value)} /></Field></div>
        <Field label="Keywords to add" hint="Separate with commas, for example flying, haste."><input className="input" value={kw} onChange={(e) => setKw(e.target.value)} /></Field>
        <label className="flex items-center gap-2"><input type="checkbox" checked={eot} onChange={(e) => setEot(e.target.checked)} /> Until end of turn</label>
      </div>
    </Dialog>
  );
}

export function KeysDialog({ onClose }: { onClose: () => void }) {
  const keys: [string, string][] = [["Space", "Resolve, or go to the next step"], ["N", "Next turn"], ["D", "Draw a card"], ["T", "Tap or untap the card under the pointer"], ["V", "Read the card under the pointer"], ["U", "Untap all"], ["S", "Shuffle"], ["Ctrl Z", "Undo"], ["Ctrl Y", "Redo"], ["?", "This list"]];
  return (
    <Dialog title="Playing with mouse and keys" onClose={onClose} width={480}>
      <p className="mb-2">Click a card to play or use it. Right-click for everything else. Drag cards between zones; hold Shift when dropping on the library to put a card on the bottom.</p>
      <table className="w-full"><tbody>{keys.map(([k, d]) => <tr key={k} className="border-t border-line"><td className="py-1 pr-4 font-bold whitespace-nowrap">{k}</td><td>{d}</td></tr>)}</tbody></table>
      <p className="mt-3 text-muted">In Rules mode, drawing, tapping and shuffling are done for you, so those keys ask before doing it anyway.</p>
    </Dialog>
  );
}
