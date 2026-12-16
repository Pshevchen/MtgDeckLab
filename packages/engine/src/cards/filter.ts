import type { Color, Filter } from "../types.ts";

export const CARD_TYPES = [
  "artifact", "battle", "creature", "enchantment", "instant", "land", "planeswalker", "sorcery", "kindred",
];
const PERMANENT_TYPES = ["artifact", "battle", "creature", "enchantment", "land", "planeswalker"];
const SUPERTYPES = ["basic", "legendary", "snow", "world"];
const COLOR_WORDS: Record<string, Color> = { white: "W", blue: "U", black: "B", red: "R", green: "G" };

export const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fifteen: 15, twenty: 20,
};

const IRREGULAR: Record<string, string> = {
  elves: "elf", wolves: "wolf", dwarves: "dwarf", werewolves: "werewolf", allies: "ally", mercenaries: "mercenary",
  faeries: "faerie", zombies: "zombie", sphinxes: "sphinx", foxes: "fox", phoenixes: "phoenix", sorceries: "sorcery",
  harpies: "harpy", mice: "mouse", oxen: "ox", witches: "witch", leeches: "leech", genies: "genie", pixies: "pixie",
  jellyfishes: "jellyfish", bounties: "bounty", boars: "boar", dryads: "dryad",
};

/** Capitalised words that start a sentence but are not creature or land types. */
const NOT_SUBTYPES = new Set(
  ["commander", "if", "each", "all", "when", "whenever", "choose", "that", "those", "the", "each", "any", "target", "until", "your", "you", "equipped", "enchanted", "modified", "face", "double", "multicolored", "monocolored", "player", "opponent", "this", "its", "their", "cards", "activated", "triggered", "as", "for"],
);

/** Normalises "Elves"/"Elf" to one form. Applied to both sides of a comparison, so odd stems still match. */
export function singular(word: string): string {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  return w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
}

/**
 * Parses a noun phrase such as "nonland permanent an opponent controls" into a filter.
 * Returns null when any word is not understood: a wrong filter is worse than a manual card.
 */
export function parseFilter(phrase: string): Filter | null {
  let text = phrase.trim().replace(/\s+/g, " ");
  const f: Filter = {};
  const chosen = / of the chosen type\b/i;
  if (chosen.test(text)) {
    f.chosenType = true;
    text = text.replace(chosen, "");
  }
  text = text.replace(/ on the battlefield$/i, "");
  const strip = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = text.match(re);
    if (m) {
      fn(m);
      text = text.replace(re, "").trim();
    }
  };
  strip(/ (?:that )?(?:you control|under your control)$/i, () => (f.controller = "you"));
  strip(/ (?:an opponent controls|your opponents control|you don't control|that player controls)$/i, () => (f.controller = "opponent"));
  strip(/ with mana value (\d+) or less$/i, (m) => (f.cmcMax = Number(m[1])));
  strip(/ with mana value (\d+) or greater$/i, (m) => (f.cmcMin = Number(m[1])));
  strip(/ with mana value (\d+)$/i, (m) => (f.cmcMin = f.cmcMax = Number(m[1])));
  strip(/ with power (\d+) or less$/i, (m) => (f.powerMax = Number(m[1])));
  strip(/ with power (\d+) or greater$/i, (m) => (f.powerMin = Number(m[1])));
  strip(/ with toughness (\d+) or less$/i, (m) => (f.toughnessMax = Number(m[1])));
  strip(/ with (flying|defender|haste|trample|reach|deathtouch|lifelink|vigilance)$/i, (m) => (f.keyword = m[1]!.toLowerCase()));
  strip(/ without (flying|defender|haste|trample|reach)$/i, (m) => (f.notKeyword = m[1]!.toLowerCase()));
  // The controller clause can also come before a "with" clause.
  strip(/ (?:you control)$/i, () => (f.controller = "you"));
  strip(/ (?:an opponent controls|you don't control)$/i, () => (f.controller = "opponent"));

  const words = text.replace(/,/g, " , ").split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  type Alt = { types: string[]; subtypes: string[] };
  const alts: Alt[] = [{ types: [], subtypes: [] }];
  let sawNoun = false;

  for (const raw of words) {
    const lower = raw.toLowerCase();
    const word = singular(raw);
    const alt = alts[alts.length - 1]!;
    if (lower === "," || lower === "or" || lower === "and" || lower === "and/or") {
      if (alt.types.length || alt.subtypes.length) alts.push({ types: [], subtypes: [] });
      continue;
    }
    if (lower === "other" || lower === "another") f.other = true;
    else if (lower === "nontoken") f.token = false;
    else if (word === "token") {
      f.token = true;
      sawNoun = true;
    } else if (lower === "tapped") f.tapped = true;
    else if (lower === "untapped") f.tapped = false;
    else if (lower === "attacking") f.attacking = true;
    else if (lower === "colorless") f.colorless = true;
    else if (COLOR_WORDS[lower]) (f.colors ??= []).push(COLOR_WORDS[lower]);
    else if (lower.startsWith("non") && COLOR_WORDS[lower.slice(3)]) (f.notColors ??= []).push(COLOR_WORDS[lower.slice(3)]!);
    else if (lower.startsWith("non") && CARD_TYPES.includes(lower.slice(3))) (f.notTypes ??= []).push(lower.slice(3));
    else if (lower.startsWith("non") && SUPERTYPES.includes(lower.slice(3))) (f.notSupertypes ??= []).push(lower.slice(3));
    else if (SUPERTYPES.includes(lower)) (f.supertypes ??= []).push(lower);
    else if (/^non-[A-Z][a-z'-]+$/.test(raw)) (f.notSubtypes ??= []).push(singular(raw.slice(4)));
    else if (lower === "historic") return null;
    else if (CARD_TYPES.includes(word)) {
      alt.types.push(word);
      sawNoun = true;
    } else if (word === "permanent") {
      alt.types.push("permanent");
      sawNoun = true;
    } else if (word === "card" || word === "spell") sawNoun = true;
    else if (/^[A-Z][a-z'-]+$/.test(raw) && !NOT_SUBTYPES.has(word)) {
      alt.subtypes.push(word);
      sawNoun = true;
    } else return null;
  }
  if (!sawNoun) return null;
  const real = alts.filter((a) => a.types.length || a.subtypes.length);
  // "artifact or non-Aura enchantment": the "non" belongs to one half only.
  if (f.notSubtypes && alts.length > 1) return null;
  if (real.length === 1) {
    const a = real[0]!;
    // "artifact creature" means both types; model the second as an extra condition.
    if (a.types.length > 1) f.anyOf = undefined;
    if (a.types.length > 1) return combineAll(f, a);
    if (a.types.length) f.types = a.types;
    if (a.subtypes.length === 1) f.subtypes = a.subtypes;
    else if (a.subtypes.length > 1) return null;
  } else if (real.length > 1) {
    if (real.some((a) => a.types.length > 1 || a.subtypes.length > 1)) return null;
    if (real.every((a) => a.types.length && !a.subtypes.length)) f.types = real.map((a) => a.types[0]!);
    else if (real.every((a) => a.subtypes.length)) {
      const types = new Set(real.flatMap((a) => a.types));
      if (types.size > 1) return null;
      f.subtypes = real.map((a) => a.subtypes[0]!);
      if (types.size) f.types = [...types];
    } else f.anyOf = real.map((a) => (a.types.length ? { types: a.types } : { subtypes: a.subtypes }));
  }
  return f;
}

function combineAll(f: Filter, a: { types: string[]; subtypes: string[] }): Filter | null {
  if (a.subtypes.length > 1 || a.types.length > 2) return null;
  const out: Filter = { ...f, types: [a.types[0]!], anyOf: [{ types: [a.types[1]!] }] };
  if (a.subtypes.length) out.subtypes = a.subtypes;
  return out;
}

export interface TypeInfo {
  supertypes: string[];
  types: string[];
  subtypes: string[];
}

const typeCache = new Map<string, TypeInfo>();

export function parseTypeLine(line: string): TypeInfo {
  const hit = typeCache.get(line);
  if (hit) return hit;
  const [left = "", right = ""] = line.split("—");
  const info: TypeInfo = { supertypes: [], types: [], subtypes: right.trim().split(/\s+/).filter(Boolean).map(singular) };
  for (const w of left.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    (SUPERTYPES.includes(w) ? info.supertypes : info.types).push(w);
  }
  typeCache.set(line, info);
  return info;
}

export const isPermanentType = (info: TypeInfo) => info.types.some((t) => PERMANENT_TYPES.includes(t));

export interface Characteristics {
  info: TypeInfo;
  name: string;
  colors: Color[];
  cmc: number;
  power: number | null;
  toughness: number | null;
  keywords: string[];
  isToken: boolean;
  tapped: boolean;
  attacking: boolean;
  controller: string;
  isCommander?: boolean;
}

/** `you` is the controller of the ability doing the looking. */
export function matches(f: Filter, c: Characteristics, you: string): boolean {
  const { info } = c;
  if (f.types?.length && !f.types.some((t) => (t === "permanent" ? isPermanentType(info) : info.types.includes(t)))) return false;
  if (f.notTypes?.some((t) => info.types.includes(t))) return false;
  if (f.subtypes?.length && !f.subtypes.some((t) => info.subtypes.includes(singular(t)) || (c.keywords.includes("changeling") && !NON_CREATURE_SUBTYPES.has(singular(t))))) return false;
  if (f.notSubtypes?.some((t) => info.subtypes.includes(singular(t)) || (c.keywords.includes("changeling") && !NON_CREATURE_SUBTYPES.has(singular(t))))) return false;
  if (f.supertypes?.some((t) => !info.supertypes.includes(t))) return false;
  if (f.notSupertypes?.some((t) => info.supertypes.includes(t))) return false;
  if (f.colors?.length && !f.colors.some((x) => c.colors.includes(x))) return false;
  if (f.notColors?.some((x) => c.colors.includes(x))) return false;
  if (f.colorless && c.colors.length) return false;
  if (f.controller === "you" && c.controller !== you) return false;
  if (f.controller === "opponent" && c.controller === you) return false;
  if (f.token !== undefined && f.token !== c.isToken) return false;
  if (f.tapped !== undefined && f.tapped !== c.tapped) return false;
  if (f.attacking && !c.attacking) return false;
  if (f.cmcMax !== undefined && c.cmc > f.cmcMax) return false;
  if (f.cmcMin !== undefined && c.cmc < f.cmcMin) return false;
  if (f.powerMax !== undefined && (c.power ?? 0) > f.powerMax) return false;
  if (f.powerMin !== undefined && (c.power ?? 0) < f.powerMin) return false;
  if (f.toughnessMax !== undefined && (c.toughness ?? 0) > f.toughnessMax) return false;
  if (f.keyword && !c.keywords.includes(f.keyword)) return false;
  if (f.notKeyword && c.keywords.includes(f.notKeyword)) return false;
  if (f.commander && !c.isCommander) return false;
  if (f.chosenType) return false; // must be bound to a source first, see bindFilter
  if (f.name && c.name.toLowerCase() !== f.name.toLowerCase()) return false;
  if (f.anyOf?.length && !f.anyOf.some((g) => matches(g, c, you))) return false;
  return true;
}

/** Fills in "the chosen type" from the card whose ability is looking. */
export function bindFilter(f: Filter, chosenType: string | undefined): Filter {
  if (!f.chosenType) return f;
  const { chosenType: _, ...rest } = f;
  return { ...rest, subtypes: [chosenType || "no type chosen"] };
}

/** Subtypes a changeling does not have. */
const NON_CREATURE_SUBTYPES = new Set(
  ["Plains", "Island", "Swamp", "Mountain", "Forest", "Gate", "Desert", "Locus", "Equipment", "Aura", "Vehicle", "Treasure", "Food", "Clue", "Blood", "Saga", "Shrine", "Cave", "Town"].map(singular),
);
