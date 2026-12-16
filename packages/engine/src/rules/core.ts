// State changes shared by both modes: moving cards, drawing, life, counters, tokens, and noticing events for triggers.
// Every function here mutates the draft it is given. Triggers are only collected in rules mode.

import { bindFilter, matches } from "../cards/filter.ts";
import type { Characteristics } from "../cards/filter.ts";
import { makeRng } from "../rng.ts";
import type { Card, CardDef, GameState, LogEntry, PlayerZone, StackItem, TokenSpec, TriggerEvent, Zone } from "../types.ts";
import { YOU } from "../types.ts";
import { chars, countMatching, evalAmount, faceOf, isType, nameOf, player, scriptOf, typesOf, you } from "./chars.ts";

export function log(s: GameState, text: string, kind: LogEntry["kind"] = "info") {
  s.log.push({ turn: s.turn, text, kind });
  if (s.log.length > 400) s.log.splice(0, s.log.length - 400);
}

export const newId = (s: GameState, prefix: string) => `${prefix}${s.nextId++}`;

export function makeCard(s: GameState, defId: string, owner: string, zone: Zone, extra: Partial<Card> = {}): Card {
  const c: Card = {
    id: newId(s, "c"), def: defId, owner, controller: owner, zone, face: 0, faceDown: false, tapped: false, sick: false,
    isCommander: false, isToken: false, counters: {}, damage: 0, deathtouched: false, mods: [], attachedTo: null,
    attacking: null, blocking: null, blocked: false, casts: 0, usedAbilities: [], note: "", ...extra,
  };
  s.cards[c.id] = c;
  return c;
}

function zoneList(s: GameState, c: Card, zone: Zone): string[] | null {
  if (zone === "battlefield") return s.battlefield;
  if (zone === "stack") return null;
  return player(s, c.owner).zones[zone as PlayerZone];
}

// ---------------------------------------------------------------- triggers

export interface EventInfo {
  card?: Card;
  /** What the card looked like when the event happened. */
  look?: Characteristics;
  chapter?: number;
  /** The X paid for the card, for its own "when this enters" and "when you cast this". */
  x?: number;
  /** The zone the card came from. */
  from?: Zone;
  /** Cards that left at the same moment and still see the event. */
  batch?: string[];
}

export function fire(s: GameState, event: TriggerEvent, info: EventInfo = {}) {
  if (s.mode !== "rules" || s.phase !== "playing") return;
  const look = info.look ?? (info.card ? chars(s, info.card) : undefined);
  const watchers = new Set([...s.battlefield, ...(info.batch ?? [])]);
  // A card always sees its own casting, entering, dying and leaving.
  if (info.card) watchers.add(info.card.id);
  for (const id of watchers) {
    const src = s.cards[id];
    if (!src || src.controller !== YOU) continue;
    const { triggered } = scriptOf(s, src);
    const done = new Set<string>();
    triggered.forEach((t, i) => {
      if (t.event !== event || (t.alt && done.has(t.text))) return;
      if (t.owner && (info.card?.owner === YOU) !== (t.owner === "you")) return;
      if (t.from && (t.from === "library" ? info.from !== "library" : info.from === "battlefield")) return;
      if (event === "chapter") {
        if (src.id !== info.card?.id || !t.chapters?.includes(info.chapter ?? 0)) return;
      } else {
        const isSelf = src.id === info.card?.id;
        const onField = src.zone === "battlefield" || info.batch?.includes(src.id);
        const byFilter = () =>
          !!onField && !!t.filter && !!look && !(t.filter.other && isSelf) && matches(bindFilter(t.filter, src.chosenType), look, src.controller);
        const ok =
          t.subject === "any" ? !!onField
            : t.subject === "self" ? isSelf
              : t.subject === "linked" ? !!onField && !!info.card && !!src.linked?.includes(info.card.id)
              : t.subject === "attached" ? !!info.card && src.attachedTo === info.card.id
              : t.subject === "selfOr" ? isSelf || byFilter()
                : byFilter();
        if (!ok) return;
      }
      if (t.batch && s.triggers.some((x) => x.cardId === src.id && x.text === t.text)) return;
      done.add(t.text);
      // "Enters or attacks" is two entries of one ability, so they share "once each turn".
      const key = `t${t.oncePerTurn ? triggered.findIndex((x) => x.text === t.text) : i}`;
      if (t.oncePerTurn) {
        if (src.usedAbilities.includes(key)) return;
        src.usedAbilities.push(key);
      }
      s.triggers.push({
        id: newId(s, "s"), kind: "triggered", cardId: src.id, def: src.def, face: src.face, name: faceOf(s, src).name, text: t.text,
        controller: src.controller, targetSpecs: t.targets, targets: [], effects: t.effects, ...(t.modes ? { modes: t.modes } : {}),
        x: src.id === info.card?.id ? (info.x ?? 0) : 0, kicked: false, eventCard: info.card?.id ?? null, unannounced: true,
        ...(info.card && Object.values(info.card.counters).some((n) => n > 0) ? { eventHadCounters: true } : {}),
        ...(src.id === info.card?.id && (event === "leaves" || event === "dies") ? { linked: [...(src.linked ?? [])] } : {}),
      });
    });
  }
}

// ---------------------------------------------------------------- zones

export interface MoveOptions {
  position?: "top" | "bottom" | number;
  tapped?: boolean;
  face?: number;
  faceDown?: boolean;
  controller?: string;
  attachTo?: string | null;
  x?: number;
  kicked?: boolean;
  spent?: number;
  /** Cards leaving at the same time. */
  batch?: string[];
}

export function moveCard(s: GameState, id: string, to: Zone, o: MoveOptions = {}): void {
  const c = s.cards[id];
  if (!c) return;
  const from = c.zone;
  const leaving = from === "battlefield" && to !== "battlefield";
  const held = leaving && s.mode === "rules" ? [...(c.holds ?? [])] : [];
  if (leaving) {
    const look = chars(s, c);
    c.last = { power: look.power ?? 0, toughness: look.toughness ?? 0, cmc: look.cmc, counters: { ...c.counters } };
    const info: EventInfo = { card: c, look, ...(o.batch ? { batch: o.batch } : {}) };
    if (to === "graveyard") {
      fire(s, "dies", info);
      fire(s, "toGraveyard", { ...info, from });
    }
    fire(s, "leaves", info);
    for (const other of s.battlefield) if (s.cards[other]!.attachedTo === id) s.cards[other]!.attachedTo = null;
  }
  else if (to === "graveyard" && from !== to) fire(s, "toGraveyard", { card: c, from });
  if (from === "graveyard" && from !== to) fire(s, "leavesGraveyard", { card: c, from });

  const oldList = zoneList(s, c, from);
  const at = oldList ? oldList.indexOf(id) : -1;
  if (oldList && at >= 0) oldList.splice(at, 1);

  if (from !== to) forget(s, id);
  if (c.isToken && to !== "battlefield" && to !== "stack") {
    delete s.cards[id];
    release(s, c, held);
    return;
  }

  if (from !== to) {
    delete c.unsized;
    delete c.askHost;
    delete c.loose;
    delete c.aura;
    delete c.linked;
    delete c.holds;
    Object.assign(c, {
      tapped: false, damage: 0, deathtouched: false, attachedTo: null, attacking: null, blocking: null, blocked: false, sick: false, faceDown: false,
    });
    c.counters = {};
    c.mods = [];
    c.usedAbilities = [];
    delete c.onAdventure;
    delete c.askCommand;
    delete c.chosenType;
    delete c.askType;
    if (to === "battlefield") delete c.last;
    if (to !== "stack") c.controller = c.owner;
    if (to !== "battlefield" && to !== "stack") c.face = 0;
  }
  c.zone = to;
  if (o.face !== undefined) c.face = o.face;
  if (o.faceDown !== undefined) c.faceDown = o.faceDown;
  if (o.controller) c.controller = o.controller;

  const list = zoneList(s, c, to);
  if (list) {
    if (to === "library") {
      const pos = o.position ?? "top";
      list.splice(pos === "top" ? 0 : pos === "bottom" ? list.length : Math.max(0, Math.min(pos, list.length)), 0, id);
    } else if (typeof o.position === "number") list.splice(Math.max(0, Math.min(o.position, list.length)), 0, id);
    else list.push(id);
  }

  if (to === "battlefield" && from !== "battlefield") enterBattlefield(s, c, o);
  if (s.mode === "rules" && c.isCommander && from !== to && ["graveyard", "exile", "hand", "library"].includes(to)) c.askCommand = true;
  release(s, c, held);
}

/** A card that changes zones is a new object, so nothing refers to it any more. */
function forget(s: GameState, id: string) {
  const drop = (list: string[]) => {
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
  };
  for (const other of s.battlefield) {
    const { linked, holds } = s.cards[other]!;
    if (linked) drop(linked);
    if (holds) drop(holds);
  }
  for (const item of [...s.stack, ...s.triggers]) if (item.linked) drop(item.linked);
}

/** "Until ~ leaves the battlefield": the exiled cards come back at once, under their owners' control. */
function release(s: GameState, source: Card, held: string[]) {
  for (const id of held) {
    const c = s.cards[id];
    if (c?.zone !== "exile") continue;
    log(s, `${faceOf(s, c).name} returns from exile (${faceOf(s, source).name} left).`);
    moveCard(s, id, "battlefield", { controller: c.owner });
  }
}

function enterBattlefield(s: GameState, c: Card, o: MoveOptions) {
  const face = faceOf(s, c);
  const script = scriptOf(s, c);
  const info = typesOf(s, c);
  c.sick = true;
  c.tapped = o.tapped ?? false;
  if (o.attachTo) c.attachedTo = o.attachTo;
  else if (s.mode === "rules" && info.subtypes.includes("aura")) c[script.enchant ? "askHost" : "loose"] = true;
  if (info.types.includes("planeswalker") && face.loyalty && /^\d+$/.test(face.loyalty)) c.counters["loyalty"] = Number(face.loyalty);
  if (s.mode !== "rules") return;

  if (script.entersTapped && o.tapped === undefined) {
    const e = script.entersTapped;
    if (e === "always") c.tapped = true;
    else if ("unlessOpponents" in e) c.tapped = s.players.length - 1 < e.unlessOpponents;
    else if ("unlessHand" in e) c.tapped = !player(s, c.controller).zones.hand.some((id) => matches(e.unlessHand, chars(s, s.cards[id]!), c.controller));
    else if ("unlessCount" in e) {
      const n = countMatching(s, { ...e.unlessCount, other: true }, "battlefield", c.controller, c.id);
      c.tapped = !((e.min === undefined || n >= e.min) && (e.max === undefined || n <= e.max));
    } else {
      c.tapped = true;
      log(s, `${face.name} entered tapped. To pay ${e.unlessLife} life instead, untap it by hand.`, "warn");
    }
  }
  for (const k of script.entersCounters ?? []) {
    if (k.kicked && !o.kicked) continue;
    const n = evalAmount(s, k.n, { you: c.controller, source: c, x: o.x ?? 0, spent: o.spent ?? 0, entering: true });
    if (n > 0) c.counters[k.kind] = (c.counters[k.kind] ?? 0) + n;
  }
  // "Each other Angel you control enters with an additional +1/+1 counter on it ..."
  const look = chars(s, c);
  for (const id of s.battlefield) {
    const src = s.cards[id]!;
    if (id === c.id || src.controller !== c.controller) continue;
    for (const st of scriptOf(s, src).statics) {
      if (st.kind !== "othersEnterWith" || !matches(bindFilter(st.affects, src.chosenType), look, src.controller)) continue;
      const n = evalAmount(s, st.n, { you: src.controller, source: c, entering: true });
      if (n <= 0) continue;
      c.counters[st.counter] = (c.counters[st.counter] ?? 0) + n;
      log(s, `${face.name} enters with ${n} more ${st.counter} counter${n === 1 ? "" : "s"} (${faceOf(s, src).name}).`);
    }
  }
  if ((c.counters["+1/+1"] ?? 0) > 0) fire(s, "plusCounters", { card: c });
  if (script.chooseType && c.controller === YOU) c.askType = true;
  fire(s, "enters", { card: c, x: o.x ?? 0 });
  if (info.subtypes.includes("saga")) addLore(s, c);
  askSize(s, c);
}

/** Lines about how a card enters that the app can't do, such as "enters as a copy of". */
const ENTERS_BY_HAND = /^(?:~ enters (?:the battlefield )?with|if ~ was kicked, it enters|you may have ~ enter|(?:amplify|devour|bloodthirst|megasunburst|sunburst|riot|tribute|unleash)\b)|^as ~ enters\b.*\b(?:counters?|exile|sacrifice|becomes|power|roll|pay|discard|copy)\b/i;
const SIZE_BY_HAND = /^(?:[^—]{1,40} — )?~(?:'s (?:power|toughness)| (?:and enchanted creature each )?gets? [+-]| has power)/i;

/** Asks for what the app can't work out about a card that just entered, and keeps a 0/0 alive until it has its real size. */
function askSize(s: GameState, c: Card) {
  if (c.zone !== "battlefield") return;
  const printed = faceOf(s, c).toughness;
  const open = printed !== undefined && !(Number(printed) > 0);
  const lines = scriptOf(s, c).manual.filter((l) => ENTERS_BY_HAND.test(l) || (open && SIZE_BY_HAND.test(l)));
  if (!lines.length) return;
  if (open && (chars(s, c).toughness ?? 1) <= 0) c.unsized = true;
  if (s.phase !== "playing" || c.controller !== YOU) return;
  const text = lines.join("\n");
  s.triggers.push({
    id: newId(s, "s"), kind: "triggered", cardId: c.id, def: c.def, face: c.face, name: faceOf(s, c).name, text, controller: c.controller,
    targetSpecs: [], targets: [], effects: [{ op: "manual", text }], x: 0, kicked: false, eventCard: null, unannounced: true,
  });
}

export function addLore(s: GameState, c: Card) {
  c.counters["lore"] = (c.counters["lore"] ?? 0) + 1;
  fire(s, "chapter", { card: c, chapter: c.counters["lore"] });
}

/** The final chapter number of a Saga, or 0. */
export function lastChapter(s: GameState, c: Card): number {
  return Math.max(0, ...scriptOf(s, c).triggered.flatMap((t) => t.chapters ?? []));
}

/** Call after putting counters on a permanent, so "whenever you put +1/+1 counters on" triggers. */
export function countersPut(s: GameState, c: Card, kind: string) {
  if (kind === "+1/+1" && c.zone === "battlefield") fire(s, "plusCounters", { card: c });
}

export function shuffleLibrary(s: GameState, who = YOU) {
  makeRng(s).shuffle(player(s, who).zones.library);
}

export function draw(s: GameState, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = you(s).zones.library[0];
    if (!id) {
      s.drewFromEmpty = true;
      log(s, "Tried to draw from an empty library.", "warn");
      break;
    }
    moveCard(s, id, "hand");
    out.push(id);
    fire(s, "draw", { card: s.cards[id]! });
  }
  return out;
}

// ---------------------------------------------------------------- players

export function changeLife(s: GameState, who: string, delta: number) {
  if (!delta) return;
  player(s, who).life += delta;
  if (delta > 0 && who === YOU) fire(s, "gainLife");
}

/** Damage from a source to a player, creature or planeswalker. Returns the amount dealt. */
export function dealDamage(s: GameState, sourceId: string, targetId: string, n: number, combat = false): number {
  if (n <= 0) return 0;
  const src = s.cards[sourceId];
  const look = src ? chars(s, src) : null;
  const kw = look?.keywords ?? [];
  const p = s.players.find((x) => x.id === targetId);
  if (p) {
    if (kw.includes("infect")) p.counters["poison"] = (p.counters["poison"] ?? 0) + n;
    else changeLife(s, p.id, -n);
    if (combat && src) {
      const toxic = kw.filter((k) => k.startsWith("toxic ")).reduce((t, k) => t + Number(k.slice(6)), 0);
      if (toxic) p.counters["poison"] = (p.counters["poison"] ?? 0) + toxic;
      if (src.isCommander) p.commanderDamage[src.id] = (p.commanderDamage[src.id] ?? 0) + n;
      fire(s, "combatDamagePlayer", { card: src });
    }
  } else {
    const c = s.cards[targetId];
    if (!c || c.zone !== "battlefield") return 0;
    if (isType(s, c, "planeswalker")) c.counters["loyalty"] = Math.max(0, (c.counters["loyalty"] ?? 0) - n);
    if (isType(s, c, "creature")) {
      if (kw.includes("infect") || kw.includes("wither")) c.counters["-1/-1"] = (c.counters["-1/-1"] ?? 0) + n;
      else c.damage += n;
      if (kw.includes("deathtouch")) c.deathtouched = true;
    }
  }
  if (src && kw.includes("lifelink")) changeLife(s, src.controller, n);
  return n;
}

// ---------------------------------------------------------------- permanents

export function destroy(s: GameState, ids: string[]) {
  const going = ids.filter((id) => {
    const c = s.cards[id];
    if (!c || c.zone !== "battlefield") return false;
    if (chars(s, c).keywords.includes("indestructible")) {
      log(s, `${nameOf(s, id)} is indestructible.`);
      return false;
    }
    return true;
  });
  for (const id of going) {
    log(s, `${nameOf(s, id)} is destroyed.`);
    moveCard(s, id, "graveyard", { batch: going });
  }
}

export function sacrifice(s: GameState, ids: string[]) {
  for (const id of ids) {
    const c = s.cards[id];
    if (!c || c.zone !== "battlefield") continue;
    const look = chars(s, c);
    log(s, `${look.name} is sacrificed.`);
    fire(s, "sacrifice", { card: c, look, batch: ids });
    moveCard(s, id, "graveyard", { batch: ids });
  }
}

export function discardCards(s: GameState, ids: string[]) {
  for (const id of ids) {
    const c = s.cards[id];
    if (!c || c.zone !== "hand") continue;
    log(s, `Discarded ${nameOf(s, id)}.`);
    moveCard(s, id, "graveyard");
    fire(s, "discard", { card: c });
  }
}

export function tokenDef(spec: TokenSpec): CardDef {
  const id = `custom:${spec.name}|${spec.types}|${spec.power ?? ""}/${spec.toughness ?? ""}|${spec.colors.join("")}|${spec.keywords.join(",")}`;
  return {
    id, name: spec.name, layout: "token", cmc: 0, colors: spec.colors, colorIdentity: spec.colors, keywords: spec.keywords,
    producedMana: [], imageId: "", twoSided: false, isToken: true,
    faces: [{
      name: spec.name, manaCost: "", typeLine: spec.types, colors: spec.colors,
      oracleText: [spec.keywords.map((k, i) => (i ? k : k[0]!.toUpperCase() + k.slice(1))).join(", "), spec.text ?? ""].filter(Boolean).join("\n"),
      ...(spec.power !== undefined ? { power: String(spec.power), toughness: String(spec.toughness ?? 0) } : {}),
    }],
  };
}

export function createTokens(s: GameState, def: CardDef, n: number, controller = YOU, tapped = false): string[] {
  if (!s.defs[def.id]) s.defs[def.id] = def;
  let count = n;
  if (s.mode === "rules" && controller === YOU) {
    for (const id of s.battlefield) {
      const c = s.cards[id]!;
      if (c.controller === YOU) count *= 2 ** scriptOf(s, c).statics.filter((x) => x.kind === "doubleTokens").length;
    }
  }
  count = Math.min(count, 200);
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const c = makeCard(s, def.id, controller, "exile", { isToken: true });
    moveCard(s, c.id, "battlefield", { controller, tapped });
    ids.push(c.id);
  }
  if (count) log(s, `Created ${count} ${def.name} token${count === 1 ? "" : "s"}.`);
  return ids;
}

export function removeFromStack(s: GameState, itemId: string): StackItem | null {
  const i = s.stack.findIndex((x) => x.id === itemId);
  return i < 0 ? null : s.stack.splice(i, 1)[0]!;
}

export const isLegendary = (s: GameState, c: Card) => typesOf(s, c).supertypes.includes("legendary");
