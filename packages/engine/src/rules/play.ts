// Playing lands, casting spells, activating abilities and paying for them.

import { bindFilter, matches } from "../cards/filter.ts";
import { parseManaCost, poolTotal, solvePayment } from "../mana.ts";
import type { ManaCost, ManaSource, Payment } from "../mana.ts";
import type { ActivatedAbility, Card, Condition, CostSpec, Filter, GameState, ManaType, StackItem } from "../types.ts";
import { MANA_TYPES, RuleError, YOU } from "../types.ts";
import { chars, commanderIdentity, countMatching, faceOf, hasKeyword, isType, matchesCard, nameOf, scriptOf, typesOf, you } from "./chars.ts";
import { changeLife, discardCards, fire, log, moveCard, newId, sacrifice } from "./core.ts";
import { legalTargets, spellItem } from "./resolve.ts";

/** A choice that is part of paying a cost: which cards to sacrifice, discard or tap. */
export interface CostPick {
  kind: "sacrifice" | "discard" | "tap";
  n: number;
  from: string[];
}

export interface PlayOption {
  kind: "land" | "cast" | "activate" | "mana";
  id: string;
  label: string;
  face: number;
  ability?: number;
  manaOption?: number;
  cost: string;
  x: boolean;
  maxX: number;
  picks: CostPick[];
  kicked?: boolean;
  /** Cast without paying its mana cost. */
  free?: boolean;
  payLife?: number;
  flashback?: boolean;
  /** Why this is not allowed right now, or null when it is. */
  reason: string | null;
}

// ---------------------------------------------------------------- mana sources

function manaOptionsOf(s: GameState, c: Card, a: ActivatedAbility): ManaType[][] {
  const e = a.effects[0];
  if (e?.op !== "addMana") return [];
  let options = e.options;
  if (e.identity) {
    const id = commanderIdentity(s) as string[];
    options = options.filter((o) => o.every((m) => id.includes(m)));
  }
  if (e.n === undefined) return options;
  let times = 0;
  if (typeof e.n === "number") times = e.n;
  else if (typeof e.n === "object") {
    if ("count" in e.n) times = countMatching(s, e.n.count, e.n.zone, c.controller, c.id) * (e.n.times ?? 1);
    else if ("stat" in e.n && e.n.of === "self") times = Math.max(0, chars(s, c)[e.n.stat] ?? 0);
    else if ("counters" in e.n) times = c.counters[e.n.counters] ?? 0;
    else if ("devotion" in e.n) {
      const color = e.n.devotion;
      times = s.battlefield.reduce((n, id) => {
        const x = s.cards[id]!;
        return x.controller === YOU ? n + parseManaCost(faceOf(s, x).manaCost).pips.filter((p) => p.colors.includes(color)).length : n;
      }, 0);
    }
  }
  return times > 0 ? options.map((o) => Array.from({ length: times }, () => o).flat()) : [];
}

const tapReady = (s: GameState, c: Card) => !c.tapped && !(isType(s, c, "creature") && c.sick && !hasKeyword(s, c, "haste"));

/** Everything that can be tapped for mana automatically. Abilities with a mana cost of their own are left to you. */
export function manaSources(s: GameState, exclude: string[] = []): ManaSource[] {
  const out: ManaSource[] = [];
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    if (c.controller !== YOU || exclude.includes(id)) continue;
    scriptOf(s, c).activated.forEach((a, ability) => {
      const k = a.cost;
      if (!a.isMana || k.mana || k.sacrifice || k.discard || k.tapOthers || k.manual || k.removeCounters || k.untap || k.exileSelf) return;
      if (!k.tap && !k.sacSelf) return;
      // Restricted mana ("Spend this mana only to ...") is never spent automatically; you can still tap it yourself.
      if (a.effects.some((e) => e.op === "manual" && /only/i.test(e.text))) return;
      if (a.condition && !conditionHolds(s, a.condition, id)) return;
      if (k.tap && !tapReady(s, c)) return;
      if (k.life && you(s).life <= k.life) return;
      const penalty = (k.sacSelf ? 5 : 0) + (k.life ? 3 : 0) + (a.effects.length > 1 ? 2 : 0) + (isType(s, c, "creature") ? 0.5 : 0);
      manaOptionsOf(s, c, a).forEach((produces, option) => out.push({ id, ability, option, produces, penalty }));
    });
  }
  return out;
}

/** Produces mana from one ability and applies its side effects (pain lands, Treasure). */
function activateMana(s: GameState, id: string, ability: number, option: number) {
  const c = s.cards[id]!;
  const a = scriptOf(s, c).activated[ability]!;
  const produced = manaOptionsOf(s, c, a)[option];
  if (!produced) throw new RuleError("That ability can't make mana right now.");
  if (a.cost.tap) c.tapped = true;
  if (a.cost.life) changeLife(s, YOU, -a.cost.life);
  for (const m of produced) s.pool[m]++;
  for (const e of a.effects.slice(1)) {
    if (e.op === "damage" && e.to === "you" && typeof e.n === "number") changeLife(s, YOU, -e.n);
    else if (e.op === "loseLife" && e.who === "you" && typeof e.n === "number") changeLife(s, YOU, -e.n);
    else if (e.op === "manual") log(s, `${nameOf(s, id)}: apply by hand: ${e.text}`, "warn");
  }
  if (a.cost.sacSelf) sacrifice(s, [id]);
}

function pay(s: GameState, p: Payment) {
  for (const src of p.sources) activateMana(s, src.id, src.ability, src.option);
  for (const t of MANA_TYPES) s.pool[t] -= p.spend[t];
  if (p.life) changeLife(s, YOU, -p.life);
  if (p.sources.length) log(s, `Tapped ${p.sources.map((x) => nameOf(s, x.id)).join(", ")}.`);
}

/** Conditions that can be checked before anything is on the stack. */
function conditionHolds(s: GameState, c: Condition, source: string): boolean {
  if ("count" in c) return countMatching(s, c.count, c.zone, YOU, source) >= c.min;
  if ("handSizeMax" in c) return you(s).zones.hand.length <= c.handSizeMax;
  if ("librarySizeMax" in c) return you(s).zones.library.length <= c.librarySizeMax;
  if ("lifeMin" in c) return you(s).life >= c.lifeMin;
  return true;
}

// ---------------------------------------------------------------- costs

/** Costs offered while something resolves ("you may pay {2}"). Cards to sacrifice or discard are chosen afterwards. */
export function canPaySimple(s: GameState, k: CostSpec, source: string): boolean {
  if (k.manual || (k.life && you(s).life < k.life)) return false;
  if (costPicks(s, k, source).some((p) => p.from.length < p.n)) return false;
  return !!solvePayment(parseManaCost(k.mana), 0, s.pool, manaSources(s), you(s).life);
}

export function paySimple(s: GameState, k: CostSpec, source: string) {
  const p = solvePayment(parseManaCost(k.mana), 0, s.pool, manaSources(s), you(s).life);
  if (!p) throw new RuleError("Not enough mana.");
  pay(s, p);
  if (k.life) changeLife(s, YOU, -k.life);
  if (k.sacSelf) sacrifice(s, [source]);
}

/** The mana cost of casting `c` as `face`, after tax and reductions. */
export function castingCost(s: GameState, c: Card, face: number, o: { kicked?: boolean; flashback?: boolean } = {}): { cost: ManaCost; text: string } {
  const view: Card = { ...c, face };
  const f = faceOf(s, view);
  const script = scriptOf(s, view);
  const cost = parseManaCost(o.flashback ? (script.flashback ?? "") : f.manaCost);
  if (o.kicked && script.kicker) {
    const k = parseManaCost(script.kicker);
    cost.generic += k.generic;
    cost.pips.push(...k.pips);
    cost.x += k.x;
  }
  if (c.zone === "command") cost.generic += 2 * c.casts;
  let less = 0;
  const look = chars(s, view);
  for (const id of s.battlefield) {
    const src = s.cards[id]!;
    if (src.controller !== YOU) continue;
    for (const st of scriptOf(s, src).statics) if (st.kind === "costReduction" && matches(bindFilter(st.filter, src.chosenType), look, YOU)) less += st.n;
  }
  for (const st of script.statics) if (st.kind === "selfReduction") less += st.n * countMatching(s, st.per, st.zone, YOU, c.id);
  cost.generic = Math.max(0, cost.generic - less);
  const text = "{X}".repeat(cost.x) + (cost.generic || !cost.pips.length ? `{${cost.generic}}` : "") +
    cost.pips.map((p) => `{${[...(p.generic ? [String(p.generic)] : []), ...p.colors, ...(p.life ? ["P"] : [])].join("/")}}`).join("");
  return { cost, text: f.manaCost || o.flashback ? text : "" };
}

function maxAffordableX(s: GameState, cost: ManaCost, exclude: string[]): number {
  if (!cost.x) return 0;
  const sources = manaSources(s, exclude);
  let best = 0;
  for (let x = 1; x <= 60; x++) {
    if (!solvePayment(cost, x, s.pool, sources, you(s).life)) break;
    best = x;
  }
  return best;
}

function costPicks(s: GameState, cost: CostSpec | undefined, sourceId: string): CostPick[] {
  const out: CostPick[] = [];
  if (!cost) return out;
  const find = (f: Filter) => s.battlefield.filter((id) => s.cards[id]!.controller === YOU && matchesCard(s, f, s.cards[id]!, YOU, sourceId));
  if (cost.sacrifice) out.push({ kind: "sacrifice", n: cost.sacrifice.n, from: find(cost.sacrifice.filter) });
  if (cost.tapOthers) out.push({ kind: "tap", n: cost.tapOthers.n, from: find(cost.tapOthers.filter).filter((id) => id !== sourceId || !cost.tap) });
  if (cost.discard) out.push({ kind: "discard", n: cost.discard, from: you(s).zones.hand.filter((id) => id !== sourceId) });
  return out;
}

function checkCostPicks(picks: CostPick[], ids: string[]): void {
  for (const p of picks) {
    const mine = ids.filter((id) => p.from.includes(id));
    if (mine.length !== p.n) throw new RuleError(`Choose ${p.n} to ${p.kind} as a cost.`);
  }
}

function payPicks(s: GameState, picks: CostPick[], ids: string[]) {
  for (const p of picks) {
    const mine = ids.filter((id) => p.from.includes(id));
    if (p.kind === "sacrifice") sacrifice(s, mine);
    else if (p.kind === "discard") discardCards(s, mine);
    else for (const id of mine) s.cards[id]!.tapped = true;
  }
}

// ---------------------------------------------------------------- timing

const inMain = (s: GameState) => s.step === "main1" || s.step === "main2";

function busy(s: GameState): string | null {
  if (s.phase === "mulligan") return "Keep your opening hand first.";
  if (s.phase === "over") return "The game is over.";
  if (s.pending) return "Finish the current choice first.";
  return null;
}

function sorceryTiming(s: GameState): string | null {
  if (!inMain(s)) return "Only during one of your main phases.";
  if (s.stack.length) return "Only when the stack is empty.";
  return null;
}

export function landLimit(s: GameState): number {
  let n = 1;
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    if (c.controller === YOU) for (const st of scriptOf(s, c).statics) if (st.kind === "extraLand") n += st.n;
  }
  return n;
}

// ---------------------------------------------------------------- what can be done with a card

export function playOptions(s: GameState, id: string): PlayOption[] {
  const c = s.cards[id];
  if (!c || s.mode !== "rules") return [];
  const out: PlayOption[] = [];
  const blocked = busy(s);
  const def = s.defs[c.def]!;
  const castable = c.owner === YOU && (c.zone === "hand" || (c.zone === "command" && c.isCommander) || c.zone === "graveyard" || c.zone === "exile");

  if (castable) {
    const faces = ["modal_dfc", "split", "adventure"].includes(def.layout) && c.zone !== "graveyard" ? def.faces.map((_, i) => i) : [0];
    for (const face of faces) {
      if (c.zone === "exile" && !(c.onAdventure && face === 0)) continue;
      const view: Card = { ...c, face };
      const f = faceOf(s, view);
      const info = typesOf(s, view);
      const script = scriptOf(s, view);
      if (c.zone === "graveyard" && !script.flashback) continue;

      if (info.types.includes("land")) {
        if (c.zone !== "hand") continue;
        const reason = blocked ?? sorceryTiming(s) ?? (s.landsPlayed >= landLimit(s) ? "You already played a land this turn." : null);
        const base: PlayOption = { kind: "land", id, face, label: `Play ${f.name}`, cost: "", x: false, maxX: 0, picks: [], reason };
        if (script.entersTapped && typeof script.entersTapped === "object" && "unlessLife" in script.entersTapped) {
          const life = script.entersTapped.unlessLife;
          out.push({ ...base, label: `Play ${f.name} untapped, pay ${life} life`, payLife: life, reason: reason ?? (you(s).life < life ? "Not enough life." : null) });
          out.push({ ...base, label: `Play ${f.name} tapped` });
        } else out.push(base);
        continue;
      }

      const commanderOut = s.battlefield.some((x) => s.cards[x]!.isCommander && s.cards[x]!.controller === YOU);
      const variants = [
        ...(script.freeWithCommander && commanderOut ? [{ kicked: false, free: true }] : []), { kicked: false, free: false }, ...(script.kicker ? [{ kicked: true, free: false }] : []),
      ];
      for (const v of variants) {
        const flashback = c.zone === "graveyard";
        const { cost, text } = castingCost(s, c, face, { ...v, flashback });
        const picks = costPicks(s, script.additionalCost, id);
        const instant = info.types.includes("instant") || script.keywords.includes("flash");
        let reason = blocked ?? (instant ? null : sorceryTiming(s));
        if (!reason && !f.manaCost && !flashback) reason = "This card has no mana cost, so it can't be cast normally.";
        if (!reason && !v.free && !solvePayment(cost, 0, s.pool, manaSources(s), you(s).life)) reason = `Not enough mana for ${text}.`;
        if (!reason && picks.some((p) => p.from.length < p.n)) reason = `Nothing to ${picks.find((p) => p.from.length < p.n)!.kind} for the additional cost.`;
        const specs = info.types.includes("instant") || info.types.includes("sorcery") ? (script.spell?.targets ?? []) : script.enchant ? [script.enchant] : [];
        if (!reason && specs.some((t) => !t.optional && !legalTargets(s, t, YOU, id).length)) reason = "There is no legal target.";
        const how = v.free ? " for free (you control a commander)" : c.zone === "command" && c.casts ? ` (+${2 * c.casts} tax)` : flashback ? " (flashback)" : v.kicked ? " (kicked)" : "";
        out.push({
          kind: "cast", id, face, label: `Cast ${f.name}${how}`, cost: v.free ? "" : text, x: cost.x > 0 && !v.free, maxX: reason || v.free ? 0 : maxAffordableX(s, cost, []), picks, reason,
          ...(v.kicked ? { kicked: true } : {}), ...(v.free ? { free: true } : {}), ...(flashback ? { flashback } : {}),
        });
      }
    }
  }

  if (c.controller === YOU && ["battlefield", "hand", "graveyard"].includes(c.zone)) {
    scriptOf(s, c).activated.forEach((a, ability) => {
      if (a.zone !== c.zone) return;
      if (a.isMana && !a.cost.mana) {
        const usable = manaOptionsOf(s, c, a);
        usable.forEach((m, manaOption) => {
          const reason = blocked && !s.pending ? blocked : manaReason(s, c, a);
          const label = `Add ${m.length > 4 ? `${m.length} × {${m[0]}}` : m.map((x) => `{${x}}`).join("")}`;
          out.push({ kind: "mana", id, face: c.face, ability, manaOption, label, cost: "", x: false, maxX: 0, picks: costPicks(s, a.cost, id), reason });
        });
        return;
      }
      const cost = parseManaCost(a.cost.mana);
      const picks = costPicks(s, a.cost, id);
      const reason = blocked ?? activationReason(s, c, a, ability, cost, picks);
      const x = cost.x > 0 || a.cost.loyalty === "-X";
      out.push({
        kind: "activate", id, face: c.face, ability, label: a.text, cost: a.cost.mana, x,
        maxX: reason ? 0 : a.cost.loyalty === "-X" ? (c.counters["loyalty"] ?? 0) : maxAffordableX(s, cost, a.cost.tap ? [id] : []), picks, reason,
      });
    });
  }
  return out;
}

function manaReason(s: GameState, c: Card, a: ActivatedAbility): string | null {
  if (a.condition && !conditionHolds(s, a.condition, c.id)) return "Its condition isn't met.";
  if (a.cost.tap && c.tapped) return "It is already tapped.";
  if (a.cost.tap && !tapReady(s, c)) return "It has summoning sickness.";
  if (a.cost.removeCounters && (c.counters[a.cost.removeCounters.kind] ?? 0) < a.cost.removeCounters.n) return "Not enough counters.";
  return null;
}

function activationReason(s: GameState, c: Card, a: ActivatedAbility, index: number, cost: ManaCost, picks: CostPick[]): string | null {
  const k = a.cost;
  if (a.sorcery) {
    const t = sorceryTiming(s);
    if (t) return t;
  }
  if (a.oncePerTurn && c.usedAbilities.includes(`a${index}`)) return "Only once each turn.";
  if (k.loyalty !== undefined) {
    if (c.usedAbilities.includes("loyalty")) return "This planeswalker already used an ability this turn.";
    if (typeof k.loyalty === "number" && k.loyalty < 0 && (c.counters["loyalty"] ?? 0) < -k.loyalty) return "Not enough loyalty.";
  }
  const m = manaReason(s, c, a);
  if (m) return m;
  if (k.untap && !c.tapped) return "It is not tapped.";
  if (k.life && you(s).life < k.life) return "Not enough life.";
  if (picks.some((p) => p.from.length < p.n)) return `Nothing to ${picks.find((p) => p.from.length < p.n)!.kind} for the cost.`;
  const exclude = k.tap || k.sacSelf ? [c.id] : [];
  if (!solvePayment(cost, 0, s.pool, manaSources(s, exclude), you(s).life)) return `Not enough mana for ${k.mana}.`;
  if (a.targets.some((t) => !t.optional && !legalTargets(s, t, YOU, c.id).length)) return "There is no legal target.";
  return null;
}

// ---------------------------------------------------------------- doing it

export function playLand(s: GameState, id: string, face: number, payLife: boolean, force: boolean) {
  const option = playOptions(s, id).find((o) => o.kind === "land" && o.face === face && !!o.payLife === payLife);
  if (!option) throw new RuleError("That card can't be played as a land.");
  if (option.reason && !force) throw new RuleError(option.reason);
  if (option.payLife) changeLife(s, YOU, -option.payLife);
  s.landsPlayed++;
  log(s, `Played ${nameOf(s, id)}${option.payLife ? ` (paid ${option.payLife} life)` : ""}.`);
  moveCard(s, id, "battlefield", { face, ...(option.payLife ? { tapped: false } : {}) });
}

export interface CastInput {
  id: string;
  face: number;
  x: number;
  kicked: boolean;
  free: boolean;
  costIds: string[];
}

export function cast(s: GameState, o: CastInput, force: boolean) {
  const c = s.cards[o.id];
  if (!c) throw new RuleError("That card is gone.");
  const options = playOptions(s, o.id).filter((p) => p.kind === "cast");
  const option = options.find((p) => p.face === o.face && !!p.kicked === o.kicked && !!p.free === o.free);
  if (!option && !force) throw new RuleError("You can't cast that from there.");
  if (option?.reason && !force) throw new RuleError(option.reason);
  const from = c.zone;
  const flashback = from === "graveyard" && !!option?.flashback;
  const { cost } = castingCost(s, c, o.face, { kicked: o.kicked, flashback });
  const payment = o.free && option ? null : solvePayment(cost, o.x, s.pool, manaSources(s), you(s).life);
  if (!payment && !force && !(o.free && option)) throw new RuleError(`Not enough mana${o.x ? ` for X = ${o.x}` : ""}.`);
  const picks = option?.picks ?? [];
  if (!force) checkCostPicks(picks, o.costIds);

  moveCard(s, o.id, "stack", { face: o.face });
  log(s, `Cast ${nameOf(s, o.id)}${o.x ? ` with X = ${o.x}` : ""}${payment ? "" : " without paying"}.`);
  if (payment) pay(s, payment);
  payPicks(s, picks, o.costIds);
  if (from === "command") c.casts++;
  s.stack.push(spellItem(s, c, { x: o.x, kicked: o.kicked, ...(flashback ? { exileOnResolve: true } : {}) }));
  s.spellsCast++;
  fire(s, "cast", { card: c, x: o.x });
}

export interface ActivateInput {
  id: string;
  ability: number;
  x: number;
  costIds: string[];
}

export function activate(s: GameState, o: ActivateInput, force: boolean) {
  const c = s.cards[o.id];
  const a = c && scriptOf(s, c).activated[o.ability];
  if (!c || !a) throw new RuleError("That ability doesn't exist.");
  const option = playOptions(s, o.id).find((p) => p.kind === "activate" && p.ability === o.ability);
  if (!option && !force) throw new RuleError("You can't activate that from there.");
  if (option?.reason && !force) throw new RuleError(option.reason);
  const k = a.cost;
  if (k.loyalty === "-X" && o.x > (c.counters["loyalty"] ?? 0) && !force) throw new RuleError("Not enough loyalty.");
  const picks = option?.picks ?? [];
  if (!force) checkCostPicks(picks, o.costIds);
  const name = nameOf(s, o.id);

  const cost = parseManaCost(k.mana);
  const payment = solvePayment(cost, o.x, s.pool, manaSources(s, k.tap || k.sacSelf ? [c.id] : []), you(s).life);
  if (!payment && !force) throw new RuleError("Not enough mana.");
  const item: StackItem = {
    id: newId(s, "s"), kind: "activated", cardId: c.id, def: c.def, face: c.face, name, text: a.text, controller: YOU, targetSpecs: a.targets,
    targets: [], effects: [...a.effects], ...(a.modes ? { modes: a.modes } : {}), x: o.x, kicked: false, eventCard: null,
    ...(a.targets.length || a.modes ? { unannounced: true } : {}),
  };
  if (payment) pay(s, payment);
  if (k.tap) c.tapped = true;
  if (k.untap) c.tapped = false;
  if (k.life) changeLife(s, YOU, -k.life);
  if (k.loyalty !== undefined) {
    c.counters["loyalty"] = Math.max(0, (c.counters["loyalty"] ?? 0) + (k.loyalty === "-X" ? -o.x : k.loyalty));
    c.usedAbilities.push("loyalty");
  }
  if (k.removeCounters) c.counters[k.removeCounters.kind] = Math.max(0, (c.counters[k.removeCounters.kind] ?? 0) - k.removeCounters.n);
  if (a.oncePerTurn) c.usedAbilities.push(`a${o.ability}`);
  payPicks(s, picks, o.costIds);
  if (k.manual) log(s, `${name}: pay this part of the cost by hand: ${k.manual}.`, "warn");
  log(s, `Activated ${name}.`);
  if (k.sacSelf) sacrifice(s, [c.id]);
  if (k.discardSelf) discardCards(s, [c.id]);
  if (k.exileSelf) moveCard(s, c.id, "exile");

  if (a.isMana) {
    // Mana abilities with a mana cost (Signets, filter lands) resolve immediately.
    s.resolution = { item, effects: [...a.effects], chosen: [], named: null, answer: null };
    return;
  }
  s.stack.push(item);
}

export function tapForMana(s: GameState, id: string, ability: number, option: number, costIds: string[], force: boolean) {
  const c = s.cards[id];
  const a = c && scriptOf(s, c).activated[ability];
  if (!c || !a?.isMana) throw new RuleError("That is not a mana ability.");
  if (c.zone !== "battlefield" || c.controller !== YOU) throw new RuleError("You don't control that.");
  const reason = manaReason(s, c, a);
  if (reason && !force) throw new RuleError(reason);
  const picks = costPicks(s, a.cost, id);
  if (!force) checkCostPicks(picks, costIds);
  if (a.cost.removeCounters) c.counters[a.cost.removeCounters.kind] = Math.max(0, (c.counters[a.cost.removeCounters.kind] ?? 0) - a.cost.removeCounters.n);
  payPicks(s, picks, costIds);
  if (s.cards[id]) activateMana(s, id, ability, option);
  else throw new RuleError("The source is gone.");
  log(s, `${a.cost.sacSelf ? "Sacrificed" : "Tapped"} ${a ? (s.cards[id] ? nameOf(s, id) : "a token") : ""} for mana (${poolTotal(s.pool)} floating).`);
}
