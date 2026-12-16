import { useQuery } from "@tanstack/react-query";
import { attackReason, defOf, isPermanentCard, isType, legalTargets, MANA_TYPES, nameOf, onPermanent, playOptions, poolTotal, STEP_LABELS, STEPS, typesOf } from "@mdl/engine";
import type { Card, GameState, ManaType, Pending, Player, PlayerZone, PlayOption, Step } from "@mdl/engine";
import { Keyboard, Minus, Plus, Redo2, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CardBack, CardImage, Mana, ManaText } from "../../components/cards.tsx";
import { Failure, Loading, Segmented, useMenu } from "../../components/ui.tsx";
import type { MenuItem } from "../../components/ui.tsx";
import type { Mentioned } from "./dialogs.tsx";
import { api } from "../../lib/api.ts";
import type { GameView } from "../../lib/api.ts";
import { errorText, go, showError, toast, useApp, useKeys, viewCard } from "../../lib/store.ts";
import { AddCardDialog, CostDialog, CounterDialog, KeysDialog, NumberDialog, StatsDialog, SwapDialog, TokenDialog } from "./dialogs.tsx";
import { Arrange, CardGrid, PendingPanel, Sheet } from "./PendingPanel.tsx";
import type { HandTools } from "./PendingPanel.tsx";
import { DropZone, Row, TableCard } from "./TableCard.tsx";
import type { DropTarget, TableApi } from "./TableCard.tsx";
import { act, redo, undo } from "./useGame.ts";

const YOU = "p0";

export function TablePage({ id }: { id: string }) {
  const game = useApp((s) => s.game);
  const q = useQuery({ queryKey: ["game", id], queryFn: () => api.game(id), enabled: game?.id !== id, staleTime: 0, gcTime: 0 });
  useEffect(() => {
    if (q.data && useApp.getState().game?.id !== id) useApp.setState({ game: q.data, deckId: q.data.deckId });
  }, [q.data, id]);
  if (game?.id === id) return <Table g={game} />;
  if (q.isError) return <Failure text={errorText(q.error)} retry={() => void q.refetch()} />;
  return <Loading text="Setting up the table…" />;
}

type Dialog =
  | { kind: "cost"; option: PlayOption; force: boolean } | { kind: "swap" | "counter" | "stats" | "note"; id: string } | { kind: "token"; player: string; start?: Mentioned | undefined } | { kind: "add" | "life"; player: string } | { kind: "keys" } | { kind: "draw" | "look" | "die" };
type ZoneView = { player: string; zone: PlayerZone } | { look: string[] };
interface MainAction { label: string; run: () => void }
/** Waiting for a click on the table, for example "attach to what?". */
type Picking = { text: string; ok: (id: string) => boolean; done: (id: string) => void };

function Table({ g }: { g: GameView }) {
  const s = g.state;
  const rules = s.mode === "rules";
  const me = s.players[0]!;
  const menu = useMenu();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [view, setView] = useState<ZoneView | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const decks = useQuery({ queryKey: ["decks"], queryFn: api.decks });
  const deckName = decks.data?.find((d) => d.id === g.deckId)?.name ?? null;
  const p = s.pending;

  // ---------------------------------------------------------------- targets chosen by clicking the table
  const targeting = p?.kind === "targets" && p.specs.some((x) => x.kind !== "graveyard") ? p : null;
  const [targets, setTargets] = useState<(string | null)[]>([]);
  const targetKey = targeting?.stackId ?? "";
  useEffect(() => setTargets([]), [targetKey, g.rev]);
  const legal = useMemo(() => {
    const item = targeting && s.stack.find((i) => i.id === targeting.stackId);
    const spec = targeting?.specs[targets.length];
    return new Set(item && spec ? legalTargets(s, spec, item.controller, item.cardId) : []);
  }, [s, targeting, targets.length]);
  const choose = (target: string | null) => {
    const next = [...targets, target];
    if (next.length < targeting!.specs.length) setTargets(next);
    else void act({ type: "answer", answer: { targets: next } }, { noForce: true });
  };

  // ---------------------------------------------------------------- combat choices
  const anyAttacking = s.battlefield.some((x) => s.cards[x]!.attacking);
  const free = rules && s.phase === "playing" && !p && !s.stack.length;
  const choosingAttack = free && s.step === "attackers" && !anyAttacking;
  const choosingBlocks = free && s.step === "blockers";
  const alive = s.players.filter((x) => x.isDummy && !x.lost);
  const [attacks, setAttacks] = useState<Record<string, string>>({});
  const [defender, setDefender] = useState("p1");
  const [blocks, setBlocks] = useState<Record<string, string>>({});
  const [blocker, setBlocker] = useState<string | null>(null);
  useEffect(() => { setAttacks({}); setBlocks({}); setBlocker(null); }, [s.step, s.turn]);
  const target = alive.some((x) => x.id === defender) ? defender : (alive[0]?.id ?? "p1");

  // ---------------------------------------------------------------- playing cards
  const run = (o: PlayOption, force: boolean, x = 0, costIds: string[] = []) => {
    if (o.kind === "land") void act({ type: "playLand", id: o.id, face: o.face, payLife: !!o.payLife }, { force });
    else if (o.kind === "cast") void act({ type: "cast", id: o.id, face: o.face, x, kicked: !!o.kicked, free: !!o.free, costIds }, { force });
    else if (o.kind === "mana") void act({ type: "tapForMana", id: o.id, ability: o.ability!, option: o.manaOption!, costIds }, { force });
    else void act({ type: "activate", id: o.id, ability: o.ability!, x, costIds }, { force });
  };
  const perform = (o: PlayOption, force = false): void => {
    if (o.reason && !force) return toast(o.reason, { action: { label: "Do it anyway", run: () => perform(o, true) } });
    if (o.x || o.picks.length) setDialog({ kind: "cost", option: o, force });
    else run(o, force);
  };
  const optionItem = (o: PlayOption): MenuItem => ({ label: <ManaText text={o.label.replaceAll("~", nameOf(s, o.id))} />, hint: o.reason ?? (o.cost && !o.label.startsWith(o.cost) ? <ManaText text={o.cost} /> : undefined), run: () => perform(o) });

  /** Click to play: do the obvious thing, or ask when there are several. */
  const use = (id: string, e: { clientX: number; clientY: number }): void => {
    const c = s.cards[id]!;
    if (!rules) {
      if (c.zone === "battlefield") return void act({ type: "tap", ids: [id], tapped: !c.tapped });
      if (c.zone === "stack") return void act({ type: "resolveCard", id });
      if (c.controller !== YOU) return viewCard(defOf(s, c), c.face);
      return void act({ type: "move", ids: [id], to: isPermanentCard(s, c) ? "battlefield" : "stack" });
    }
    const all = playOptions(s, id);
    const ok = all.filter((o) => !o.reason);
    if (ok.length === 1) return perform(ok[0]!);
    if (ok.length > 1) return menu.open(e, ok.map(optionItem));
    if (all.length) return perform(all[0]!);
    viewCard(defOf(s, c), c.face);
  };

  const click = (id: string, e: React.MouseEvent) => {
    const c = s.cards[id];
    if (!c) return;
    if (picking) {
      if (!picking.ok(id)) return;
      picking.done(id);
      return setPicking(null);
    }
    if (targeting) {
      if (legal.has(id)) choose(id);
      else toast(`That isn't a legal ${targeting.specs[targets.length]!.text}.`);
      return;
    }
    if (p?.kind === "manual" && c.zone === "battlefield") return void act({ type: "tap", ids: [id], tapped: !c.tapped });
    if (p) return viewCard(defOf(s, c), c.face);
    if (choosingAttack && c.controller === YOU && isType(s, c, "creature") && c.zone === "battlefield") {
      const reason = attackReason(s, c);
      if (reason) return toast(`${nameOf(s, id)} can't attack. ${reason}`);
      return setAttacks((a) => {
        const { [id]: was, ...rest } = a;
        return was === target ? rest : { ...rest, [id]: target };
      });
    }
    if (choosingBlocks && c.zone === "battlefield") {
      if (c.controller !== YOU && isType(s, c, "creature")) {
        if (blocks[id]) return setBlocks(({ [id]: _, ...rest }) => rest);
        return setBlocker(blocker === id ? null : id);
      }
      if (blocker && c.attacking) {
        setBlocks({ ...blocks, [blocker]: id });
        return setBlocker(null);
      }
    }
    use(id, e);
  };

  const mark: TableApi["mark"] = (id) => {
    const c = s.cards[id]!;
    if (picking) return picking.ok(id) ? "choice" : null;
    if (targeting) return targets.includes(id) ? "picked" : legal.has(id) ? "choice" : null;
    if (choosingAttack && c.controller === YOU && c.zone === "battlefield") return attacks[id] ? "picked" : !attackReason(s, c) ? "choice" : null;
    if (choosingBlocks && c.zone === "battlefield") return id === blocker || blocks[id] ? "picked" : blocker && c.attacking ? "choice" : null;
    if (rules && !p && (c.zone === "hand" || c.zone === "command")) return playOptions(s, id).some((o) => !o.reason) ? "playable" : null;
    return null;
  };

  // ---------------------------------------------------------------- everything else a card can do
  const byHand = { force: true };
  const move = (id: string, to: "hand" | "battlefield" | "graveyard" | "exile" | "command" | "library" | "stack", extra: { position?: "top" | "bottom"; faceDown?: boolean; player?: string } = {}) => void act({ type: "move", ids: [id], to, ...extra }, byHand);
  const cardMenu = (id: string, e: { clientX: number; clientY: number }) => {
    const c = s.cards[id];
    if (!c) return;
    const def = defOf(s, c);
    const field = c.zone === "battlefield";
    const other = s.players.filter((x) => x.id !== c.controller);
    const faces = def.faces.length > 1 ? def.faces.map((f, face) => ({ f, face })).filter((x) => x.face !== c.face && field) : [];
    const items: MenuItem[] = [
      { label: "Read card", hint: "V", run: () => viewCard(def, c.face) },
      ...(rules ? playOptions(s, id).map(optionItem) : c.zone === "stack" ? [{ label: "Resolve", run: () => void act({ type: "resolveCard", id }) }] : !field ? [{ label: "Play", run: () => use(id, e) }] : []),
      { label: rules ? "By hand, ignoring the rules" : "Change", heading: true },
      ...(field ? [
        { label: c.tapped ? "Untap" : "Tap", hint: "T", run: () => void act({ type: "tap", ids: [id], tapped: !c.tapped }, byHand) },
        { label: "Add a +1/+1 counter", run: () => void act({ type: "counter", id, kind: "+1/+1", delta: 1 }) }, { label: "Counters…", run: () => setDialog({ kind: "counter", id }) },
        { label: "Change power, toughness or keywords…", run: () => setDialog({ kind: "stats", id }) },
        { label: c.attachedTo ? `Detach from ${nameOf(s, c.attachedTo)}` : "Attach to…", run: () => c.attachedTo ? void act({ type: "attach", id, to: null }, byHand) : setPicking({ text: `Attach ${nameOf(s, id)} to`, ok: (x) => x !== id && (s.cards[x]?.zone === "battlefield" || (typesOf(s, c).subtypes.includes("aura") && s.players.some((pl) => pl.id === x))), done: (to) => void act({ type: "attach", id, to }, byHand) }) },
        { label: "Make a token copy", run: () => void act({ type: "copy", id }) },
        ...faces.map(({ f, face }) => ({ label: `Turn to ${f.name}`, run: () => void act({ type: "flip", id, face }, byHand) })),
        { label: c.faceDown ? "Turn face up" : "Turn face down", run: () => void act({ type: "faceDown", id, faceDown: !c.faceDown }, byHand) },
        ...other.map((x) => ({ label: `Give control to ${x.name}`, run: () => void act({ type: "control", id, player: x.id }, byHand) })),
      ] : []),
      { label: "Note on card…", run: () => setDialog({ kind: "note", id }) },
      { label: "Swap for another card…", run: () => setDialog({ kind: "swap", id }) },
      { label: "Move to", heading: true },
      ...(!field ? [{ label: "Battlefield", run: () => move(id, "battlefield") }, ...(def.twoSided && def.layout === "modal_dfc" ? [{ label: `Battlefield as ${def.faces[1]!.name}`, run: () => void act({ type: "move", ids: [id], to: "battlefield", face: 1 }, byHand) }] : []), { label: "Battlefield, face down", run: () => move(id, "battlefield", { faceDown: true }) }] : []),
      ...(c.zone !== "hand" ? [{ label: "Hand", run: () => move(id, "hand") }] : []),
      ...(c.zone !== "graveyard" ? [{ label: "Graveyard", run: () => move(id, "graveyard") }] : []),
      ...(c.zone !== "exile" ? [{ label: "Exile", run: () => move(id, "exile") }] : []),
      { label: "Top of library", run: () => move(id, "library", { position: "top" }) }, { label: "Bottom of library", run: () => move(id, "library", { position: "bottom" }) },
      ...(c.isCommander && c.zone !== "command" ? [{ label: "Command zone", run: () => move(id, "command") }] : []),
      { label: "Remove from the game", danger: true, run: () => void act({ type: "removeCard", id }) },
    ];
    menu.open(e, items);
  };

  const drop = (id: string, to: DropTarget, e: React.DragEvent) => {
    const c = s.cards[id];
    if (!c) return;
    if ("before" in to) return void act({ type: "reorder", id, before: to.before });
    if (to.zone === c.zone && (c.zone !== "battlefield" || to.player === c.controller)) return void act({ type: "reorder", id, before: null });
    if (to.zone === "battlefield" && to.player === YOU && rules && p?.kind !== "manual" && ["hand", "command"].includes(c.zone)) return use(id, e);
    if (to.zone === "battlefield" && c.zone === "battlefield") return void act({ type: "control", id, player: to.player });
    void act({ type: "move", ids: [id], to: to.zone, ...(to.zone === "battlefield" ? { player: to.player } : {}), ...(to.zone === "library" ? { position: e.shiftKey ? "bottom" : "top" } : {}) });
  };

  const t: TableApi = { s, click, menu: cardMenu, drop, mark };

  // ---------------------------------------------------------------- tools for doing things by hand
  const onField = (x: string) => s.cards[x]?.zone === "battlefield";
  const tools: HandTools = {
    token: (start) => setDialog({ kind: "token", player: YOU, start }),
    counters: () => setPicking({ text: "Put counters on which card or player?", ok: (x) => onField(x) || s.players.some((pl) => pl.id === x), done: (id) => setDialog({ kind: "counter", id }) }),
    stats: () => setPicking({ text: "Change which card?", ok: onField, done: (id) => setDialog({ kind: "stats", id }) }),
    life: () => setDialog({ kind: "life", player: YOU }),
    draw: () => setDialog({ kind: "draw" }),
    search: () => setView({ player: YOU, zone: "library" }),
  };
  /** Not while the game is waiting for some other choice. */
  const handsFree = s.phase !== "mulligan" && (!p || p.kind === "manual");

  const look = (n: number) => setView({ look: me.zones.library.slice(0, n) });
  const libraryMenu = (e: React.MouseEvent): void => menu.open(e, [
    { label: "Draw a card", hint: "D", run: () => void act({ type: "draw" }) }, { label: "Draw several…", run: () => setDialog({ kind: "draw" }) }, { label: "Look at the top cards (scry)…", run: () => setDialog({ kind: "look" }) },
    { label: "Search the library", run: () => setView({ player: YOU, zone: "library" }) }, { label: "Shuffle", hint: "S", run: () => void act({ type: "shuffle" }) },
    { label: "Put the top card into the graveyard", disabled: !me.zones.library.length, run: () => move(me.zones.library[0]!, "graveyard") }, { label: "Exile the top card", disabled: !me.zones.library.length, run: () => move(me.zones.library[0]!, "exile") },
    { label: "Add a card from outside…", run: () => setDialog({ kind: "add", player: YOU }) },
  ]);
  const playerMenu = (pl: Player) => (e: React.MouseEvent): void => {
    const commanders = Object.values(s.cards).filter((c) => c.isCommander && c.owner !== pl.id);
    const count = (kind: string) => pl.counters[kind] ?? 0;
    menu.open(e, [
      { label: "Change life by…", run: () => setDialog({ kind: "life", player: pl.id }) },
      ...commanders.flatMap((c) => [1, -1].map((delta) => ({ label: `${delta > 0 ? "Add" : "Remove"} 1 commander damage from ${nameOf(s, c.id)}`, run: () => void act({ type: "commanderDamage", player: pl.id, commander: c.id, delta }) }))),
      ...["poison", ...(pl.id === YOU ? ["energy", "experience"] : [])].flatMap((kind): MenuItem[] => [{ label: `Add a ${kind} counter`, hint: count(kind) || undefined, run: () => void act({ type: "playerCounter", player: pl.id, kind, delta: 1 }) }, ...(count(kind) ? [{ label: `Remove a ${kind} counter`, run: () => void act({ type: "playerCounter", player: pl.id, kind, delta: -1 }) }] : [])]),
      { label: "Create a token…", run: () => setDialog({ kind: "token", player: pl.id }) }, { label: "Add a card from outside…", run: () => setDialog({ kind: "add", player: pl.id }) },
      ...(pl.isDummy ? (["graveyard", "exile"] as const).filter((z) => pl.zones[z].length).map((zone) => ({ label: `See ${zone} (${pl.zones[zone].length})`, run: () => setView({ player: pl.id, zone }) })) : []),
    ]);
  };
  const clickPlayer = (pl: Player) => (e: React.MouseEvent): void => {
    if (picking) {
      if (!picking.ok(pl.id)) return;
      picking.done(pl.id);
      return setPicking(null);
    }
    if (targeting) return legal.has(pl.id) ? choose(pl.id) : toast(`That isn't a legal ${targeting.specs[targets.length]!.text}.`);
    if (choosingAttack && pl.isDummy && !pl.lost) return setDefender(pl.id);
    playerMenu(pl)(e);
  };

  const primary = (): MainAction | null => {
    if (s.phase !== "playing" || p) return null;
    if (!rules) return { label: "Next turn", run: () => void act({ type: "nextTurn" }) };
    const top = s.stack.at(-1);
    if (top) return { label: `Resolve ${top.name}`, run: () => void act({ type: "pass" }) };
    if (choosingAttack && Object.keys(attacks).length) return { label: `Attack with ${Object.keys(attacks).length}`, run: () => void act({ type: "declareAttackers", attacks }) };
    if (choosingAttack) return { label: "Don't attack", run: () => void act({ type: "pass" }) };
    if (choosingBlocks && Object.keys(blocks).length) return { label: "Block and deal damage", run: () => void act([{ type: "declareBlockers", blocks }, { type: "pass" }]) };
    if (choosingBlocks) return { label: "No blocks, deal damage", run: () => void act({ type: "pass" }) };
    const next: Partial<Record<Step, string>> = { main1: "Go to combat", main2: "Go to end step", end: "End turn", attackers: "Go to blocks" };
    return { label: next[s.step] ?? "Continue", run: () => void act({ type: "pass" }) };
  };
  const main = primary();

  const hovered = () => {
    const pv = useApp.getState().preview;
    const el = pv && document.elementFromPoint(pv.x, pv.y)?.closest<HTMLElement>("[data-card]");
    return el ? s.cards[el.dataset["card"]!] : undefined;
  };
  useKeys((e) => {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); return void (e.shiftKey ? redo() : undo()); }
    if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); return void redo(); }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === " ") { if ((e.target as HTMLElement).closest("button, summary")) return; e.preventDefault(); return main?.run(); }
    if (k === "escape") return setPicking(null);
    if (k === "n" && s.phase === "playing" && !p) return void act({ type: "nextTurn" });
    if (k === "d" && s.phase !== "mulligan") return void act({ type: "draw" });
    if (k === "u") return void act({ type: "untapAll" });
    if (k === "s" && s.phase !== "mulligan") return void act({ type: "shuffle" });
    if (k === "?") return setDialog({ kind: "keys" });
    const c = hovered();
    if (k === "k" && handsFree) return tools.token();
    if (c && k === "c" && c.zone === "battlefield" && handsFree) return setDialog({ kind: "counter", id: c.id });
    if (c && k === "v") viewCard(defOf(s, c), c.face);
    if (c && k === "t" && c.zone === "battlefield") void act({ type: "tap", ids: [c.id], tapped: !c.tapped });
  });

  const mine = s.battlefield.filter((x) => s.cards[x]!.controller === YOU && !onPermanent(s, s.cards[x]!));
  const is = (x: string, type: string) => isType(s, s.cards[x]!, type);
  const creatures = mine.filter((x) => is(x, "creature"));
  const lands = mine.filter((x) => !is(x, "creature") && is(x, "land"));
  const others = mine.filter((x) => !is(x, "creature") && !is(x, "land"));
  const deckGone = () => toast("The deck this game came from was deleted.");
  const restart = (sameSeed: boolean) => {
    if (!g.deckId) return deckGone();
    const { seed, ...setup } = g.setup;
    void api.createGame({ ...setup, mode: s.mode, ...(sameSeed && seed ? { seed } : {}) }).then((n) => { useApp.setState({ game: n }); go(`play/${n.id}`); }, showError);
  };

  return (
    <div className="flex h-full min-w-[820px] flex-col" style={{ "--card-w": "clamp(62px, 9.6vh, 112px)" } as React.CSSProperties}>
      {/* top bar */}
      <div className="flex flex-none items-center gap-3 border-b border-line bg-panel px-3 py-1.5">
        <h1 className="min-w-0 truncate font-bold">{g.name}</h1>
        <span className="flex-none text-muted">{s.turn ? `Turn ${s.turn}` : "Opening hand"}</span>
        <div className="ml-auto flex flex-none items-center gap-2">
          <button className="btn" title="Create a token (K)" disabled={!handsFree} onClick={() => tools.token()}>Create token</button>
          <button className="btn" title="Add or remove counters on a card or player (C over a card)" disabled={!handsFree} onClick={tools.counters}>Counters</button>
          <Segmented label="Mode" value={s.mode} onChange={(mode) => void act({ type: "setMode", mode })} options={[{ value: "rules", label: "Rules" }, { value: "tabletop", label: "Tabletop" }]} />
          <button className="btn btn-icon" aria-label="Undo" title="Undo (Ctrl Z)" disabled={!g.canUndo} onClick={() => void undo()}><Undo2 size={17} /></button>
          <button className="btn btn-icon" aria-label="Redo" title="Redo (Ctrl Y)" disabled={!g.canRedo} onClick={() => void redo()}><Redo2 size={17} /></button>
          <button className="btn" onClick={(e) => menu.open(e, [{ label: "New random shuffle", run: () => restart(false) }, { label: "Same shuffle again", run: () => restart(true) }, { label: "Roll a die…", run: () => setDialog({ kind: "die" }) }, { label: "Flip a coin", run: () => toast(Math.random() < 0.5 ? "Heads" : "Tails") }, { label: "Edit the deck", disabled: !g.deckId, run: () => go(`deck/${g.deckId}`) }])}>Game</button>
          <button className="btn btn-icon" aria-label="Keys and mouse help" title="Keys and mouse" onClick={() => setDialog({ kind: "keys" })}><Keyboard size={17} /></button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* opponents */}
          {s.players.length > 1 && (
            <div className="flex max-h-[30%] flex-none gap-2 p-2 pb-0">
              {s.players.slice(1).map((pl) => {
                const perms = s.battlefield.filter((x) => s.cards[x]!.controller === pl.id && !onPermanent(s, s.cards[x]!));
                const hot = targeting ? legal.has(pl.id) : choosingAttack && !pl.lost;
                return (
                  <DropZone key={pl.id} t={t} to={{ zone: "battlefield", player: pl.id }} aria-label={pl.name} className={`min-w-0 flex-1 overflow-y-auto rounded-lg border bg-panel p-2 ${choosingAttack && target === pl.id ? "border-gold" : hot ? "border-teal" : "border-line"} ${pl.lost ? "opacity-50" : ""}`}>
                    <PlayerBar s={s} pl={pl} onClick={clickPlayer(pl)} />
                    {perms.length > 0 && <div className="mt-2" style={{ "--card-w": "clamp(50px, 7.2vh, 84px)" } as React.CSSProperties}><Row t={t} ids={perms} label={`${pl.name}'s permanents`} /></div>}
                  </DropZone>
                );
              })}
            </div>
          )}

          {/* your battlefield */}
          <DropZone t={t} to={{ zone: "battlefield", player: YOU }} aria-label="Your battlefield" className="m-2 flex min-h-0 flex-1 flex-col justify-evenly gap-2 overflow-y-auto rounded-xl border border-mat-edge bg-mat p-3">
            <Row t={t} ids={creatures} label="Creatures" />
            {others.length > 0 && <Row t={t} ids={others} label="Other permanents" />}
            <Row t={t} ids={lands} label="Lands" />
          </DropZone>

          {/* steps and the main button */}
          <div className="flex flex-none items-center gap-3 px-3 pb-2">
            {rules && s.phase === "playing" ? (
              <ol className="flex min-w-0 gap-0.5 overflow-hidden" aria-label="Turn steps">
                {STEPS.filter((x) => !["untap", "cleanup", "endCombat"].includes(x)).map((x) => <li key={x} aria-current={x === s.step ? "step" : undefined} className={`rounded px-2 py-0.5 whitespace-nowrap ${x === s.step ? "bg-raised font-bold text-gold" : "text-muted"}`}>{STEP_LABELS[x]}</li>)}
              </ol>
            ) : <span className="text-muted">{s.phase === "over" ? s.result : ""}</span>}
            <ManaPool s={s} />
            <div className="ml-auto flex flex-none gap-2">
              {!rules && <button className="btn" onClick={() => void act({ type: "untapAll" })}>Untap all</button>}
              {!rules && <button className="btn" onClick={() => void act({ type: "draw" })}>Draw</button>}
              {rules && main && !s.stack.length && s.step !== "end" && <button className="btn" onClick={() => void act({ type: "nextTurn" })}>Next turn</button>}
              {main && <button className="btn btn-primary max-w-72" onClick={main.run}><span className="truncate">{main.label}</span></button>}
              {s.phase === "over" && <button className="btn btn-primary" onClick={() => restart(false)}>New game</button>}
            </div>
          </div>

          {/* overlays */}
          {targeting && (
            <Sheet title={`${targeting.title}: choose ${targeting.specs[targets.length]?.text ?? "targets"}${targeting.specs.length > 1 ? ` (${Math.min(targets.length + 1, targeting.specs.length)} of ${targeting.specs.length})` : ""}`}
              footer={<><span className="mr-auto text-muted">Click something outlined on the table{[...legal].some((x) => s.stack.some((i) => i.id === x)) ? " or the stack" : ""}.</span>{targeting.specs[targets.length]?.optional && <button className="btn" onClick={() => choose(null)}>Skip</button>}<button className="btn" onClick={() => void undo()}>Cancel</button></>} />
          )}
          {picking && <Sheet title={picking.text} footer={<><span className="mr-auto text-muted">{picking.ok(YOU) ? "Click a card on the table, or a player's name." : "Click a card on the table."}</span>{picking.ok(YOU) && <button className="btn" onClick={() => { picking.done(YOU); setPicking(null); }}>{me.name}</button>}<button className="btn" onClick={() => setPicking(null)}>Cancel</button></>} />}
          {p && !targeting && !picking && !(view && p.kind === "manual") && <PendingPanel s={s} p={p as Pending} tools={tools} />}
          {!p && s.phase === "mulligan" && <OpeningHand s={s} t={t} />}
          {view && !picking && (!p || p.kind === "manual") && ("look" in view ? (
            <Arrange key={view.look.join()} s={s} title={`Top ${view.look.length} of your library`} cards={view.look.filter((x) => s.cards[x]?.zone === "library")} allow={["top", "bottom", "graveyard"]} onClose={() => setView(null)}
              onDone={(a) => { setView(null); void act({ type: "arrange", ...a }, byHand); }} />
          ) : <ZoneSheet s={s} view={view} t={t} onClose={() => setView(null)} />)}
        </div>

        <Side s={s} t={t} targets={targeting ? legal : null} onTarget={choose} />
      </div>

      {/* your side */}
      <div className="flex flex-none items-stretch gap-3 border-t border-line bg-panel px-3 py-2">
        <div className={`w-44 flex-none rounded-lg ${targeting && legal.has(YOU) ? "outline-2 outline-teal" : ""}`}><PlayerBar s={s} pl={me} onClick={clickPlayer(me)} big /></div>
        <DropZone t={t} to={{ zone: "hand", player: YOU }} aria-label={`Your hand, ${me.zones.hand.length} cards`} className="flex min-w-0 flex-1 items-end justify-center rounded-lg px-1 pt-2">
          {me.zones.hand.map((x) => <div key={x} className="min-w-6 shrink basis-[calc(var(--card-w)*1.22)] last:shrink-0 hover:z-10 [&>.card]:hover:-translate-y-2"><TableCard t={t} c={s.cards[x]!} width="calc(var(--card-w) * 1.18)" /></div>)}
          {!me.zones.hand.length && <p className="m-auto text-muted">No cards in hand</p>}
        </DropZone>
        <div className="flex flex-none items-end gap-2">
          {me.zones.command.map((x) => <div key={x}><PileLabel text="Commander" /><TableCard t={t} c={s.cards[x]!} /></div>)}
          <Pile t={t} zone="graveyard" label="Graveyard" onOpen={() => setView({ player: YOU, zone: "graveyard" })} />
          <Pile t={t} zone="exile" label="Exile" onOpen={() => setView({ player: YOU, zone: "exile" })} />
          <Pile t={t} zone="library" label="Library" onOpen={libraryMenu} />
        </div>
      </div>

      {menu.element}
      {dialog?.kind === "cost" && <CostDialog s={s} option={dialog.option} onClose={() => setDialog(null)} onConfirm={(x, ids) => run(dialog.option, dialog.force, x, ids)} />}
      {dialog?.kind === "swap" && s.cards[dialog.id] && <SwapDialog s={s} id={dialog.id} deckName={deckName} onClose={() => setDialog(null)} />}
      {dialog?.kind === "counter" && <CounterDialog s={s} id={dialog.id} onClose={() => setDialog(null)} />}
      {dialog?.kind === "stats" && <StatsDialog s={s} id={dialog.id} onClose={() => setDialog(null)} />}
      {dialog?.kind === "note" && <NoteDialog s={s} id={dialog.id} onClose={() => setDialog(null)} />}
      {dialog?.kind === "token" && <TokenDialog s={s} player={s.players.find((x) => x.id === dialog.player)!} start={dialog.start} onClose={() => setDialog(null)} />}
      {dialog?.kind === "add" && <AddCardDialog player={s.players.find((x) => x.id === dialog.player)!} onClose={() => setDialog(null)} />}
      {dialog?.kind === "life" && <NumberDialog title="Change life" label="Amount, negative to lose" start={-1} action="Apply" onClose={() => setDialog(null)} onSave={(delta) => void act({ type: "life", player: dialog.player, delta })} />}
      {dialog?.kind === "draw" && <NumberDialog title="Draw cards" label="How many" start={2} action="Draw" onClose={() => setDialog(null)} onSave={(n) => n > 0 && void act({ type: "draw", n })} />}
      {dialog?.kind === "look" && <NumberDialog title="Look at the top of your library" label="How many cards" start={3} action="Look" onClose={() => setDialog(null)} onSave={(n) => n > 0 && look(n)} />}
      {dialog?.kind === "die" && <NumberDialog title="Roll a die" label="Sides" start={20} action="Roll" onClose={() => setDialog(null)} onSave={(sides) => sides > 1 && void act({ type: "roll", sides }).then(() => toast(useApp.getState().game?.state.log.at(-1)?.text ?? ""))} />}
      {dialog?.kind === "keys" && <KeysDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------- pieces

function PlayerBar({ s, pl, onClick, big }: { s: GameState; pl: Player; onClick: (e: React.MouseEvent) => void; big?: boolean }) {
  const life = (delta: number) => (e: React.MouseEvent) => void act({ type: "life", player: pl.id, delta: delta * (e.shiftKey ? 5 : 1) });
  const extra = [...Object.entries(pl.counters).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`), ...Object.entries(pl.commanderDamage).filter(([, n]) => n).map(([id, n]) => `${n} from ${nameOf(s, id)}`)];
  return (
    <div className={big ? "flex h-full flex-col justify-center" : "flex flex-wrap items-center gap-x-2"}>
      <button className="cursor-pointer truncate text-left font-bold hover:text-gold" aria-label={`${pl.name}: options`} onClick={onClick} onContextMenu={(e) => { e.preventDefault(); onClick(e); }}>{pl.name}{pl.lost ? " (out)" : ""}</button>
      <div className={`flex items-center gap-1 ${big ? "" : "ml-auto"}`}>
        <button className="btn btn-quiet btn-icon btn-sm" aria-label={`${pl.name} loses 1 life`} title="Lose 1 life (Shift: 5)" onClick={life(-1)}><Minus size={14} /></button>
        <span className={`min-w-8 text-center font-bold ${big ? "text-4xl" : "text-2xl"}`} aria-label={`${pl.life} life`}>{pl.life}</span>
        <button className="btn btn-quiet btn-icon btn-sm" aria-label={`${pl.name} gains 1 life`} title="Gain 1 life (Shift: 5)" onClick={life(1)}><Plus size={14} /></button>
      </div>
      {extra.length > 0 && <p className="w-full text-sm leading-tight text-muted">{extra.join(", ")}</p>}
    </div>
  );
}

function ManaPool({ s }: { s: GameState }) {
  const total = poolTotal(s.pool);
  const change = (color: ManaType, delta: number) => void act({ type: "mana", color, delta }, { force: true });
  const menu = useMenu();
  return (
    <div className="flex flex-none items-center gap-1.5">
      {MANA_TYPES.filter((m) => s.pool[m]).map((m) => <button key={m} className="flex cursor-pointer items-center gap-0.5 text-lg font-bold" aria-label={`${s.pool[m]} ${m} mana. Remove one.`} title="Remove one" onClick={() => change(m, -1)}>{s.pool[m]}<Mana symbol={m} /></button>)}
      <button className="btn btn-quiet btn-sm text-muted" onClick={(e) => menu.open(e, [...MANA_TYPES.map((m) => ({ label: <>Add <Mana symbol={m} /></>, run: () => change(m, 1) })), { label: "Empty", disabled: !total, run: () => void act({ type: "emptyMana" }, { force: true }) }])}>{total ? "Mana" : "No floating mana"}</button>
      {menu.element}
    </div>
  );
}

const PileLabel = ({ text }: { text: string }) => <div className="mb-0.5 text-center text-sm whitespace-nowrap text-muted">{text}</div>;

function Pile({ t, zone, label, onOpen }: { t: TableApi; zone: "graveyard" | "exile" | "library"; label: string; onOpen: (e: React.MouseEvent) => void }) {
  const list = t.s.players[0]!.zones[zone];
  const top = zone === "library" ? null : list.at(-1);
  const c = top ? t.s.cards[top]! : null;
  return (
    <DropZone t={t} to={{ zone, player: YOU }} className="rounded-lg">
      <PileLabel text={`${label} ${list.length}`} />
      <button className="card block w-(--card-w) cursor-pointer border border-line-strong" aria-label={`${label}, ${list.length} cards`} onClick={onOpen} onContextMenu={(e) => { e.preventDefault(); onOpen(e); }}>
        {zone === "library" && list.length ? <CardBack /> : c ? <CardImage def={defOf(t.s, c)} face={c.face} /> : <span className="text-sm text-muted">Empty</span>}
      </button>
    </DropZone>
  );
}

function ZoneSheet({ s, view, t, onClose }: { s: GameState; view: { player: string; zone: PlayerZone }; t: TableApi; onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const pl = s.players.find((x) => x.id === view.player)!;
  const lib = view.zone === "library";
  const all = pl.zones[view.zone];
  const ids = (lib ? [...all].sort((a, b) => nameOf(s, a).localeCompare(nameOf(s, b))) : [...all].reverse()).filter((x) => nameOf(s, x).toLowerCase().includes(filter.toLowerCase()));
  return (
    <Sheet title={`${pl.id === YOU ? "Your" : `${pl.name}'s`} ${view.zone} (${all.length})`} onClose={onClose} footer={lib ? <button className="btn" onClick={() => { onClose(); void act({ type: "shuffle" }, { force: true }); }}>Shuffle and close</button> : undefined}>
      {lib && <p className="mb-2 text-muted">Sorted by name, so this doesn't show the order.</p>}
      {all.length > 12 && <input className="input mb-2" autoFocus aria-label="Filter by name" placeholder="Filter by name" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      {all.length ? <CardGrid s={s} ids={ids} onClick={(id, e) => (view.zone === "graveyard" && s.mode === "rules" && playOptions(s, id).some((o) => !o.reason) ? t.click(id, e) : t.menu(id, e))} onMenu={t.menu} /> : <p className="text-muted">Empty.</p>}
    </Sheet>
  );
}

function OpeningHand({ s }: { s: GameState; t: TableApi }) {
  const me = s.players[0]!;
  const owed = Math.max(0, s.mulligans - (s.players.length > 2 ? 1 : 0));
  const [bottom, setBottom] = useState<string[]>([]);
  const hand = me.zones.hand;
  const chosen = bottom.filter((x) => hand.includes(x));
  const lands = hand.filter((x) => isType(s, s.cards[x]!, "land")).length;
  return (
    <Sheet
      title={owed ? `Your hand: choose ${owed} to put on the bottom` : "Your opening hand"}
      footer={<><span className="mr-auto text-muted">{lands} land{lands === 1 ? "" : "s"}, {hand.length - lands} other{s.mulligans ? `. ${s.mulligans} mulligan${s.mulligans === 1 ? "" : "s"} taken` : ""}{s.players.length > 2 && !s.mulligans ? ". The first mulligan is free" : ""}.</span><button className="btn" onClick={() => { setBottom([]); void act({ type: "mulligan" }); }}>Mulligan</button><button className="btn btn-primary" disabled={chosen.length !== owed} onClick={() => void act({ type: "keep", bottom: chosen })}>Keep hand</button></>}
    >
      <CardGrid s={s} ids={hand} picked={chosen} onClick={(id) => (owed ? setBottom((l) => (l.includes(id) ? l.filter((x) => x !== id) : l.length < owed ? [...l, id] : l)) : viewCard(defOf(s, s.cards[id]!)))} />
    </Sheet>
  );
}

function NoteDialog({ s, id, onClose }: { s: GameState; id: string; onClose: () => void }) {
  const [v, setV] = useState(s.cards[id]?.note ?? "");
  const save = () => { onClose(); void act({ type: "note", id, text: v.trim() }); };
  return (
    <div className="absolute inset-0 z-30 grid place-items-center bg-black/50" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="panel w-80 space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); save(); }} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <label className="block"><span className="label">Note on {nameOf(s, id)}</span><input className="input" autoFocus maxLength={60} value={v} onChange={(e) => setV(e.target.value)} /></label>
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn btn-primary">Save note</button></div>
      </form>
    </div>
  );
}

/** The stack and the log. */
function Side({ s, t, targets, onTarget }: { s: GameState; t: TableApi; targets: Set<string> | null; onTarget: (id: string) => void }) {
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    // Braces matter: newer browsers return a Promise here, which React would mistake for a cleanup function.
    void end.current?.scrollIntoView({ block: "nearest" });
  }, [s.log.length]);
  const card = (id: string): Card | undefined => s.cards[id];
  return (
    <aside className="flex w-56 flex-none flex-col border-l border-line bg-panel">
      <DropZone t={t} to={{ zone: "stack", player: YOU }} className="max-h-[55%] overflow-y-auto border-b border-line p-3" aria-label="The stack">
        <h2 className="mb-1 font-bold">Stack</h2>
        {s.mode === "rules" && (
          <label className="mb-2 flex items-center gap-2 text-sm" title="Turn this off to respond to your own triggers, for example to cast Demonic Consultation with Thassa's Oracle's trigger waiting.">
            <input type="checkbox" checked={s.autoResolve !== false} onChange={(e) => void act({ type: "autoResolve", on: e.target.checked })} /> Resolve triggers automatically
          </label>
        )}
        {!s.stack.length && <p className="text-sm text-muted">Empty</p>}
        <ol className="space-y-2">
          {[...s.stack].reverse().map((i, n) => {
            const c = card(i.cardId);
            const hot = targets?.has(i.id);
            return (
              <li key={i.id}>
                <button className={`flex w-full cursor-pointer gap-2 rounded-md border p-1.5 text-left ${hot ? "border-teal" : n === 0 ? "border-gold" : "border-line"}`} onClick={(e) => (hot ? onTarget(i.id) : s.mode === "tabletop" && c ? t.click(c.id, e) : viewCard(s.defs[i.def]!, i.face))} onContextMenu={(e) => { e.preventDefault(); if (c) t.menu(c.id, e); }}>
                  <span className="card w-10"><CardImage def={s.defs[i.def]!} face={i.face} size="small" /></span>
                  <span className="min-w-0 flex-1 leading-tight"><span className="font-medium">{i.name}</span><span className="block text-sm text-muted">{i.kind === "spell" ? (i.isCopy ? "Copy" : "Spell") : i.kind === "triggered" ? "Trigger" : "Ability"}{i.targets.some(Boolean) ? `, targeting ${i.targets.filter(Boolean).map((x) => nameOf(s, x)).join(", ")}` : ""}</span></span>
                </button>
              </li>
            );
          })}
        </ol>
      </DropZone>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <h2 className="mb-1 font-bold">Log</h2>
        <ol className="space-y-0.5 text-sm leading-snug">
          {s.log.slice(-150).map((l, i, all) => <li key={i} ref={i === all.length - 1 ? end : undefined} className={l.kind === "turn" ? "mt-2 border-t border-line pt-1 font-bold" : l.kind === "warn" ? "text-warn" : l.kind === "result" ? "font-bold text-gold" : ""}>{l.text}</li>)}
        </ol>
      </div>
    </aside>
  );
}
