import { chars, defOf, mentionedTokens, nameOf, PREDEFINED_TOKENS, tokenDef } from "@mdl/engine";
import type { CardDef, Color, GameState, Player, PlayOption, TokenSpec } from "@mdl/engine";
import { Minus, Plus } from "lucide-react";
import { useMemo, useState } from "react";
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

export type Mentioned = ReturnType<typeof mentionedTokens>[number];
export const tokenLabel = (m: Mentioned) => `${m.token.name}${m.variable ? " X/X" : m.token.power !== undefined ? ` ${m.token.power}/${m.token.toughness}` : ""}`;

/** A number with buttons either side, for amounts that are usually small. */
function Stepper({ label, value, onChange, min, max }: { label: string; value: number; onChange: (n: number) => void; min: number; max: number }) {
  const set = (n: number) => onChange(Math.max(min, Math.min(max, Math.trunc(n) || 0)));
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" className="btn btn-icon" aria-label={`${label}: one less`} disabled={value <= min} onClick={() => set(value - 1)}><Minus size={16} /></button>
      <input className="input w-20 text-center" type="number" aria-label={label} min={min} max={max} value={value} onFocus={(e) => e.target.select()} onChange={(e) => set(Number(e.target.value))} />
      <button type="button" className="btn btn-icon" aria-label={`${label}: one more`} disabled={value >= max} onClick={() => set(value + 1)}><Plus size={16} /></button>
    </div>
  );
}

interface CustomToken { name: string; power: string; toughness: string; colors: Color[]; keywords: string; types: string | null }
const BLANK: CustomToken = { name: "", power: "1", toughness: "1", colors: [], keywords: "", types: null };
const asCustom = (t: TokenSpec): CustomToken => ({ name: t.name, power: "1", toughness: "1", colors: t.colors, keywords: t.keywords.join(", "), types: t.types });

export function TokenDialog({ s, player, start, onClose }: { s: GameState; player: Player; start?: Mentioned | undefined; onClose: () => void }) {
  const [def, setDef] = useState<CardDef | null>(start && !start.variable ? tokenDef(start.token) : null);
  const [custom, setCustom] = useState(start?.variable ? asCustom(start.token) : BLANK);
  const [n, setN] = useState(start?.n ?? 1);
  const options = useMemo(() => {
    const all = [...Object.values(s.defs).filter((d) => !d.isToken).flatMap((d) => d.faces.flatMap((f) => mentionedTokens(f.oracleText))), ...Object.values(PREDEFINED_TOKENS).map((token) => ({ token, variable: false, n: 1 }))];
    return [...new Map(all.map((m) => [tokenDef(m.token).id, m])).values()];
  }, [s.defs]);
  const name = custom.name.trim();
  const made = name ? tokenDef({ name, power: Math.trunc(Number(custom.power)) || 0, toughness: Math.trunc(Number(custom.toughness)) || 0, colors: custom.colors, types: custom.types ?? `Token Creature — ${name}`, keywords: custom.keywords.split(",").map((k) => k.trim().toLowerCase()).filter(Boolean) }) : null;
  const ready = def ?? made;
  const chosen = (m: Mentioned) => (m.variable ? !def && custom.types === m.token.types && name === m.token.name : def?.id === tokenDef(m.token).id);
  const create = () => { onClose(); void act({ type: "createToken", def: ready!, n, player: player.id }); };
  return (
    <Dialog title={`Create a token for ${player.name}`} onClose={onClose} width={620} footer={<button className="btn btn-primary" disabled={!ready} onClick={create}>Create {n > 1 ? `${n} ` : ""}{ready?.name ?? "token"}</button>}>
      <div className="flex gap-5">
        <div className="min-w-0 flex-1 space-y-5">
          <div>
            <span className="label">Tokens your cards make, and common ones</span>
            <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto">
              {options.map((m) => (
                <button key={tokenDef(m.token).id} className={`btn btn-sm ${chosen(m) ? "border-gold" : ""}`} aria-pressed={chosen(m)} title={m.token.keywords.join(", ") || undefined} onClick={() => { setDef(m.variable ? null : tokenDef(m.token)); setCustom(m.variable ? asCustom(m.token) : BLANK); }}>{tokenLabel(m)}</button>
              ))}
            </div>
          </div>
          <CardPicker label="Find any printed token" placeholder="Find any printed token" tokens onPick={(c) => setDef({ ...c.def, isToken: true })} />
          {def ? <button className="underline" onClick={() => setDef(null)}>Make a custom creature instead</button> : (
            <div className="grid grid-cols-[1fr_76px_92px] gap-3">
              <Field label="Custom creature"><input className="input" maxLength={60} value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value, types: null })} placeholder="Goblin" /></Field>
              <Field label="Power"><input className="input" type="number" value={custom.power} onChange={(e) => setCustom({ ...custom, power: e.target.value })} /></Field>
              <Field label="Toughness"><input className="input" type="number" value={custom.toughness} onChange={(e) => setCustom({ ...custom, toughness: e.target.value })} /></Field>
              <div className="col-span-3"><Field label="Keywords"><input className="input" maxLength={200} value={custom.keywords} onChange={(e) => setCustom({ ...custom, keywords: e.target.value })} placeholder="flying, haste" /></Field></div>
              <div className="col-span-3 flex gap-1">
                {(["W", "U", "B", "R", "G"] as Color[]).map((c) => <button key={c} className={`btn btn-icon ${custom.colors.includes(c) ? "border-gold" : ""}`} aria-pressed={custom.colors.includes(c)} aria-label={`Colour ${c}`} onClick={() => setCustom({ ...custom, colors: custom.colors.includes(c) ? custom.colors.filter((x) => x !== c) : [...custom.colors, c] })}><Mana symbol={c} /></button>)}
              </div>
            </div>
          )}
        </div>
        <div className="w-40 flex-none space-y-4">
          <div className="card w-full">{ready ? <CardImage key={ready.id} def={ready} /> : <span className="p-3 text-center text-sm text-muted">Choose a token</span>}</div>
          <div><span className="label">How many</span><Stepper label="How many" value={n} onChange={setN} min={1} max={100} /></div>
        </div>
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

/** Permanents that look the same as this one, such as the other Goblins made by the same spell. */
const twins = (s: GameState, id: string) => {
  const c = s.cards[id];
  return c ? s.battlefield.filter((x) => s.cards[x]!.def === c.def && s.cards[x]!.controller === c.controller && s.cards[x]!.faceDown === c.faceDown) : [];
};

function Which({ s, id, all, onChange }: { s: GameState; id: string; all: boolean; onChange: (all: boolean) => void }) {
  const n = twins(s, id).length;
  if (n < 2) return null;
  return <Segmented label="Which ones" value={all ? "all" : "one"} onChange={(v) => onChange(v === "all")} options={[{ value: "one", label: "Only this one" }, { value: "all", label: `All ${n} ${nameOf(s, id)}` }]} />;
}

const COUNTERS = ["+1/+1", "-1/-1", "loyalty", "charge", "oil", "shield", "stun", "lore", "time"];
const PLAYER_COUNTERS = ["experience", "energy", "poison"];

/** Counters on a card, or on a player when `id` is a player. */
export function CounterDialog({ s, id, onClose }: { s: GameState; id: string; onClose: () => void }) {
  const pl = s.players.find((x) => x.id === id);
  const kinds = pl ? PLAYER_COUNTERS : COUNTERS;
  const has = Object.entries((pl ?? s.cards[id])?.counters ?? {}).filter(([, k]) => k);
  const [kind, setKind] = useState(has[0]?.[0] ?? (pl?.isDummy ? "poison" : kinds[0]!));
  const [n, setN] = useState(1);
  const [all, setAll] = useState(false);
  const apply = (sign: 1 | -1) => {
    onClose();
    if (pl) return void act({ type: "playerCounter", player: id, kind: kind.trim().toLowerCase(), delta: n * sign });
    void act((all ? twins(s, id) : [id]).map((x) => ({ type: "counter" as const, id: x, kind: kind.trim().toLowerCase(), delta: n * sign })));
  };
  const ok = !!kind.trim() && n > 0;
  return (
    <Dialog title={`Counters on ${nameOf(s, id)}`} onClose={onClose} width={480} footer={<><button className="btn" disabled={!ok} onClick={() => apply(-1)}>Remove {n}</button><button className="btn btn-primary" disabled={!ok} onClick={() => apply(1)}>Add {n}</button></>}>
      <div className="space-y-4">
        <p className="text-muted">{has.length ? `Now: ${has.map(([k, v]) => `${v} ${k}`).join(", ")}.` : "No counters yet."}</p>
        <div className="flex flex-wrap gap-2">{kinds.map((k) => <button key={k} className={`btn btn-sm ${kind === k ? "border-gold" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{k}</button>)}</div>
        <div className="flex gap-4">
          <div className="flex-1"><Field label="Kind"><input className="input" maxLength={40} value={kind} onChange={(e) => setKind(e.target.value)} /></Field></div>
          <div><span className="label">How many</span><Stepper label="How many" value={n} onChange={setN} min={1} max={99} /></div>
        </div>
        {!pl && <Which s={s} id={id} all={all} onChange={setAll} />}
      </div>
    </Dialog>
  );
}

export function StatsDialog({ s, id, onClose }: { s: GameState; id: string; onClose: () => void }) {
  const [p, setP] = useState("0");
  const [t, setT] = useState("0");
  const [kw, setKw] = useState("");
  const [eot, setEot] = useState(true);
  const [all, setAll] = useState(false);
  const ids = all ? twins(s, id) : [id];
  const look = s.cards[id] ? chars(s, s.cards[id]) : null;
  return (
    <Dialog
      title={`Change ${nameOf(s, id)}`} onClose={onClose} width={420}
      footer={<><button className="btn mr-auto" onClick={() => { onClose(); void act(ids.map((x) => ({ type: "clearModifiers" as const, id: x })), { force: true }); }}>Clear changes</button><button className="btn btn-primary" onClick={() => { onClose(); void act(ids.map((x) => ({ type: "modify" as const, id: x, power: Math.trunc(Number(p) || 0), toughness: Math.trunc(Number(t) || 0), keywords: kw.split(",").map((k) => k.trim()).filter(Boolean), untilEndOfTurn: eot })), { force: true }); }}>Apply</button></>}
    >
      <div className="space-y-4">
        {look && look.power !== null && <p className="text-muted">Now {look.power}/{look.toughness}{look.keywords.length ? `, ${[...new Set(look.keywords)].join(", ")}` : ""}.</p>}
        <div className="flex gap-3"><Field label="Power +/-"><input className="input w-28" type="number" autoFocus value={p} onChange={(e) => setP(e.target.value)} /></Field><Field label="Toughness +/-"><input className="input w-28" type="number" value={t} onChange={(e) => setT(e.target.value)} /></Field></div>
        <Field label="Keywords to add" hint="Separate with commas, for example flying, haste."><input className="input" value={kw} onChange={(e) => setKw(e.target.value)} /></Field>
        <label className="flex items-center gap-2"><input type="checkbox" checked={eot} onChange={(e) => setEot(e.target.checked)} /> Until end of turn</label>
        <Which s={s} id={id} all={all} onChange={setAll} />
      </div>
    </Dialog>
  );
}

export function KeysDialog({ onClose }: { onClose: () => void }) {
  const keys: [string, string][] = [["Space", "Resolve, or go to the next step"], ["N", "Next turn"], ["D", "Draw a card"], ["T", "Tap or untap the card under the pointer"], ["K", "Create a token"], ["C", "Put counters on the card under the pointer"], ["V", "Read the card under the pointer"], ["U", "Untap all"], ["S", "Shuffle"], ["Ctrl Z", "Undo"], ["Ctrl Y", "Redo"], ["?", "This list"]];
  return (
    <Dialog title="Playing with mouse and keys" onClose={onClose} width={480}>
      <p className="mb-2">Click a card to play or use it. Right-click for everything else. Drag cards between zones; hold Shift when dropping on the library to put a card on the bottom.</p>
      <table className="w-full"><tbody>{keys.map(([k, d]) => <tr key={k} className="border-t border-line"><td className="py-1 pr-4 font-bold whitespace-nowrap">{k}</td><td>{d}</td></tr>)}</tbody></table>
      <p className="mt-3 text-muted">In Rules mode, drawing, tapping and shuffling are done for you, so those keys ask before doing it anyway.</p>
    </Dialog>
  );
}
