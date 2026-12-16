// Read-only views of a game: what a card currently is, after counters, boosts and continuous effects.

import { compileFace } from "../cards/parser.ts";
import { bindFilter, CARD_TYPES, matches, parseTypeLine, singular } from "../cards/filter.ts";
import type { Characteristics } from "../cards/filter.ts";
import { parseManaCost } from "../mana.ts";
import type { Amount, Card, CardDef, CardFace, Color, CountZone, FaceScript, Filter, GameState, Player } from "../types.ts";
import { YOU } from "../types.ts";

const FACE_DOWN: CardFace = { name: "Face-down card", manaCost: "", typeLine: "Creature", oracleText: "", power: "2", toughness: "2", colors: [] };
const BLANK: FaceScript = { source: "parsed", keywords: [], activated: [], triggered: [], statics: [], noted: [], manual: [] };

export const defOf = (s: GameState, c: Card): CardDef => s.defs[c.def]!;

export function faceOf(s: GameState, c: Card): CardFace {
  if (c.faceDown) return FACE_DOWN;
  const d = defOf(s, c);
  return d.faces[c.face] ?? d.faces[0]!;
}

export const nameOf = (s: GameState, id: string | null): string => {
  if (!id) return "nothing";
  const c = s.cards[id];
  if (c) return faceOf(s, c).name;
  return s.players.find((p) => p.id === id)?.name ?? s.stack.find((i) => i.id === id)?.name ?? "a card that is gone";
};

export function scriptFor(s: GameState, defId: string, face: number): FaceScript {
  return s.scripts[`${defId}:${face}`] ?? compileFace(s.defs[defId]!, face);
}

export const scriptOf = (s: GameState, c: Card): FaceScript => (c.faceDown ? BLANK : scriptFor(s, c.def, c.face));

export const typesOf = (s: GameState, c: Card) => parseTypeLine(faceOf(s, c).typeLine);
/** Attached to another permanent, so it is shown with that one. Auras on a player or a graveyard card are not. */
export const onPermanent = (s: GameState, c: Card) => !!c.attachedTo && s.cards[c.attachedTo]?.zone === "battlefield";
export const isType = (s: GameState, c: Card, type: string) => typesOf(s, c).types.includes(type);
export const isPermanentCard = (s: GameState, c: Card) => !isType(s, c, "instant") && !isType(s, c, "sorcery");

const numeric = (v: string | undefined): number | null => (v === undefined ? null : /^-?\d+$/.test(v) ? Number(v) : 0);

/** True when the app cannot know the real toughness ("*" it doesn't understand, or a 0/0 still waiting for its size), so it never dies from 0. */
export const hasUnknownToughness = (s: GameState, c: Card) => {
  if (c.unsized) return true;
  const t = faceOf(s, c).toughness;
  if (t === undefined || /^-?\d+$/.test(t)) return false;
  // Nobody tracks a dummy's hand, so its creatures get the benefit of the doubt.
  return c.controller !== YOU || !scriptOf(s, c).statics.some((x) => x.kind === "setPT" && x.toughness !== undefined);
};

/** Characteristics without other cards' continuous effects. Used to decide what those effects apply to. */
function baseChars(s: GameState, c: Card, sized = true): Characteristics {
  const face = faceOf(s, c);
  const d = defOf(s, c);
  const keywords = [...scriptOf(s, c).keywords];
  for (const m of c.mods) keywords.push(...m.keywords);
  const plus = (c.counters["+1/+1"] ?? 0) - (c.counters["-1/-1"] ?? 0);
  let power = numeric(face.power);
  let toughness = numeric(face.toughness);
  // Not while counting for another size: that would go round in circles.
  if (sized) {
    for (const st of scriptOf(s, c).statics) {
      if (st.kind !== "setPT") continue;
      if (st.power !== undefined) power = evalAmount(s, st.power, { you: c.controller, source: c });
      if (st.toughness !== undefined) toughness = evalAmount(s, st.toughness, { you: c.controller, source: c });
    }
  }
  if (power !== null && toughness !== null) {
    for (const m of c.mods) {
      power += m.power;
      toughness += m.toughness;
    }
    power += plus;
    toughness += plus;
  }
  const ownCost = c.face > 0 && ["modal_dfc", "adventure", "split"].includes(d.layout);
  return {
    info: parseTypeLine(face.typeLine),
    name: face.name,
    colors: face.colors,
    cmc: c.faceDown || c.isToken ? 0 : ownCost ? costValue(face.manaCost) : d.cmc,
    power,
    toughness,
    keywords,
    isToken: c.isToken,
    tapped: c.tapped,
    attacking: c.attacking !== null,
    controller: c.controller,
    isCommander: c.isCommander,
  };
}

function costValue(cost: string): number {
  const p = parseManaCost(cost);
  return p.generic + p.pips.reduce((n, x) => n + (x.generic ?? 1), 0);
}

export function chars(s: GameState, c: Card): Characteristics {
  const base = baseChars(s, c);
  if (c.zone !== "battlefield") return base;
  for (const id of s.battlefield) {
    const src = s.cards[id]!;
    const statics = scriptOf(s, src).statics;
    if (!statics.length) continue;
    for (const st of statics) {
      if (st.kind !== "pump") continue;
      const applies =
        st.affects === "self" ? src.id === c.id
          : st.affects === "attached" ? src.attachedTo === c.id
            : !(st.affects.other && src.id === c.id) && matches(bindFilter(st.affects, src.chosenType), base, src.controller);
      if (!applies) continue;
      base.keywords.push(...st.keywords);
      if (base.power !== null && base.toughness !== null && base.info.types.includes("creature")) {
        base.power += evalAmount(s, st.power, { you: src.controller, source: src, other: st.affects === "attached" ? c.id : undefined });
        base.toughness += evalAmount(s, st.toughness, { you: src.controller, source: src, other: st.affects === "attached" ? c.id : undefined });
      }
    }
  }
  return base;
}

function zoneIds(s: GameState, zone: CountZone, you: string): string[] {
  if (zone === "battlefield") return s.battlefield;
  if (zone === "graveyards") return s.players.flatMap((p) => p.zones.graveyard);
  if (zone === "opponentGraveyards") return s.players.filter((p) => p.id !== you).flatMap((p) => p.zones.graveyard);
  return player(s, you).zones[zone];
}

export interface AmountContext {
  you: string;
  source?: Card | undefined;
  /** What "other" leaves out, when that is not the source: the creature an Aura or Equipment is on. */
  other?: string | undefined;
  x?: number;
  spent?: number;
  /** The source is entering right now, so it does not count itself. */
  entering?: boolean;
}

/** Every amount that does not depend on targets or on what a resolving effect refers to. Those are handled in resolve.ts. */
export function evalAmount(s: GameState, a: Amount, o: AmountContext): number {
  if (typeof a === "number") return a;
  if (a === "X") return o.x ?? 0;
  const here = o.source?.id ?? "";
  const field = (f: Filter) => s.battlefield.filter((id) => !(o.entering && id === here) && !(f.other && id === (o.other ?? here)) && matches(bindFilter(f, o.source?.chosenType), baseChars(s, s.cards[id]!, false), o.you));
  if ("count" in a) return (a.zone === "battlefield" ? field(a.count).length : countMatching(s, a.count, a.zone, o.you, here)) * (a.times ?? 1);
  if ("sum" in a) return a.sum.reduce<number>((n, x) => n + evalAmount(s, x, o), 0) * (a.times ?? 1);
  if ("counters" in a) return a.of === "self" ? (o.source?.counters[a.counters] ?? 0) : 0;
  if ("playerCounters" in a) return player(s, o.you).counters[a.playerCounters] ?? 0;
  if ("devotion" in a) return devotion(s, a.devotion);
  if ("life" in a) return player(s, o.you).life;
  if ("manaSpent" in a) return o.spent ?? 0;
  if ("colorsAmong" in a) return new Set(field(a.colorsAmong).flatMap((id) => baseChars(s, s.cards[id]!, false).colors)).size;
  if ("domain" in a) {
    const lands = field({ types: ["land"], controller: "you" }).flatMap((id) => typesOf(s, s.cards[id]!).subtypes);
    return ["plains", "island", "swamp", "mountain", "forest"].filter((t) => lands.includes(singular(t))).length;
  }
  if ("cardTypes" in a) return new Set(zoneIds(s, a.cardTypes, o.you).flatMap((id) => typesOf(s, s.cards[id]!).types).filter((t) => CARD_TYPES.includes(t))).size;
  if ("attachments" in a) return s.battlefield.filter((id) => s.cards[id]!.attachedTo === here && matches(a.attachments, baseChars(s, s.cards[id]!, false), o.you)).length;
  if ("greatest" in a) return Math.max(0, ...field(a.among).map((id) => baseChars(s, s.cards[id]!, false)[a.greatest] ?? 0));
  return 0;
}

export function countMatching(s: GameState, f: Filter, zone: CountZone, you: string, source: string): number {
  const ids = zoneIds(s, zone, you);
  const g = bindFilter(f, s.cards[source]?.chosenType);
  return ids.filter((id) => {
    if (f.other && id === source) return false;
    return matches(g, baseChars(s, s.cards[id]!, false), you);
  }).length;
}

export function matchesCard(s: GameState, f: Filter, c: Card, you: string, source: string | null): boolean {
  if (f.other && c.id === source) return false;
  return matches(bindFilter(f, source ? s.cards[source]?.chosenType : undefined), chars(s, c), you);
}

export const hasKeyword = (s: GameState, c: Card, k: string) => chars(s, c).keywords.includes(k);

export function player(s: GameState, id: string): Player {
  const p = s.players.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown player ${id}`);
  return p;
}

export const you = (s: GameState) => player(s, YOU);
export const opponents = (s: GameState) => s.players.filter((p) => p.id !== YOU && !p.lost);

export function devotion(s: GameState, color: Color): number {
  return s.battlefield.reduce((n, id) => {
    const c = s.cards[id]!;
    if (c.controller !== YOU || c.faceDown) return n;
    return n + parseManaCost(faceOf(s, c).manaCost).pips.filter((p) => p.colors.includes(color)).length;
  }, 0);
}

export function commanderIdentity(s: GameState): Color[] {
  const ids = Object.values(s.cards).filter((c) => c.isCommander && c.owner === YOU);
  return ids.length ? [...new Set(ids.flatMap((c) => defOf(s, c).colorIdentity))] : ["W", "U", "B", "R", "G"];
}
