// Read-only views of a game: what a card currently is, after counters, boosts and continuous effects.

import { compileFace } from "../cards/parser.ts";
import { bindFilter, matches, parseTypeLine } from "../cards/filter.ts";
import type { Characteristics } from "../cards/filter.ts";
import { parseManaCost } from "../mana.ts";
import type { Amount, Card, CardDef, CardFace, Color, FaceScript, Filter, GameState, Player } from "../types.ts";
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
export const isType = (s: GameState, c: Card, type: string) => typesOf(s, c).types.includes(type);
export const isPermanentCard = (s: GameState, c: Card) => !isType(s, c, "instant") && !isType(s, c, "sorcery");

const numeric = (v: string | undefined): number | null => (v === undefined ? null : /^-?\d+$/.test(v) ? Number(v) : 0);

/** True for creatures whose printed toughness is "*": the app cannot know it, so they never die from 0 toughness. */
export const hasVariableToughness = (s: GameState, c: Card) => {
  const t = faceOf(s, c).toughness;
  return t !== undefined && !/^-?\d+$/.test(t);
};

/** Characteristics without other cards' continuous effects. Used to decide what those effects apply to. */
function baseChars(s: GameState, c: Card): Characteristics {
  const face = faceOf(s, c);
  const d = defOf(s, c);
  const keywords = [...scriptOf(s, c).keywords];
  for (const m of c.mods) keywords.push(...m.keywords);
  const plus = (c.counters["+1/+1"] ?? 0) - (c.counters["-1/-1"] ?? 0);
  let power = numeric(face.power);
  let toughness = numeric(face.toughness);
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
        base.power += simpleAmount(s, st.power, src);
        base.toughness += simpleAmount(s, st.toughness, src);
      }
    }
  }
  return base;
}

/** Amounts usable in continuous effects (no targets or X). */
function simpleAmount(s: GameState, a: Amount, src: Card): number {
  if (typeof a === "number") return a;
  if (typeof a === "object" && "count" in a) return countMatching(s, a.count, a.zone, src.controller, src.id) * (a.times ?? 1);
  if (typeof a === "object" && "counters" in a) return src.counters[a.counters] ?? 0;
  return 0;
}

export function countMatching(s: GameState, f: Filter, zone: "battlefield" | "graveyard" | "hand", you: string, source: string): number {
  const ids = zone === "battlefield" ? s.battlefield : player(s, you).zones[zone];
  const g = bindFilter(f, s.cards[source]?.chosenType);
  return ids.filter((id) => {
    if (f.other && id === source) return false;
    return matches(g, baseChars(s, s.cards[id]!), you);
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
