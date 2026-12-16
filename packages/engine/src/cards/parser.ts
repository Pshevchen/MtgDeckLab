// Turns oracle text into a FaceScript. The golden rule: a sentence is either fully understood or it is manual.
// Nothing here may guess, because a wrong automatic effect is worse than asking the player.

import type {
  ActivatedAbility, Amount, CardDef, Color, Condition, CostSpec, Effect, FaceScript, Filter, ManaType, Mode, ModeChoice, Ref,
  SpellScript, TargetSpec, TokenSpec, TriggerEvent, TriggeredAbility, Who,
} from "../types.ts";
import { MANA_TYPES } from "../types.ts";
import { NUMBER_WORDS, parseFilter, parseTypeLine } from "./filter.ts";
import { BUILTIN } from "./builtin.ts";

export const STATIC_KEYWORDS = [
  "flying", "reach", "haste", "vigilance", "trample", "deathtouch", "lifelink", "first strike", "double strike", "menace",
  "indestructible", "defender", "hexproof", "shroud", "flash", "changeling", "fear", "intimidate", "skulk", "shadow",
  "horsemanship", "infect", "wither", "devoid", "toxic 1", "toxic 2", "toxic 3",
];
/** Keywords that only matter when an opponent acts, or for deck building. Safe to ignore against dummies. */
const NOTED_KEYWORDS =
  /^(ward(—| ).+|protection from .+|hexproof from .+|partner( with .+)?|choose a background|friends forever|doctor's companion|can't be countered|split second|companion —.+|banding|flanking|bushido \d+|(plains|island|swamp|mountain|forest)walk|unblockable)$/i;

const ABILITY_WORDS =
  /^(?:landfall|constellation|magecraft|raid|revolt|metalcraft|threshold|delirium|hellbent|heroic|inspired|ferocious|formidable|morbid|battalion|bloodrush|channel|domain|eminence|enrage|fateful hour|imprint|lieutenant|parley|rally|spell mastery|undergrowth|addendum|adamant|alliance|celebration|chroma|coven|corrupted|converge|descend \d+|fathomless descent|grandeur|kinship|pack tactics|paradox|secret council|strive|survival|sweep|tempting offer|threshold|valiant|will of the council|flurry|renew|eerie) — /i;

const N = "(a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\\d+)";
const COLOR_NAMES: Record<string, Color> = { white: "W", blue: "U", black: "B", red: "R", green: "G" };

const TOKENS: Record<string, TokenSpec> = {
  treasure: { name: "Treasure", colors: [], types: "Token Artifact — Treasure", keywords: [], text: "{T}, Sacrifice this token: Add one mana of any color." },
  food: { name: "Food", colors: [], types: "Token Artifact — Food", keywords: [], text: "{2}, {T}, Sacrifice this token: You gain 3 life." },
  clue: { name: "Clue", colors: [], types: "Token Artifact — Clue", keywords: [], text: "{2}, Sacrifice this token: Draw a card." },
  blood: { name: "Blood", colors: [], types: "Token Artifact — Blood", keywords: [], text: "{1}, {T}, Discard a card, Sacrifice this token: Draw a card." },
  gold: { name: "Gold", colors: [], types: "Token Artifact — Gold", keywords: [], text: "Sacrifice this token: Add one mana of any color." },
};
export const PREDEFINED_TOKENS = TOKENS;

interface Ctx {
  targets: TargetSpec[];
  /** What "it" / "that creature" currently means. */
  it: Ref | null;
  who: Who | null;
  isSpell: boolean;
  /** Tokens were just created, so "it" and "they" now mean those. */
  made?: boolean;
  /** The targets "them" means, after "two target ...". */
  them?: Ref[] | undefined;
}

function num(word: string): Amount | null {
  const w = word.toLowerCase();
  if (w === "x") return "X";
  if (/^\d+$/.test(w)) return Number(w);
  return NUMBER_WORDS[w] ?? null;
}

/** A multiple of an amount: "+2/+2 for each Aura". */
function scale(a: Amount, by: number): Amount {
  if (typeof a === "number") return a * by;
  if (by === 1) return a;
  if (typeof a === "object" && "count" in a) return { ...a, times: (a.times ?? 1) * by };
  return { sum: [a], times: by };
}

/** True for amounts that are always known: no X, targets or other cards an effect refers to. "greatest power" could depend on itself. */
function isSteady(a: Amount): boolean {
  if (typeof a === "number") return true;
  if (a === "X" || "stat" in a || "manaSpent" in a) return false;
  if ("sum" in a) return a.sum.every(isSteady);
  if ("greatest" in a) return a.greatest === "cmc";
  if ("counters" in a) return a.of === "self";
  return true;
}

/** "the number of creatures you control", "~'s power", "your devotion to blue". */
function parseAmount(text: string, ctx: Ctx): Amount | null {
  const t = text.trim();
  let m = t.match(/^(\d+|one|two|three) plus (.+)$/i) ?? t.match(/^(the number of .+?) plus (the number of .+)$/i);
  if (m) {
    const parts = [num(m[1]!) ?? parseAmount(m[1]!, ctx), parseAmount(m[2]!, ctx)];
    return parts[0] !== null && parts[1] != null ? { sum: parts as Amount[] } : null;
  }
  if ((m = t.match(/^twice (.+)$/i))) {
    const inner = parseAmount(m[1]!, ctx);
    return inner === null ? null : scale(inner, 2);
  }
  if ((m = t.match(/^the (?:total )?number of (.+)$/i))) return countOf(m[1]!);
  if (/^your life total$/i.test(t)) return { life: true };
  if (/^the amount of mana spent to cast (?:it|~)$/i.test(t)) return { manaSpent: true };
  if (/^x$/i.test(t)) return "X";
  if ((m = t.match(/^the greatest (power|toughness|mana value) among (.+)$/i))) {
    const among = parseFilter(m[2]!);
    return among ? { greatest: m[1]!.toLowerCase() === "mana value" ? "cmc" : (m[1]!.toLowerCase() as "power" | "toughness"), among } : null;
  }
  if ((m = t.match(/^the mana value of that spell$/i))) return ctx.it ? { stat: "cmc", of: ctx.it } : null;
  if ((m = t.match(/^(~|its|that creature|that card|that permanent|that spell|the sacrificed creature)(?:'s)? (power|toughness|mana value)$/i))) {
    if (/sacrificed/i.test(m[1]!) || (ctx.made && /^its$/i.test(m[1]!))) return null;
    const of: Ref | null = m[1] === "~" ? "self" : ctx.it;
    if (!of) return null;
    const stat = m[2]!.toLowerCase();
    // A targeted spell may already have been countered by the time this is asked.
    if (typeof of === "object" && "target" in of && ctx.targets[of.target]?.kind === "spell") return null;
    return { stat: stat === "mana value" ? "cmc" : (stat as "power" | "toughness"), of };
  }
  if ((m = t.match(/^your devotion to (white|blue|black|red|green)$/i))) return { devotion: COLOR_NAMES[m[1]!.toLowerCase()]! };
  if ((m = t.match(/^the number of (\S+) counters on ~$/i))) return { counters: m[1]!, of: "self" };
  return null;
}

function countOf(phrase: string): Amount | null {
  const own = phrase.match(/^(experience|poison) counters? you have$/i);
  if (own) return { playerCounters: own[1]!.toLowerCase() };
  // Which opponent that is would have to be remembered; "opponent" alone means all of them.
  if (/\bthat player\b/i.test(phrase)) return null;
  // "land you control and each land card in your graveyard"
  const both = phrase.match(/^(.+?),? and (?:for )?each (.+)$/i);
  if (both) {
    const parts = [countOf(both[1]!), countOf(both[2]!)];
    return parts[0] !== null && parts[1] !== null ? { sum: parts as Amount[] } : null;
  }
  if (/^basic land types? among lands you control$/i.test(phrase)) return { domain: true };
  if (/^mana spent to cast (?:it|~)$/i.test(phrase)) return { manaSpent: true };
  const where = { your: "graveyard", all: "graveyards", "your opponents'": "opponentGraveyards" } as const;
  let g = phrase.match(/^card types? among cards in (your|all|your opponents') graveyards?$/i);
  if (g) return { cardTypes: where[g[1]!.toLowerCase() as keyof typeof where] };
  if ((g = phrase.match(/^(.+? cards?) in (all|your opponents') graveyards$/i))) {
    const f = parseFilter(g[1]!);
    return f ? { count: f, zone: where[g[2]!.toLowerCase() as keyof typeof where] } : null;
  }
  if ((g = phrase.match(/^colors? among (.+ you control)$/i))) {
    const f = parseFilter(g[1]!);
    return f ? { colorsAmong: f } : null;
  }
  if ((g = phrase.match(/^(.+) attached to ~$/i))) {
    const f = parseFilter(g[1]!);
    return f && !f.other ? { attachments: f } : null;
  }
  let m = phrase.match(/^(\+1\/\+1|[a-z]+) counters? on ~$/i);
  if (m) return { counters: m[1]!, of: "self" };
  if ((m = phrase.match(/^(.+?)s? in your graveyard$/i))) {
    const f = parseFilter(m[1]!);
    return f ? { count: f, zone: "graveyard" } : null;
  }
  if (/^cards? in your hand$/i.test(phrase)) return { count: {}, zone: "hand" };
  const f = parseFilter(phrase);
  return f && (f.controller || / on the battlefield$/i.test(phrase)) ? { count: f, zone: "battlefield" } : null;
}

// ---------------------------------------------------------------- objects and players

function parseObject(text: string, ctx: Ctx): Ref[] | null {
  const t = text.trim();
  if (t === "~") return ["self"];
  if (ctx.made && /^(it|them|they|those creatures|(?:the|that|those) tokens?)$/i.test(t)) return ["chosen"];
  // "Them" after several targets means all of them, and is only clear when they were named together.
  if (/^(them|they|those (?:creatures|cards|permanents|lands|artifacts))$/i.test(t) && ctx.targets.length > 1 && ctx.it && typeof ctx.it === "object" && "target" in ctx.it) return ctx.them ?? null;
  if (/^(it|that creature|that permanent|that card|that artifact|that land|them|those creatures|the token|that token)$/i.test(t)) return ctx.it ? [ctx.it] : null;
  // Checked for the whole card at the end (linkUp): there must be exactly one effect this can refer to.
  if (/^the exiled cards?$|^the (?:creature|card|permanent) (?:put onto the battlefield|exiled) with ~$/i.test(t)) return ["linked"];
  if (/^(enchanted|equipped) (creature|permanent|land|artifact)$/i.test(t)) return ["attached"];
  let m = t.match(/^(?:all|each) (.+)$/i);
  if (m) {
    const f = parseFilter(m[1]!);
    return f ? [{ all: f }] : null;
  }
  return parseTarget(t, ctx);
}

function addTarget(ctx: Ctx, spec: TargetSpec): Ref {
  ctx.targets.push(spec);
  ctx.them = undefined;
  const ref: Ref = { target: ctx.targets.length - 1 };
  ctx.it = ref;
  return ref;
}

function parseTarget(t: string, ctx: Ctx): Ref[] | null {
  if (/^any target$/i.test(t)) return [addTarget(ctx, { text: "any target", kind: "any" })];
  let m = t.match(new RegExp(`^(up to )?(?:${N} )?(other |another )?target (.+)$`, "i"));
  if (!m) return null;
  const optional = !!m[1];
  const count = m[2] ? num(m[2]) : 1;
  if (typeof count !== "number") return null;
  let noun = m[4]!;
  if (/^(player|opponent)$/i.test(noun)) {
    return [addTarget(ctx, { text: `target ${noun}`, kind: noun.toLowerCase() as "player" | "opponent", optional })];
  }
  let kind: TargetSpec["kind"] = "permanent";
  if ((m = noun.match(/^(.+?) (?:from|in) (your|a|any) graveyard$/i))) {
    kind = "graveyard";
    noun = m[1]! + (m[2]!.toLowerCase() === "your" ? " you control" : "");
  } else if (/\bspell\b/i.test(noun)) {
    if (/\bspell or\b|\bpermanent\b|\bability\b/i.test(noun)) return null;
    kind = "spell";
  }
  else if (/\bcards?\b/i.test(noun)) return null;
  const filter = parseFilter((/^(up to )?(\S+ )?(other |another )/i.test(t) ? "other " : "") + noun);
  if (!filter) return null;
  const refs: Ref[] = [];
  for (let i = 0; i < count; i++) refs.push(addTarget(ctx, { text: `target ${noun}`, kind, filter, ...(optional ? { optional } : {}) }));
  if (refs.length > 1 && refs.length === ctx.targets.length) ctx.them = refs;
  return refs;
}

const VERBS = "get|draw|discard|mill|lose|gain|sacrifice|exile|shuffle|create|scry|surveil|search|put|proliferate|win|take";

/** Splits "each opponent loses 2 life" into who and an imperative rest ("lose 2 life"). */
function splitSubject(s: string, ctx: Ctx): { who: Who; rest: string; explicit: boolean } | null {
  const table: [RegExp, () => Who | null][] = [
    [/^you (?=\w)/i, () => "you"],
    [/^each opponent /i, () => "opponents"],
    [/^each player /i, () => "each"],
    [/^target (player|opponent) /i, () => {
      const kind = /^target player/i.test(s) ? "player" : "opponent";
      const before = ctx.it;
      const ref = addTarget(ctx, { text: `target ${kind}`, kind }) as { target: number };
      ctx.it = before;
      return ref;
    }],
    [/^(?:that player|they) /i, () => ctx.who],
    [/^(?:its|that creature's|that permanent's) controller /i, () => (ctx.it ? { controllerOf: ctx.it } : null)],
  ];
  for (const [re, make] of table) {
    if (!re.test(s)) continue;
    const rest = s.replace(re, "").replace(new RegExp(`^(${VERBS})e?s\\b`, "i"), "$1");
    const who = make();
    if (!who) return null;
    ctx.who = who;
    return { who, rest, explicit: true };
  }
  const third = s.match(new RegExp(`^(${VERBS})s\\b`, "i"));
  if (third) return ctx.who ? { who: ctx.who, rest: s.replace(third[0], third[1]!), explicit: true } : null;
  return { who: "you", rest: s, explicit: false };
}

// ---------------------------------------------------------------- effects

function parseKeywordList(text: string): string[] | null {
  const words = text.toLowerCase().split(/,\s*(?:and\s+)?|\s+and\s+/).map((w) => w.trim()).filter(Boolean);
  return words.length && words.every((w) => STATIC_KEYWORDS.includes(w)) ? words : null;
}

function parseManaOptions(text: string): { options: ManaType[][]; identity?: boolean } | null {
  const t = text.trim();
  const symbols = (s: string): ManaType[] | null => {
    if (!/^(\{[WUBRGC]\})+$/.test(s)) return null;
    return [...s.matchAll(/\{(.)\}/g)].map((m) => m[1] as ManaType);
  };
  const single = symbols(t);
  if (single) return { options: [single] };
  if (/^one mana of any color$/i.test(t)) return { options: [["W"], ["U"], ["B"], ["R"], ["G"]] };
  if (/^one mana of any color in your commander's color identity$/i.test(t)) return { options: [["W"], ["U"], ["B"], ["R"], ["G"]], identity: true };
  const m = t.match(/^(two|three|four|five) mana of any one color$/i);
  if (m) {
    const n = NUMBER_WORDS[m[1]!.toLowerCase()]!;
    return { options: (["W", "U", "B", "R", "G"] as ManaType[]).map((c) => Array<ManaType>(n).fill(c)) };
  }
  const parts = t.split(/,\s*(?:or\s+)?|\s+or\s+/).map((p) => symbols(p.trim()));
  if (parts.length > 1 && parts.every((p): p is ManaType[] => !!p)) return { options: parts };
  return null;
}

/** `size` is "X" for an X/X token; the token itself then has no power or toughness yet. */
interface TokenText {
  token: TokenSpec;
  size?: Amount;
}

function parseToken(text: string): TokenText | null {
  const pre = text.match(/^(treasure|food|clue|blood|gold) tokens?$/i);
  if (pre) return { token: TOKENS[pre[1]!.toLowerCase()]! };
  const m = text.match(/^(?:(legendary) )?(\d+|X(?=\/X))\/(\d+|X) ((?:(?:white|blue|black|red|green|colorless)(?:,? and |, | ))+)((?:[A-Z][\w'-]+ )+)((?:artifact |enchantment )*)creature tokens?(?: with ([a-z, ]+))?$/);
  if (!m) return null;
  const keywords = m[7] ? parseKeywordList(m[7]) : [];
  if (!keywords) return null;
  const colors = [...m[4]!.matchAll(/white|blue|black|red|green/g)].map((c) => COLOR_NAMES[c[0]]!);
  const subtypes = m[5]!.trim();
  const extra = m[6]!.trim().split(" ").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1));
  const variable = m[2] === "X";
  if (!variable && m[3] === "X") return null;
  return {
    token: {
      name: subtypes,
      ...(variable ? {} : { power: Number(m[2]), toughness: Number(m[3]) }),
      colors,
      types: ["Token", ...(m[1] ? ["Legendary"] : []), ...extra, "Creature"].join(" ") + " — " + subtypes,
      keywords,
    },
    ...(variable ? { size: "X" as const } : {}),
  };
}

/** Tokens a card's text talks about, to offer when someone resolves it by hand. `n` is 1 when the text has no fixed number. */
export function mentionedTokens(text: string): { token: TokenSpec; variable: boolean; n: number }[] {
  const out = new Map<string, { token: TokenSpec; variable: boolean; n: number }>();
  const add = (t: TokenText, count: string | undefined) => {
    const n = count ? num(count) : 1;
    const key = JSON.stringify(t);
    if (!out.has(key)) out.set(key, { token: t.token, variable: !!t.size, n: typeof n === "number" ? n : 1 });
  };
  const creature = /(?:\b(\w+) (?:tapped )?)?((?:legendary )?(?:\d+|X)\/(?:\d+|X) (?:(?:white|blue|black|red|green|colorless|and),? )+(?:[A-Z][\w'-]+ )+(?:artifact |enchantment )*creature tokens?)(?: with ([a-z, ]+))?/g;
  for (const m of text.matchAll(creature)) {
    // The keyword list may run on into the rest of the sentence, so shorten it until it makes sense.
    let words = m[3] ?? "";
    let t: TokenText | null = null;
    while (words && !(t = parseToken(`${m[2]} with ${words}`))) words = words.replace(/(?:^|,? )[^ ]*$/, "");
    t ??= parseToken(m[2]!);
    if (t) add(t, m[1]);
  }
  for (const m of text.matchAll(/(?:\b(\w+) (?:tapped )?)?\b((?:Treasure|Food|Clue|Blood|Gold) tokens?)\b/g)) {
    const t = parseToken(m[2]!);
    if (t) add(t, m[1]);
  }
  return [...out.values()];
}

const PUT_IT = "put (?:it|that card|them|those cards|the card|the rest)";

function parseSearch(s: string): Effect[] | null {
  let m = s.match(new RegExp(
    `^search your library for (?:(up to) )?${N} (.+?)(?:,|\\s+and)?(?: reveal (?:it|that card|them|those cards|the card),?)?(?: and)? ${PUT_IT} (into your hand|onto the battlefield tapped|onto the battlefield|into your graveyard)(?:, then shuffle|\\. then shuffle|,? and shuffle)$`, "i"));
  if (m) {
    const filter = parseFilter(m[3]!.replace(/,$/, ""));
    const n = num(m[2]!);
    if (!filter || n === null) return null;
    const dest = m[4]!.toLowerCase();
    const to = dest.includes("hand") ? "hand" : dest.includes("graveyard") ? "graveyard" : "battlefield";
    return [{ op: "search", filter, n, to, ...(dest.endsWith("tapped") ? { tapped: true } : {}) }];
  }
  m = s.match(/^search your library for (?:a|an) (.+?),?(?: reveal (?:it|that card),?)?(?: and)? then shuffle and put (?:that card|the card|it) on top(?: of (?:it|your library))?$/i);
  if (m) {
    const filter = parseFilter(m[1]!.replace(/,$/, ""));
    return filter ? [{ op: "search", filter, n: 1, to: "top" }] : null;
  }
  m = s.match(/^search your library for up to two (.+?), reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle$/i);
  if (m) {
    const filter = parseFilter(m[1]!);
    return filter ? [{ op: "search", filter, n: 1, to: "battlefield", tapped: true }, { op: "search", filter, n: 1, to: "hand" }] : null;
  }
  return null;
}

/** One clause with a single verb. */
function parseClause(input: string, ctx: Ctx): Effect[] | null {
  const s = input.trim().replace(/\.$/, "");
  let m: RegExpMatchArray | null;

  const search = parseSearch(s.replace(/^you /i, ""));
  if (search) return search;

  // Effects whose subject is the source.
  if ((m = s.match(/^(?:~|it) deals? (\d+|x) damage to (.+)$/i))) return damage(num(m[1]!)!, m[2]!, ctx);
  if ((m = s.match(/^(?:~|it) deals? damage equal to (.+?) to (.+)$/i))) {
    const n = parseAmount(m[1]!, ctx);
    return n === null ? null : damage(n, m[2]!, ctx);
  }

  // Temporary boosts.
  if ((m = s.match(/^(?:until end of turn, )?(.+?) gets? ([+-](?:\d+|x))\/([+-](?:\d+|x))(?: and gains? ([a-z, ]+?))?(?: until end of turn)?(?: for each (.+))?$/i)) && /until end of turn/i.test(s)) {
    const per = m[5] ? countOf(m[5]) : 1;
    // "Each other creature" means other than the one that gets bigger, which is only known here for the source itself.
    if (per === null || (m[1] !== "~" && JSON.stringify(per).includes('"other":true'))) return null;
    return pump(m[1]!, m[2]!, m[3]!, m[4], ctx, per);
  }
  if ((m = s.match(/^(?:until end of turn, )?(.+?) gains? ([a-z, ]+?) until end of turn$/i))) {
    const keywords = parseKeywordList(m[2]!);
    const refs = keywords && pumpRefs(m[1]!, ctx);
    return refs ? refs.map((what) => ({ op: "pump", what, power: 0, toughness: 0, keywords: keywords! })) : null;
  }

  if (/^exile target player's graveyard$/i.test(s)) return [{ op: "exileGraveyard", who: addTarget(ctx, { text: "target player", kind: "player" }) as { target: number } }];
  if (/^exile all graveyards$/i.test(s)) return [{ op: "exileGraveyard", who: "each" }];
  if ((m = s.match(/^exile (.+) until ~ leaves the battlefield$/i))) {
    const refs = parseObject(m[1]!, ctx);
    return refs ? refs.map((what) => ({ op: "exile", what, until: true })) : null;
  }
  if ((m = s.match(/^(destroy|exile|tap|untap) (.+)$/i)) && !/top .*cards? of/i.test(s)) {
    const refs = parseObject(m[2]!, ctx);
    const op = m[1]!.toLowerCase() as "destroy" | "exile" | "tap" | "untap";
    return refs ? refs.map((what) => ({ op, what })) : null;
  }
  if ((m = s.match(/^(?:return (.+?) to|put (the exiled cards?) into) (?:its owner's|their owners'|their owner's|your) hands?$/i))) {
    const what = (m[1] ?? m[2])!;
    if (/from your graveyard$/i.test(what) && what.startsWith("~")) return [{ op: "bounce", what: "self" }];
    const refs = parseObject(what, ctx);
    return refs ? refs.map((what) => ({ op: "bounce", what })) : null;
  }
  if ((m = s.match(/^(?:return|put) (.+?) (?:to|onto) the battlefield( tapped)?(?: under (your|its owner's|their owners'|their owner's) control)?$/i))) {
    const owner = !!m[3] && !/^your$/i.test(m[3]);
    const refs = /^~ from your graveyard$/i.test(m[1]!) ? (["self"] as Ref[]) : parseObject(m[1]!, ctx);
    return refs ? refs.map((what) => ({ op: "returnToBattlefield", what, ...(m![2] ? { tapped: true } : {}), ...(owner ? { owner } : {}) })) : null;
  }
  if ((m = s.match(/^put (.+?) on (top|the bottom) of (?:its owner's|your|their owners') librar(?:y|ies)$/i))) {
    const refs = parseObject(m[1]!, ctx);
    return refs ? refs.map((what) => ({ op: "putOnLibrary", what, position: m![2] === "top" ? "top" : "bottom" })) : null;
  }
  if ((m = s.match(/^counter (target .+)$/i))) {
    const refs = parseTarget(m[1]!, ctx);
    return refs ? refs.map((r) => ({ op: "counterSpell", target: (r as { target: number }).target })) : null;
  }
  if ((m = s.match(new RegExp(`^put ${N} (\\+1/\\+1|-1/-1|[a-z]+) counters? on (.+)$`, "i")))) {
    const n = num(m[1]!);
    const refs = parseObject(m[3]!, ctx);
    return refs && n !== null ? refs.map((what) => ({ op: "counter", what, kind: m![2]!.toLowerCase(), n })) : null;
  }
  if ((m = s.match(/^attach (?:~|it) to (target .+)$/i)) && (/~/.test(s) || ctx.it === "self")) {
    const refs = parseTarget(m[1]!, ctx);
    return refs ? [{ op: "attach", target: (refs[0] as { target: number }).target }] : null;
  }
  if ((m = s.match(/^(.+?) fights (.+)$/i))) {
    const a = parseObject(m[1]!, ctx);
    const b = a && parseObject(m[2]!, ctx);
    return a && b ? [{ op: "fight", a: a[0]!, b: b[0]! }] : null;
  }
  if ((m = s.match(/^add (.+?)(?: for each (.+))?$/i))) {
    const eq = m[1]!.match(/^an amount of (\{[WUBRGC]\}) equal to (.+)$/i);
    if (eq) {
      const n = parseAmount(eq[2]!, ctx);
      return n === null ? null : [{ op: "addMana", options: [[eq[1]![1] as ManaType]], n }];
    }
    const o = parseManaOptions(m[1]!);
    if (!o) return null;
    if (m[2]) {
      const n = countOf(m[2]);
      return n === null ? null : [{ op: "addMana", ...o, n }];
    }
    return [{ op: "addMana", ...o }];
  }
  if (/^(?:target|up to one target) creature can't be blocked this turn$/i.test(s)) {
    const refs = parseTarget(s.replace(/ can't be blocked this turn$/i, ""), ctx);
    return refs ? refs.map((what) => ({ op: "pump", what, power: 0, toughness: 0, keywords: ["unblockable"] })) : null;
  }
  if (/^~ can't be blocked this turn$/i.test(s)) return [{ op: "pump", what: "self", power: 0, toughness: 0, keywords: ["unblockable"] }];
  if ((m = s.match(/^you may play (an|two) additional lands? this turn$/i))) return [{ op: "extraLand", n: /two/i.test(m[1]!) ? 2 : 1 }];

  // Effects with a player as subject.
  const sub = splitSubject(s, ctx);
  if (!sub) return null;
  const { who, rest } = sub;
  if ((m = rest.match(new RegExp(`^create ${N} (tapped )?(.+?)$`, "i"))) && who !== "you") {
    const token = parseToken(m[3]!);
    return token ? [{ op: "token", n: num(m[1]!)!, ...token, who, ...(m[2] ? { tapped: true } : {}) }] : null;
  }
  if ((m = rest.match(new RegExp(`^draw (?:${N} )?cards?(?: equal to (.+)| for each (.+))?$`, "i")))) {
    const n = m[2] ? parseAmount(m[2], ctx) : m[3] ? countOf(m[3]) : m[1] ? num(m[1]) : null;
    return n === null ? null : [{ op: "draw", who, n }];
  }
  if ((m = rest.match(new RegExp(`^mill ${N} cards?$`, "i")))) return [{ op: "mill", who, n: num(m[1]!)! }];
  if ((m = rest.match(/^(lose|gain) (\d+|x) life(?: for each (.+))?$/i))) {
    let n: Amount | null = num(m[2]!);
    if (m[3]) {
      const c = countOf(m[3]);
      n = c && typeof c === "object" && "count" in c && typeof n === "number" ? { ...c, times: n } : null;
    }
    return n === null ? null : [{ op: m[1]!.toLowerCase() === "lose" ? "loseLife" : "gainLife", who, n }];
  }
  if ((m = rest.match(/^(lose|gain) life equal to (.+)$/i))) {
    const n = parseAmount(m[2]!, ctx);
    return n === null ? null : [{ op: m[1]!.toLowerCase() === "lose" ? "loseLife" : "gainLife", who, n }];
  }
  if (/^discard (?:your|their) hand$/i.test(rest)) return [{ op: "discard", who, n: 0, hand: true }];
  if ((m = rest.match(new RegExp(`^discard ${N} cards?( at random)?$`, "i")))) {
    return [{ op: "discard", who, n: num(m[1]!)!, ...(m[2] ? { random: true } : {}) }];
  }
  if ((m = rest.match(new RegExp(`^exile the top (?:${N} )?cards? of (?:your|their) library$`, "i")))) {
    return [{ op: "exileTop", who, n: m[1] ? num(m[1])! : 1 }];
  }
  if ((m = rest.match(new RegExp(`^get ${N} (experience|poison) counters?$`, "i")))) return [{ op: "playerCounter", who, kind: m[2]!.toLowerCase(), n: num(m[1]!)! }];
  if (/^lose the game$/i.test(rest)) return [{ op: "lose", who }];
  if (who !== "you") return null;

  if (/^win the game$/i.test(rest)) return [{ op: "win" }];
  if (/^proliferate$/i.test(rest)) return [{ op: "proliferate" }];
  if ((m = rest.match(/^investigate( twice| three times)?$/i))) return [{ op: "token", n: !m[1] ? 1 : /twice/i.test(m[1]) ? 2 : 3, token: TOKENS.clue! }];
  if (/^shuffle(?: your library)?$/i.test(rest)) return [{ op: "shuffle" }];
  if (/^take an extra turn after this one$/i.test(rest)) return [{ op: "extraTurn" }];
  if ((m = rest.match(/^(scry|surveil) (\d+|x)$/i))) return [{ op: m[1]!.toLowerCase() as "scry" | "surveil", n: num(m[2]!)! }];
  // Choices that are not targets.
  if ((m = rest.match(new RegExp(`^untap (up to )?${N} (.+)$`, "i")))) {
    const filter = parseFilter(m[3]!);
    return filter ? [{ op: "choose", title: "untap", filter, zone: "battlefield", n: num(m[2]!)!, ...(m[1] ? { upTo: true } : {}), then: [{ op: "untap", what: "chosen" }] }] : null;
  }
  if ((m = rest.match(/^return an? (.+? you control) to its owner's hand$/i))) {
    const filter = parseFilter(m[1]!);
    return filter ? [{ op: "choose", title: "return to hand", filter, zone: "battlefield", n: 1, then: [{ op: "bounce", what: "chosen" }] }] : null;
  }
  if ((m = rest.match(/^put an? (.+?) from your hand onto the battlefield( tapped)?$/i))) {
    const filter = parseFilter(m[1]!);
    return filter ? [{ op: "choose", title: "put onto the battlefield", filter, zone: "hand", n: 1, then: [{ op: "returnToBattlefield", what: "chosen", ...(m[2] ? { tapped: true } : {}) }] }] : null;
  }
  if ((m = rest.match(/^return an? (.+?) from your graveyard to (your hand|the battlefield)( tapped)?$/i))) {
    const filter = parseFilter(m[1]!);
    const then: Effect[] = /hand/i.test(m[2]!) ? [{ op: "bounce", what: "chosen" }] : [{ op: "returnToBattlefield", what: "chosen", ...(m[3] ? { tapped: true } : {}) }];
    return filter ? [{ op: "choose", title: "return from your graveyard", filter, zone: "graveyard", n: 1, then }] : null;
  }
  if (/^sacrifice ~$/i.test(rest)) return [{ op: "sacrifice", what: "self" }];
  if ((m = rest.match(new RegExp(`^sacrifice ${N} (.+)$`, "i")))) {
    const filter = parseFilter(m[2]!);
    return filter ? [{ op: "sacrificeChoice", filter: { ...filter, controller: "you" }, n: num(m[1]!)! }] : null;
  }
  if ((m = rest.match(new RegExp(`^create ${N} (tapped )?(.+?)(?: for each (.+)|, where x is (.+))?$`, "i")))) {
    const token = parseToken(m[3]!);
    let n: Amount | null = num(m[1]!);
    if (m[4]) n = countOf(m[4]);
    if (m[5]) n = parseAmount(m[5], ctx);
    if (!token || n === null) return null;
    return [{ op: "token", n, ...token, ...(m[2] ? { tapped: true } : {}) }];
  }
  if ((m = rest.match(/^create a number of (tapped )?(.+?) equal to (.+)$/i))) {
    const token = parseToken(m[2]!);
    const n = parseAmount(m[3]!, ctx);
    return token && n !== null ? [{ op: "token", n, ...token, ...(m[1] ? { tapped: true } : {}) }] : null;
  }
  return null;
}

function damage(n: Amount, to: string, ctx: Ctx): Effect[] | null {
  const t = to.trim();
  if (/^each opponent$/i.test(t)) return [{ op: "damage", to: "opponents", n }];
  if (/^you$/i.test(t)) return [{ op: "damage", to: "you", n }];
  if (/^each player$/i.test(t)) return [{ op: "damage", to: "each", n }];
  let m = t.match(/^each creature and each player$/i);
  if (m) return [{ op: "damage", to: { all: { types: ["creature"] } }, n }, { op: "damage", to: "each", n }];
  if ((m = t.match(/^(target .+?) and (\d+) damage to you$/i))) {
    const refs = parseTarget(m[1]!, ctx);
    return refs ? [{ op: "damage", to: refs[0]!, n }, { op: "damage", to: "you", n: Number(m[2]) }] : null;
  }
  if (/^target player or planeswalker$/i.test(t)) return [{ op: "damage", to: addTarget(ctx, { text: t, kind: "player" }), n }];
  if (/^target opponent or planeswalker$/i.test(t)) return [{ op: "damage", to: addTarget(ctx, { text: t, kind: "opponent" }), n }];
  const refs = parseObject(t, ctx);
  return refs ? refs.map((r) => ({ op: "damage", to: r, n })) : null;
}

function pumpRefs(text: string, ctx: Ctx): Ref[] | null {
  const obj = parseObject(text, ctx);
  if (obj) return obj;
  // "Creatures you control get ..."
  const f = parseFilter(text);
  return f?.controller ? [{ all: f }] : null;
}

function pump(subject: string, p: string, t: string, kw: string | undefined, ctx: Ctx, per: Amount): Effect[] | null {
  if ((per !== 1 && /x/i.test(p + t)) || (/x/i.test(p + t) && p[0] !== t[0])) return null;
  const keywords = kw ? parseKeywordList(kw) : [];
  if (!keywords) return null;
  const refs = pumpRefs(subject, ctx);
  if (!refs) return null;
  const negative = p.startsWith("-") && t.startsWith("-");
  const val = (v: string): Amount => (/x/i.test(v) ? "X" : Number(v) === 0 ? 0 : scale(per, negative ? Math.abs(Number(v)) : Number(v)));
  return refs.map((what) => ({ op: "pump", what, power: val(p), toughness: val(t), keywords, ...(negative ? { negative } : {}) }));
}

function parseSentence(sentence: string, ctx: Ctx): Effect[] | null {
  const s = sentence.trim().replace(/\.$/, "").replace(/^then /i, "");
  if (!s) return [];
  const save = { targets: ctx.targets.length, it: ctx.it, who: ctx.who, made: ctx.made ?? false, them: ctx.them };
  const restore = () => {
    ctx.targets.length = save.targets;
    ctx.it = save.it;
    ctx.who = save.who;
    ctx.made = save.made;
    ctx.them = save.them;
  };

  // "..., where X is <amount>": parse with X, then fill it in.
  let m = s.match(/^(.+), where x is (.+)$/i);
  if (m) {
    const inner = parseSentence(m[1]!, ctx);
    const value = inner && parseAmount(m[2]!, ctx);
    if (inner && value !== null) return replaceX(inner, value);
    restore();
    return null;
  }
  if (/^(?:it|they|that creature|those creatures) can't be regenerated$/i.test(s)) return [];
  if ((m = s.match(/^counter (target .+?) unless its controller pays (.+)$/i))) {
    const refs = parseTarget(m[1]!, ctx);
    if (refs) return [{ op: "may", text: `its controller doesn't pay ${m[2]}. Counter it?`, effects: [{ op: "counterSpell", target: (refs[0] as { target: number }).target }] }];
    restore();
    return null;
  }
  // "Creatures you control gain trample and get +X/+X until end of turn."
  if ((m = s.match(/^(.+?) gains? ([a-z, ]+?) and gets? (\+(?:\d+|x)\/\+(?:\d+|x)) until end of turn$/i))) {
    const inner = parseClause(`${m[1]} gets ${m[3]} and gains ${m[2]} until end of turn`, ctx);
    if (inner) return inner;
    restore();
  }
  m = s.match(/^you may (.+)$/i);
  if (m && !/\bif you do\b/i.test(s) && !/^you may play /i.test(s)) {
    const inner = parseSentence(m[1]!, ctx);
    if (inner && inner.length) return [{ op: "may", text: s, effects: inner }];
    restore();
    return null;
  }
  if ((m = s.match(/^if this spell was kicked, (.+)$/i)) && !/instead/i.test(s)) {
    const inner = parseSentence(m[1]!, ctx);
    if (inner) return [{ op: "if", cond: { kicked: true }, then: inner }];
    restore();
    return null;
  }
  if ((m = s.match(/^if you control (?:(\w+) or more )?(.+?), (.+)$/i)) && !/instead/i.test(s)) {
    const f = parseFilter(m[2]!.replace(/^an? /i, "") + " you control");
    const min = m[1] ? num(m[1]) : 1;
    const inner = f && typeof min === "number" ? parseSentence(m[3]!, ctx) : null;
    if (inner && f) return [{ op: "if", cond: { count: f, zone: "battlefield", min: min as number }, then: inner }];
    restore();
    return null;
  }
  const conditional = (cond: Condition | null, rest: string): Effect[] | null => {
    const inner = cond && !/instead/i.test(s) ? parseSentence(rest, ctx) : null;
    if (inner && cond) return [{ op: "if", cond, then: inner }];
    restore();
    return null;
  };
  if ((m = s.match(/^if you have (\d+) or more life, (.+)$/i))) return conditional({ lifeMin: Number(m[1]) }, m[2]!);
  if ((m = s.match(/^if an opponent controls more (lands|creatures|artifacts|enchantments) than you, (.+)$/i))) {
    const f = parseFilter(m[1]!);
    return conditional(f ? { opponentMore: f } : null, m[2]!);
  }
  if ((m = s.match(/^if it had counters on it, (.+)$/i))) return conditional(ctx.it === "event" ? { eventHadCounters: true } : null, m[1]!);
  // Anything conditional, delayed or replacing that was not matched above is manual.
  if (/\b(instead|if|unless|would|next|until your|for as long as|choose|rather than|except|whenever|when|at the beginning)\b/i.test(s)) return null;

  const whole = parseClause(s, ctx);
  if (whole) return whole;
  restore();

  for (const sep of [/, then /gi, /, and /gi, / and /gi, /, /gi]) {
    for (const hit of s.matchAll(sep)) {
      const left = parseSentence(s.slice(0, hit.index), ctx);
      if (left?.some((x) => x.op === "token")) ctx.made = true;
      const right = left && parseSentence(s.slice(hit.index + hit[0].length), ctx);
      if (left && right) return [...left, ...right];
      restore();
    }
  }
  return null;
}

/** Replaces every "X" amount. */
function replaceX<T>(value: T, by: Amount): T {
  if (value === "X") return by as T;
  if (Array.isArray(value)) return value.map((v) => replaceX(v, by)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "text" ? v : replaceX(v, by)])) as T;
  return value;
}

/** "Each opponent loses X life[, where X is ...]. You gain life equal to the life lost this way." */
function parseDrain(text: string, ctx: Ctx): Effect[] | null {
  const m = text.match(/^each opponent loses (\d+|x) life(?:, where x is ([^.]+))?\. you gain life equal to the life lost this way$/i);
  if (!m) return null;
  const n = m[2] ? parseAmount(m[2], ctx) : num(m[1]!);
  return n === null ? null : [{ op: "drain", n }];
}

/** "You may <cost>. If you do, <effect>." */
function parseMayCost(text: string, ctx: Ctx): Effect[] | null {
  const m = text.match(/^you may (pay (?:\{[^}]+\})+|pay \d+ life|discard [^.]+|sacrifice [^.]+)\. (?:if|when) you do, ([\s\S]+)$/i);
  if (!m || /\. /.test(m[2]!)) return null;
  const cost = parseCost(m[1]!.replace(/^pay (?=\{)/i, ""));
  if (cost.manual || /^sacrifice ~/i.test(m[1]!)) return null;
  const effects = parseSentence(m[2]!, ctx);
  // Targets would have to be chosen later than the app does it, so those stay manual.
  if (!effects || ctx.targets.length) return null;
  return [{ op: "mayCost", text: `${m[1]!}?`, cost, effects }];
}

/** Patterns that span several sentences. */
function parseLookTop(text: string): Effect[] | null {
  const m = text.match(new RegExp(
    `^look at the top ${N} cards of your library\\.? (?:(you may) )?(?:put|reveal) (?:${N}|an?) (?:(.+?) )?(?:of them|from among them)(?: and put (?:it|that card))? (into your hand|onto the battlefield)(?: and|\\.|,)? (?:put )?the (?:rest|other) (?:on the bottom of your library(?: in (?:any|a random) order)?|into your graveyard)$`, "i"));
  if (!m) return null;
  const take = m[3] ? num(m[3]) : 1;
  const filter = m[4] ? parseFilter(m[4]) : {};
  if (typeof take !== "number" || !filter) return null;
  return [{
    op: "lookTop", n: num(m[1]!)!, take, to: /hand/i.test(m[5]!) ? "hand" : "battlefield",
    rest: /graveyard$/i.test(text) ? "graveyard" : "bottom", ...(m[4] ? { filter } : {}), ...(m[2] ? { optional: true } : {}),
  }];
}

export function parseEffects(text: string, it: Ref | null = null, isSpell = false): { targets: TargetSpec[]; effects: Effect[] } {
  const manual = { targets: [], effects: [{ op: "manual", text }] as Effect[] };
  const ctx: Ctx = { targets: [], it, who: null, isSpell };
  const clean = text.trim().replace(/\.$/, "");
  if (/["“]/.test(clean)) return manual;
  const look = parseLookTop(clean);
  if (look) return { targets: [], effects: look };
  for (const special of [parseDrain, parseMayCost]) {
    const e = special(clean, ctx);
    if (e) return { targets: [], effects: e };
    ctx.targets = [];
    ctx.it = it;
    ctx.who = null;
  }
  const out: Effect[] = [];
  for (const sentence of clean.split(/\.\s+/)) {
    const e = parseSentence(sentence, ctx);
    if (!e) return manual;
    if (e.some((x) => x.op === "search")) {
      ctx.it = "chosen";
      ctx.made = false;
    }
    if (e.some((x) => x.op === "token")) ctx.made = true;
    out.push(...e);
  }
  // Only known while the card itself is entering.
  if (JSON.stringify(out).includes('"manaSpent"')) return manual;
  return out.length ? { targets: ctx.targets, effects: out } : manual;
}

// ---------------------------------------------------------------- modal text

function parseModes(text: string, it: Ref | null): ModeChoice | null {
  const [head = "", ...bullets] = text.split("\n• ");
  if (!bullets.length) return null;
  const h = head.match(/^choose (one or both|one or more|any number|up to one|up to two|one|two|three)(?: —|\.| that)/i);
  if (!h || /hasn't been chosen|same mode more than once|if you|instead/i.test(head)) return null;
  const options: Mode[] = bullets.map((b) => {
    const body = b.replace(/^[^—.]{1,40} — (?=[A-Z])/, "");
    return { text: b, ...parseEffects(body, it) };
  });
  const k = h[1]!.toLowerCase();
  const [min, max] =
    k === "one" ? [1, 1] : k === "two" ? [2, 2] : k === "three" ? [3, 3] : k === "one or both" ? [1, 2]
      : k === "one or more" ? [1, options.length] : k === "up to one" ? [0, 1] : k === "up to two" ? [0, 2] : [0, options.length];
  return { min: min!, max: max!, options };
}

function parseBody(text: string, it: Ref | null): { targets: TargetSpec[]; effects: Effect[]; modes?: ModeChoice } {
  if (text.includes("\n• ")) {
    const modes = parseModes(text, it);
    return modes ? { targets: [], effects: [], modes } : { targets: [], effects: [{ op: "manual", text }] };
  }
  return parseEffects(text, it);
}

// ---------------------------------------------------------------- costs

export function parseCost(text: string): CostSpec {
  const cost: CostSpec = { mana: "" };
  const bad = (part: string) => (cost.manual = cost.manual ? `${cost.manual}, ${part}` : part);
  for (const part of text.split(/,\s*/).map((p) => p.trim())) {
    let m: RegExpMatchArray | null;
    if (/^(\{[^}]+\})+$/.test(part)) {
      for (const sym of part.match(/\{[^}]+\}/g)!) {
        if (sym === "{T}") cost.tap = true;
        else if (sym === "{Q}") cost.untap = true;
        else if (sym === "{E}") bad(part);
        else cost.mana += sym;
      }
    } else if (/^sacrifice ~$/i.test(part)) cost.sacSelf = true;
    else if (/^exile ~ from your graveyard$/i.test(part) || /^exile ~$/i.test(part)) cost.exileSelf = true;
    else if (/^discard ~$/i.test(part)) cost.discardSelf = true;
    else if ((m = part.match(/^pay (\d+) life$/i))) cost.life = Number(m[1]);
    else if ((m = part.match(new RegExp(`^discard ${N} cards?$`, "i"))) && typeof num(m[1]!) === "number") cost.discard = num(m[1]!) as number;
    else if ((m = part.match(new RegExp(`^sacrifice ${N} (.+)$`, "i")))) {
      const f = parseFilter(m[2]!);
      const n = num(m[1]!);
      if (f && typeof n === "number" && !cost.sacrifice) cost.sacrifice = { filter: { ...f, controller: "you" }, n };
      else bad(part);
    } else if ((m = part.match(new RegExp(`^tap ${N} (untapped .+)$`, "i")))) {
      const f = parseFilter(m[2]!);
      const n = num(m[1]!);
      if (f && typeof n === "number") cost.tapOthers = { filter: { ...f, controller: "you" }, n };
      else bad(part);
    } else if ((m = part.match(new RegExp(`^remove ${N} (\\S+) counters? from ~$`, "i"))) && typeof num(m[1]!) === "number") {
      cost.removeCounters = { kind: m[2]!.toLowerCase(), n: num(m[1]!) as number };
    } else bad(part);
  }
  return cost;
}

// ---------------------------------------------------------------- triggers

type Trigger = Pick<TriggeredAbility, "event" | "subject" | "filter" | "batch" | "from" | "owner" | "alt">;

/** "Whenever A, or B, or C", "When ~ enters or is put into a graveyard ...": every part has to be understood. */
function parseTriggerCondition(cond: string): Trigger[] | null {
  const whole = parseOneCondition(cond);
  if (whole) return whole;
  if (!/^when(ever)? /i.test(cond)) return null;
  for (const hit of cond.matchAll(/,? or (?:when(?:ever)? )?|,? and when(?:ever)? /gi)) {
    const left = parseTriggerCondition(cond.slice(0, hit.index));
    if (!left) continue;
    const rest = cond.slice(hit.index + hit[0].length);
    // The second part may share the first one's subject: "~ enters or [~] leaves the battlefield".
    const subject = cond.slice(0, hit.index).match(/^when(?:ever)? (.+?) (?:enters?|dies?|attacks?|leaves?|is|are|deals?)\b/i)?.[1];
    const right = parseTriggerCondition(`Whenever ${rest}`) ?? (subject ? parseTriggerCondition(`Whenever ${subject} ${rest}`) : null);
    if (right) return [...left, ...right].map((t) => ({ ...t, alt: true }));
  }
  return null;
}

/** Cards going to or leaving a graveyard, other than plain dying. */
function parseGraveyardCondition(body: string): Trigger[] | null {
  const into = body.match(/^(.+?) (?:is|are) put into (a|your|an opponent's) graveyard from (the battlefield|anywhere|your library|anywhere other than the battlefield)$/i);
  const out = into ? null : body.match(/^(.+?) leaves? your graveyard$/i);
  const subj = (into ?? out)?.[1];
  if (!subj) return null;
  const plural = /^one or more /i.test(subj);
  if (/^.+? are put |^.+? leave your/i.test(body) && !plural) return null;
  const where = into?.[3]!.toLowerCase();
  const whose = into ? into[2]!.toLowerCase() : "your";
  const base = {
    event: (out ? "leavesGraveyard" : where === "the battlefield" ? "dies" : "toGraveyard") as TriggerEvent,
    ...(where === "your library" ? { from: "library" as const } : where === "anywhere other than the battlefield" ? { from: "notBattlefield" as const } : {}),
    ...(whose === "your" ? { owner: "you" as const } : whose === "a" ? {} : { owner: "opponent" as const }),
    ...(plural ? { batch: true } : {}),
  };
  if (subj === "~") return [{ ...base, subject: "self" }];
  const filter = parseFilter(subj.replace(/^(?:a|an|one or more) /i, ""));
  if (!filter) return null;
  // Tokens are not cards.
  return [{ ...base, subject: "match", filter: /\bcards?\b/i.test(subj) ? { ...filter, token: false } : filter }];
}

function parseOneCondition(cond: string): Trigger[] | null {
  const c = cond.trim();
  const steps: [RegExp, TriggerEvent][] = [
    [/^at the beginning of (?:your|each) upkeep$/i, "upkeep"],
    [/^at the beginning of (?:your|each player's) draw step$/i, "drawStep"],
    [/^at the beginning of (?:your|each) (?:precombat|first) main phase$/i, "main1"],
    [/^at the beginning of (?:combat on your turn|each combat)$/i, "combat"],
    [/^at the beginning of (?:your|each|the) end step$/i, "end"],
  ];
  for (const [re, event] of steps) if (re.test(c)) return [{ event, subject: "any" }];
  if (!/^when(ever)? /i.test(c)) return null;
  const body = c.replace(/^when(ever)? /i, "");

  if (/^you draw a card$/i.test(body)) return [{ event: "draw", subject: "any" }];
  if (/^you gain life$/i.test(body)) return [{ event: "gainLife", subject: "any" }];
  if (/^you attack$/i.test(body)) return [{ event: "youAttack", subject: "any" }];
  if (/^you discard a card$/i.test(body)) return [{ event: "discard", subject: "any" }];
  if (/^you cast this spell$/i.test(body) || /^you cast ~$/i.test(body)) return [{ event: "cast", subject: "self" }];
  let m = body.match(/^(?:you put one or more \+1\/\+1 counters on|one or more \+1\/\+1 counters are put on) (.+)$/i);
  if (m) {
    if (m[1] === "~") return [{ event: "plusCounters", subject: "self", batch: true }];
    const filter = parseFilter(m[1]!.replace(/^another /i, "other ").replace(/^(?:a|an) /i, ""));
    return filter ? [{ event: "plusCounters", subject: "match", filter, batch: true }] : null;
  }
  m = body.match(/^you cast (?:or copy )?(?:a|an) (.+)$/i);
  if (m) {
    const filter = parseFilter(m[1]!);
    return filter && /spell/i.test(m[1]!) ? [{ event: "cast", subject: "match", filter }] : null;
  }
  if ((m = body.match(/^you sacrifice (?:a|an|another) (.+)$/i))) {
    const filter = parseFilter((/^you sacrifice another/i.test(body) ? "other " : "") + m[1]!);
    return filter ? [{ event: "sacrifice", subject: "match", filter }] : null;
  }

  const verbs: [RegExp, TriggerEvent[]][] = [
    [/ enters or attacks$/i, ["enters", "attacks"]],
    [/ enters or dies$/i, ["enters", "dies"]],
    [/ enters(?: the battlefield)?$/i, ["enters"]],
    [/ enters(?: the battlefield)? under your control$/i, ["enters"]],
    [/ dies$/i, ["dies"]],
    [/ die$/i, ["dies"]],
    [/ enter$/i, ["enters"]],
    [/ attack$/i, ["attacks"]],
    [/ deal combat damage to (?:a player|an opponent)$/i, ["combatDamagePlayer"]],
    [/ (?:is put into a graveyard from the battlefield)$/i, ["dies"]],
    [/ leaves the battlefield$/i, ["leaves"]],
    [/ attacks$/i, ["attacks"]],
    [/ deals combat damage to (?:a player|an opponent)$/i, ["combatDamagePlayer"]],
  ];
  for (const [re, events] of verbs) {
    if (!re.test(body)) continue;
    let subj = body.replace(re, "");
    if (/under your control$/i.test(body)) subj += " you control";
    const plural = /^one or more /i.test(subj);
    if (/ (?:die|enter|attack|deal combat damage to (?:a player|an opponent))$/i.test(body) && !plural) return null;
    const make = (p: Pick<TriggeredAbility, "subject" | "filter">) => events.map((event) => ({ event, ...p, ...(plural ? { batch: true } : {}) }));
    if (/^(?:equipped|enchanted) creature$/i.test(subj)) return make({ subject: "attached" });
    if (subj === "~") return make({ subject: "self" });
    if (/^the creature put onto the battlefield with ~$/i.test(subj)) return make({ subject: "linked" });
    if (/^your commander$/i.test(subj)) return make({ subject: "match", filter: { commander: true, controller: "you" } });
    const self = subj.match(/^~ or (another .+)$/i);
    const filter = parseFilter((self ? self[1]! : subj).replace(/^(?:a|an|one or more) /i, ""));
    if (!filter) return null;
    return make({ subject: self ? "selfOr" : "match", filter });
  }
  return parseGraveyardCondition(body);
}

/**
 * Animate Dead, Dance of the Dead, Necromancy: "When ~ enters, if it's on the battlefield, it loses/becomes ... Return that creature card
 * to the battlefield under your control and attach ~ to it. When ~ leaves the battlefield, that creature's controller sacrifices it."
 */
function parseReanimator(line: string): TriggeredAbility[] | null {
  const m = line.match(/^(when ~ enters, if it's on the battlefield, it (?:loses "enchant creature card in a graveyard" and gains|becomes an aura with) "enchant creature put onto the battlefield with ~\.?"\.? (?:return|put) (?:enchanted creature card|(target creature card from a graveyard)) (?:to|onto) the battlefield( tapped)? under your control and attach ~ to it\.) (when ~ leaves the battlefield, that creature's controller sacrifices it\.)$/i);
  if (!m) return null;
  const targets: TargetSpec[] = m[2] ? [{ text: "target creature card in a graveyard", kind: "graveyard", filter: { types: ["creature"] } }] : [];
  return [
    { text: m[1]!, event: "enters", subject: "self", targets, effects: [{ op: "returnToBattlefield", what: m[2] ? { target: 0 } : "attached", ...(m[3] ? { tapped: true } : {}), attach: true, link: true }] },
    { text: m[4]!, event: "leaves", subject: "self", targets: [], effects: [{ op: "sacrifice", what: "linked", byController: true }] },
  ];
}

function parseTriggered(line: string): TriggeredAbility[] | null {
  const reanimator = parseReanimator(line);
  if (reanimator) return reanimator;
  // The condition ends at the first comma that leaves a condition we understand ("a Goblin, ..." never does).
  const oncePerTurn = / (?:This ability triggers only once each turn|Do this only once each turn)\.$/i.test(line);
  const text = line.replace(/ (?:This ability triggers only once each turn|Do this only once each turn)\.$/i, "");
  for (const hit of text.matchAll(/, /g)) {
    const conds = parseTriggerCondition(text.slice(0, hit.index));
    if (!conds) continue;
    const body = text.slice(hit.index + 2);
    if (/^(?:or|and when(?:ever)?) /i.test(body)) continue; // the condition goes on: "A, or B, ..."
    return conds.map((c) => {
      // "One or more ...": only one of the cards is remembered, so "them" would be wrong.
      const it: Ref | null = c.batch && c.event !== "plusCounters" ? null : c.subject === "self" ? "self" : c.subject === "any" ? "self" : "event";
      let parsed = parseBody(body, it);
      // Only a card's own cast and enter triggers know an X (the one paid for it). Paying {X} later isn't supported.
      const json = JSON.stringify(parsed);
      const ownX = c.subject === "self" && (c.event === "enters" || c.event === "cast");
      // Only cards on the battlefield (and a card watching its own death) see events, so abilities that work from the graveyard are manual.
      const fromGraveyard = /~ from your graveyard|~ is in your graveyard/i.test(body) && !(c.subject === "self" && (c.event === "dies" || c.event === "toGraveyard"));
      if ((json.includes(':"X"') && !ownX) || /"mana":"[^"]*\{X\}/.test(json) || fromGraveyard) parsed = { targets: [], effects: [{ op: "manual", text: body }] };
      return { text: line, ...c, ...(oncePerTurn ? { oncePerTurn } : {}), ...parsed };
    });
  }
  return null;
}

// ---------------------------------------------------------------- statics

function parseStatic(line: string, out: FaceScript): boolean {
  const s = line.trim().replace(/\.$/, "");
  let m: RegExpMatchArray | null;

  if (/^~ enters tapped$/i.test(s)) {
    out.entersTapped = "always";
    return true;
  }
  if ((m = s.match(/^~ enters tapped unless (.+)$/i))) {
    const c = m[1]!;
    let k: RegExpMatchArray | null;
    if (/^you have two or more opponents$/i.test(c)) out.entersTapped = { unlessOpponents: 2 };
    else if ((k = c.match(/^you control (\w+) or more (.+)$/i)) && typeof num(k[1]!) === "number") {
      const f = parseFilter(k[2]!);
      if (!f) return false;
      out.entersTapped = { unlessCount: { ...f, controller: "you" }, min: num(k[1]!) as number };
    } else if ((k = c.match(/^you control (\w+) or fewer (.+)$/i)) && typeof num(k[1]!) === "number") {
      const f = parseFilter(k[2]!);
      if (!f) return false;
      out.entersTapped = { unlessCount: { ...f, controller: "you" }, max: num(k[1]!) as number };
    } else if ((k = c.match(/^you control (?:a|an) (.+)$/i))) {
      const f = parseFilter(k[1]!.replace(/ or an? /gi, " or "));
      if (!f) return false;
      out.entersTapped = { unlessCount: { ...f, controller: "you" }, min: 1 };
    } else return false;
    return true;
  }
  if ((m = s.match(/^as ~ enters, you may pay (\d+) life\. If you don't, it enters tapped$/i))) {
    out.entersTapped = { unlessLife: Number(m[1]) };
    return true;
  }
  if ((m = s.match(new RegExp(`^(if ~ was kicked, it|~) enters (?:the battlefield )?with (twice )?(?:${N}|a number of) (?:additional )?(\\+1/\\+1|-1/-1|[a-z]+) counters? on (?:it|him|her|~)(?: for each (.+)|, where x is (.+)| equal to (.+))?$`, "i")))) {
    const ctx: Ctx = { targets: [], it: null, who: null, isSpell: false };
    const given = m[3] ? num(m[3]) : null;
    let n: Amount | null = null;
    if (m[7]) n = m[3] ? null : parseAmount(m[7], ctx);
    else if (given === null) n = null;
    else if (m[5]) {
      const each = countOf(m[5]);
      n = each === null || typeof given !== "number" ? null : scale(each, given);
    } else if (m[6]) n = given === "X" ? parseAmount(m[6], ctx) : null;
    else n = given;
    if (n !== null && m[2]) n = scale(n, 2);
    // Only its own X and mana are known besides the steady amounts.
    const known = (a: Amount): boolean => a === "X" || (typeof a === "object" && "manaSpent" in a) || (typeof a === "object" && "sum" in a ? a.sum.every(known) : isSteady(a));
    if (n === null || !known(n)) return false;
    (out.entersCounters ??= []).push({ kind: m[4]!.toLowerCase(), n, ...(/^if/i.test(m[1]!) ? { kicked: true } : {}) });
    return true;
  }
  if ((m = s.match(/^~'s (power and toughness are each|power is|toughness is) equal to (.+?)(?: and its toughness is equal to that number plus (\d+))?$/i))) {
    const n = parseAmount(m[2]!, { targets: [], it: null, who: null, isSpell: false });
    if (n === null || !isSteady(n)) return false;
    const both = /and/i.test(m[1]!);
    if (m[3] && !/^power is/i.test(m[1]!)) return false;
    out.statics.push({
      kind: "setPT", ...(/^power/i.test(m[1]!) ? { power: n } : {}), ...(both || /^toughness/i.test(m[1]!) ? { toughness: n } : m[3] ? { toughness: { sum: [n, Number(m[3])] } } : {}), text: line,
    });
    return true;
  }
  if ((m = s.match(/^as ~ enters, you may reveal an? (.+?) card from your hand\. If you don't, ~ enters tapped$/i))) {
    const f = parseFilter(m[1]! + " card");
    if (!f) return false;
    out.entersTapped = { unlessHand: f };
    return true;
  }
  if ((m = s.match(new RegExp(`^each other (.+?) enters with ${N} additional (\\+1/\\+1) counters? on it(?: for each (.+?) you already control)?$`, "i")))) {
    const f = parseFilter(m[1]!);
    const n = num(m[2]!);
    if (!f || f.controller !== "you" || typeof n !== "number") return false;
    let amt: Amount = n;
    if (m[4]) {
      const per = parseFilter(m[4] + " you control");
      if (!per) return false;
      amt = { count: per, zone: "battlefield", ...(n === 1 ? {} : { times: n }) };
    }
    out.statics.push({ kind: "othersEnterWith", affects: { ...f, other: true }, counter: m[3]!.toLowerCase(), n: amt, text: line });
    return true;
  }
  if (/^as ~ enters, choose a creature type$/i.test(s)) {
    out.chooseType = true;
    return true;
  }
  if ((m = s.match(/^enchanted (?:creature|artifact|land|permanent)(?: (gets? [+-]\d+\/[+-]\d+) and)? doesn't untap during its controller's untap step$/i))) {
    if (m[1] && !parseStatic(`Enchanted creature ${m[1]}.`, out)) return false;
    out.statics.push({ kind: "noUntap", affects: "attached", text: line });
    return true;
  }
  if (/^~ doesn't untap during your untap step$/i.test(s)) {
    out.statics.push({ kind: "noUntap", text: line });
    return true;
  }
  if (/^if you control a commander, you may cast this spell without paying its mana cost$/i.test(s)) {
    out.freeWithCommander = true;
    return true;
  }
  if (/^~ can't be blocked$/i.test(s)) {
    out.keywords.push("unblockable");
    return true;
  }
  if (/^you have no maximum hand size$/i.test(s)) {
    out.statics.push({ kind: "noMaxHand", text: line });
    return true;
  }
  if ((m = s.match(/^you may play (an|two) additional lands? on each of your turns$/i))) {
    out.statics.push({ kind: "extraLand", n: m[1]!.toLowerCase() === "two" ? 2 : 1, text: line });
    return true;
  }
  if (/^if (?:an effect|one or more tokens) would (?:create one or more tokens|be created) under your control, (?:it creates )?twice that many(?: of those tokens)?(?: are created)? instead$/i.test(s)) {
    out.statics.push({ kind: "doubleTokens", text: line });
    return true;
  }
  if ((m = s.match(/^(.+?) (?:spells )?you cast cost \{(\d+)\} less to cast$/i)) || (m = s.match(/^(spells) you cast cost \{(\d+)\} less to cast$/i))) {
    const f = /^spells$/i.test(m[1]!) ? {} : parseFilter(m[1]!.replace(/ spells?$/i, "") + " spell");
    if (!f) return false;
    out.statics.push({ kind: "costReduction", filter: f, n: Number(m[2]), text: line });
    return true;
  }
  if ((m = s.match(/^(.+?) spells (?:you cast )?of the chosen type(?: you cast)? cost \{(\d+)\} less to cast$/i))) {
    const f = parseFilter(m[1]! + " spell");
    if (!f) return false;
    out.statics.push({ kind: "costReduction", filter: { ...f, chosenType: true }, n: Number(m[2]), text: line });
    return true;
  }
  if ((m = s.match(/^(?:this spell|~) costs \{(\d+)\} less to cast for each (.+)$/i))) {
    const c = countOf(m[2]!);
    if (!c || typeof c !== "object" || !("count" in c) || c.zone === "hand") return false;
    out.statics.push({ kind: "selfReduction", per: c.count, zone: c.zone, n: Number(m[1]), text: line });
    return true;
  }
  if (/^(?:this spell|~) can't be countered$/i.test(s) || /^(?:creatures? )?spells you (?:control|cast) can't be countered$/i.test(s)) {
    out.noted.push(line);
    return true;
  }
  // Continuous boosts: "Other Elves you control get +1/+1 and have trample."
  const affects = (subject: string): Filter | "attached" | "self" | null => {
    if (/^(equipped|enchanted) creature$/i.test(subject)) return "attached";
    if (subject === "~") return "self";
    const f = parseFilter(subject);
    return f?.controller === "you" ? f : null;
  };
  if ((m = s.match(/^(.+?) gets? ([+-]\d+)\/([+-]\d+)(?: for each (.+?))?(?: and (?:has|have) ([a-z, ]+))?$/i)) && !/until/i.test(s)) {
    const a = affects(m[1]!);
    const keywords = m[5] ? parseKeywordList(m[5]) : [];
    if (!a || !keywords) return false;
    let power: Amount = Number(m[2]);
    let toughness: Amount = Number(m[3]);
    if (m[4]) {
      const c = countOf(a === "self" ? m[4].replace(/ (on|to) it$/i, " $1 ~") : m[4]);
      if (c === null || !isSteady(c)) return false;
      power = power === 0 ? 0 : scale(c, power);
      toughness = toughness === 0 ? 0 : scale(c, toughness);
    }
    out.statics.push({ kind: "pump", affects: a, power, toughness, keywords, text: line });
    return true;
  }
  if ((m = s.match(/^(.+?) gets? ([+-])(X|0)\/([+-])(X|0)(?: and (?:has|have) ([a-z, ]+))?, where X is (.+)$/i)) && !/until/i.test(s)) {
    const a = affects(m[1]!);
    const keywords = m[6] ? parseKeywordList(m[6]) : [];
    const n = parseAmount(a === "self" ? m[7]!.replace(/ (on|to) it$/i, " $1 ~") : m[7]!, { targets: [], it: null, who: null, isSpell: false });
    if (!a || !keywords || n === null || !isSteady(n)) return false;
    const val = (sign: string, v: string): Amount => (v === "0" ? 0 : scale(n, sign === "-" ? -1 : 1));
    out.statics.push({ kind: "pump", affects: a, power: val(m[2]!, m[3]!), toughness: val(m[4]!, m[5]!), keywords, text: line });
    return true;
  }
  if ((m = s.match(/^(.+?) (?:has|have) ([a-z, ]+)$/i))) {
    const a = affects(m[1]!);
    const keywords = parseKeywordList(m[2]!);
    if (!a || !keywords) return false;
    out.statics.push({ kind: "pump", affects: a, power: 0, toughness: 0, keywords, text: line });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- whole face

/** Lower-cases, replaces self references with "~" and removes reminder text. */
export function normalizeText(def: CardDef, faceIndex: number): string {
  const face = def.faces[faceIndex]!;
  let t = face.oracleText.replace(/\s*\([^)]*\)/g, "").replace(/−/g, "-").replace(/’/g, "'");
  const names = [face.name];
  const short = face.name.split(/,| of | the /)[0]!;
  if (/legendary/i.test(face.typeLine) && short.length > 2) names.push(short);
  for (const n of names) t = t.split(n).join("~");
  t = t.replace(/\bthis (creature|land|artifact|enchantment|token|aura|equipment|card|permanent|vehicle|saga|planeswalker)\b/gi, "~");
  return t.replace(/\bthis spell\b/g, "this spell").trim();
}

function parseKeywordLine(line: string, out: FaceScript): boolean {
  const s = line.replace(/\.$/, "");
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^equip(?: —)? ?((?:\{[^}]+\})+)$/i))) {
    out.activated.push({
      text: line, cost: { mana: m[1]! }, sorcery: true, zone: "battlefield",
      targets: [{ text: "target creature you control", kind: "permanent", filter: { types: ["creature"], controller: "you" } }],
      effects: [{ op: "attach", target: 0 }],
    });
    return true;
  }
  if ((m = s.match(/^cycling ((?:\{[^}]+\})+)$/i))) {
    out.activated.push({ text: line, cost: { mana: m[1]!, discardSelf: true }, zone: "hand", targets: [], effects: [{ op: "draw", who: "you", n: 1 }] });
    return true;
  }
  if ((m = s.match(/^(basic land|plains|island|swamp|mountain|forest)cycling ((?:\{[^}]+\})+)$/i))) {
    const kind = m[1]!.toLowerCase();
    const filter: Filter = kind === "basic land" ? { types: ["land"], supertypes: ["basic"] } : { subtypes: [kind] };
    out.activated.push({ text: line, cost: { mana: m[2]!, discardSelf: true }, zone: "hand", targets: [], effects: [{ op: "search", filter, n: 1, to: "hand" }] });
    return true;
  }
  if ((m = s.match(/^flashback ((?:\{[^}]+\})+)$/i))) {
    out.flashback = m[1]!;
    return true;
  }
  if ((m = s.match(/^kicker ((?:\{[^}]+\})+)$/i))) {
    out.kicker = m[1]!;
    return true;
  }
  if ((m = s.match(/^enchant (.+)$/i))) {
    if (/^(player|opponent)$/i.test(m[1]!)) {
      out.enchant = { text: `target ${m[1]}`, kind: m[1]!.toLowerCase() as "player" | "opponent" };
      return true;
    }
    const dead = m[1]!.match(/^(.+ card) in a graveyard$/i);
    const filter = parseFilter(dead ? dead[1]! : m[1]!);
    if (dead && filter) {
      out.enchant = { text: `target ${m[1]}`, kind: "graveyard", filter };
      return true;
    }
    if (!filter) return false;
    out.enchant = { text: `target ${m[1]}`, kind: "permanent", filter };
    return true;
  }
  if ((m = s.match(/^(modular|graft|vanishing|fading) (\d+)$/i))) {
    const word = m[1]!.toLowerCase();
    (out.entersCounters ??= []).push({ kind: word === "vanishing" ? "time" : word === "fading" ? "fade" : "+1/+1", n: Number(m[2]) });
    if (word === "modular") {
      out.triggered.push({
        text: "Modular: when this creature dies, you may put its +1/+1 counters on target artifact creature.", event: "dies", subject: "self",
        targets: [{ text: "target artifact creature", kind: "permanent", filter: { types: ["artifact"], anyOf: [{ types: ["creature"] }] } }],
        effects: [{ op: "may", text: "put its +1/+1 counters on target artifact creature", effects: [{ op: "counter", what: { target: 0 }, kind: "+1/+1", n: { counters: "+1/+1", of: "self" } }] }],
      });
    } else out.manual.push(line); // the counters are there; what happens to them later is by hand
    return true;
  }
  if (/^ravenous$/i.test(s)) {
    (out.entersCounters ??= []).push({ kind: "+1/+1", n: "X" });
    out.triggered.push({ text: "Ravenous: if X is 5 or more, draw a card when this creature enters.", event: "enters", subject: "self", targets: [], effects: [{ op: "if", cond: { amount: 5, atMost: "X" }, then: [{ op: "draw", who: "you", n: 1 }] }] });
    return true;
  }
  if (/^storm$/i.test(s)) {
    out.triggered.push({ text: "Storm", event: "cast", subject: "self", targets: [], effects: [{ op: "storm" }] });
    return true;
  }
  if (/^cascade(, cascade)*$/i.test(s)) {
    for (const _ of s.split(",")) out.triggered.push({ text: "Cascade", event: "cast", subject: "self", targets: [], effects: [{ op: "cascade" }] });
    return true;
  }
  if (/^prowess$/i.test(s)) {
    out.triggered.push({
      text: "Prowess", event: "cast", subject: "match", filter: { notTypes: ["creature"] }, targets: [],
      effects: [{ op: "pump", what: "self", power: 1, toughness: 1, keywords: [] }],
    });
    return true;
  }
  if ((m = s.match(/^affinity for (.+)$/i))) {
    const f = parseFilter(m[1]!);
    if (!f) return false;
    out.statics.push({ kind: "selfReduction", per: { ...f, controller: "you" }, zone: "battlefield", n: 1, text: line });
    return true;
  }
  if (NOTED_KEYWORDS.test(s)) {
    out.noted.push(line);
    return true;
  }
  const parts = s.split(/[,;]\s*/).map((p) => p.trim()).filter(Boolean);
  const sink: string[] = [];
  const noted: string[] = [];
  for (const p of parts) {
    if (STATIC_KEYWORDS.includes(p.toLowerCase())) sink.push(p.toLowerCase());
    else if (NOTED_KEYWORDS.test(p)) noted.push(p);
    else return false;
  }
  if (!sink.length && !noted.length) return false;
  out.keywords.push(...sink);
  out.noted.push(...noted);
  return true;
}

const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };

export const emptyScript = (): FaceScript => ({ source: "parsed", keywords: [], activated: [], triggered: [], statics: [], noted: [], manual: [] });

function finishActivated(text: string, costText: string, bodyText: string, zoneHint: "battlefield" | "hand" | "graveyard" = "battlefield"): ActivatedAbility {
  let body = bodyText;
  let sorcery = false;
  let oncePerTurn = false;
  body = body
    .replace(/ ?Activate only as a sorcery(?: and only once each turn)?\.?$/i, (x) => {
      sorcery = true;
      if (/once/i.test(x)) oncePerTurn = true;
      return "";
    })
    .replace(/ ?Activate only once each turn\.?$/i, () => {
      oncePerTurn = true;
      return "";
    });
  const cost = parseCost(costText);
  let condition: ActivatedAbility["condition"];
  body = body.replace(/ ?Activate only if you control (\w+) or more ([^.]+)\.?$/i, (whole, n: string, what: string) => {
    const f = parseFilter(what);
    const min = num(n);
    if (!f || typeof min !== "number") return whole;
    condition = { count: { ...f, controller: "you" }, zone: "battlefield", min };
    return "";
  });
  let parsed = parseBody(body, "self");
  // Mana with a rider ("Spend this mana only to ..."): the mana is automatic, the rider is shown to you.
  const rider = body.match(/^(Add [^.]+)\. (.+)$/i);
  if (rider && parsed.effects[0]?.op === "manual") {
    const mana = parseEffects(rider[1]!, "self");
    if (mana.effects[0]?.op === "addMana") parsed = { targets: [], effects: [...mana.effects, { op: "manual", text: rider[2]! }] };
  }
  const first = parsed.effects[0];
  const isMana = first?.op === "addMana" && !parsed.targets.length && !parsed.modes;
  const zone = cost.discardSelf ? "hand" : /from your graveyard/i.test(costText) || /return ~ from your graveyard/i.test(body) ? "graveyard" : zoneHint;
  return { text, cost, zone, ...parsed, ...(isMana ? { isMana } : {}), ...(condition ? { condition } : {}), ...(sorcery ? { sorcery } : {}), ...(oncePerTurn ? { oncePerTurn } : {}) };
}

export function parseFace(def: CardDef, faceIndex: number): FaceScript {
  const face = def.faces[faceIndex]!;
  const info = parseTypeLine(face.typeLine);
  const out = emptyScript();
  const isSpell = info.types.includes("instant") || info.types.includes("sorcery");

  // Basic land types carry their own mana ability; the reminder text has already been removed.
  if (info.types.includes("land")) {
    const basics: [string, ManaType][] = [["plain", "W"], ["island", "U"], ["swamp", "B"], ["mountain", "R"], ["forest", "G"]];
    const made = basics.filter(([t]) => info.subtypes.includes(t) || info.subtypes.includes(t + "s")).map(([, c]) => [c]);
    if (made.length) {
      out.activated.push({
        text: `{T}: Add ${made.map((c) => `{${c[0]}}`).join(" or ")}.`, cost: { mana: "", tap: true }, zone: "battlefield",
        targets: [], effects: [{ op: "addMana", options: made }], isMana: true,
      });
    }
  }

  const lines: string[] = [];
  for (const raw of normalizeText(def, faceIndex).split("\n")) {
    if (raw.startsWith("•") && lines.length) lines[lines.length - 1] += "\n" + raw;
    else if (raw.trim()) lines.push(raw.trim());
  }

  const spellLines: string[] = [];
  for (const original of lines) {
    const line = original.replace(ABILITY_WORDS, "");
    let m: RegExpMatchArray | null;

    if (!isSpell || !/[.]$/.test(line)) {
      if (parseKeywordLine(line, out)) continue;
    }
    if ((m = line.match(/^([IV]+(?:, [IV]+)*) — ([\s\S]+)$/)) && info.subtypes.includes("saga")) {
      out.triggered.push({ text: line, event: "chapter", subject: "self", chapters: m[1]!.split(", ").map((r) => ROMAN[r]!), ...parseBody(m[2]!, "self") });
      continue;
    }
    if ((m = line.match(/^([+-]?(?:\d+|X)): ([\s\S]+)$/)) && info.types.includes("planeswalker")) {
      out.activated.push({
        text: line, cost: { mana: "", loyalty: /x/i.test(m[1]!) ? "-X" : Number(m[1]) }, sorcery: true, zone: "battlefield", ...parseBody(m[2]!, "self"),
      });
      continue;
    }
    if ((m = line.match(/^([^:"“\n]+): ([\s\S]+)$/)) && /^(\{|sacrifice|pay|discard|tap|remove|exile|return|mill|reveal|put)/i.test(m[1]!)) {
      out.activated.push(finishActivated(line, m[1]!, m[2]!));
      continue;
    }
    if (/^(when|whenever|at) /i.test(line)) {
      const t = parseTriggered(line);
      if (t) out.triggered.push(...t);
      else out.manual.push(line);
      continue;
    }
    if (isSpell) {
      if ((m = line.match(/^as an additional cost to cast this spell, (.+)\.$/i))) {
        const cost = parseCost(m[1]!);
        if (!cost.manual) {
          out.additionalCost = cost;
          continue;
        }
      }
      if (parseStatic(line, out)) continue;
      // Alternative ways to cast it. The normal way still works; these you do by hand.
      if (/^(overload|you may .+ rather than pay this spell's mana cost|if .+, you may .+ rather than pay this spell's mana cost|escape|jump-start|retrace|buyback|replicate|entwine|suspend|madness|miracle|foretell|convoke|delve|improvise|rebound|spectacle|evoke|surge|casualty|bargain|plot|demonstrate|aftermath|cleave|gift|harmonize)\b/i.test(line) && (!/\.$/.test(line) || /rather than pay/i.test(line))) {
        out.manual.push(line);
        continue;
      }
      spellLines.push(line);
      continue;
    }
    if (parseStatic(line, out)) continue;
    out.manual.push(line);
  }

  if (isSpell) {
    const body = spellLines.join("\n");
    if (spellLines.length === 1 || !body.includes("\n• ")) {
      const r = parseBody(spellLines.length === 1 ? body : spellLines.join(" "), null);
      out.spell = r as SpellScript;
    } else out.spell = { targets: [], effects: [{ op: "manual", text: body }] };
    if (!spellLines.length) out.spell = { targets: [], effects: [] };
  }
  linkUp(out);
  return out;
}

/** Every effect in a list, including those inside "may", "if" and "choose". */
function allEffects(list: Effect[]): Effect[] {
  return list.flatMap((e) => [e, ...("effects" in e ? allEffects(e.effects) : []), ...("then" in e ? allEffects(e.then) : []), ...("else" in e && e.else ? allEffects(e.else) : [])]);
}

/**
 * "The exiled card" means the card another ability of this permanent exiled. That is only certain when exactly one ability
 * could have done it and none of the manual parts exile anything; otherwise the abilities that say it become manual.
 */
function linkUp(out: FaceScript) {
  const abilities = [...out.triggered, ...out.activated];
  const uses = (x: { effects: Effect[]; modes?: ModeChoice }) => JSON.stringify([x.effects, x.modes]).includes('"linked"');
  const users = new Set<{ effects: Effect[]; targets: TargetSpec[]; modes?: ModeChoice; text?: string }>(abilities.filter((a) => uses(a) || ("subject" in a && a.subject === "linked")));
  if (out.spell && uses(out.spell)) out.spell = { targets: [], effects: [{ op: "manual", text: "Follow the card's text." }] };
  if (!users.size) return;
  const effectsOf = (a: { effects: Effect[]; modes?: ModeChoice }) => allEffects([...a.effects, ...(a.modes?.options.flatMap((o) => o.effects) ?? [])]);
  const others = abilities.filter((a) => !users.has(a));
  // Parsed together with its "leaves" trigger (Animate Dead), so already certain.
  if (abilities.some((a) => effectsOf(a).some((e) => "link" in e && e.link))) return;
  const movers = others.map((a) => effectsOf(a).filter((e) => (e.op === "exile" || e.op === "returnToBattlefield") && e.what !== "self")).filter((l) => l.length);
  const unsure = out.manual.some((t) => /exile/i.test(t)) || others.some((a) => effectsOf(a).some((e) => e.op === "manual" && /exile/i.test(e.text)));
  if (movers.length === 1 && !unsure) {
    for (const e of movers[0]!) if (e.op === "exile" || e.op === "returnToBattlefield") e.link = true;
    return;
  }
  for (const a of users) {
    // Without a link such a trigger would never fire, so the whole line is left to the player.
    if ("subject" in a && a.subject === "linked") {
      out.triggered = out.triggered.filter((t) => t !== a);
      out.manual.push(a.text!);
    } else {
      a.targets = [];
      delete a.modes;
      a.effects = [{ op: "manual", text: a.text! }];
    }
  }
}

// ---------------------------------------------------------------- lookup

const cache = new Map<string, FaceScript>();

/** The script for a face: built-in override if there is one, else parsed from its text. */
export function compileFace(def: CardDef, faceIndex: number): FaceScript {
  const i = def.faces[faceIndex] ? faceIndex : 0;
  const face = def.faces[i]!;
  const key = `${def.id}:${i}:${face.name}:${face.oracleText.length}`;
  let s = cache.get(key);
  if (!s) {
    s = parseFace(def, i);
    const override = BUILTIN[face.name];
    if (override) s = { ...s, ...override, source: "builtin" };
    cache.set(key, s);
  }
  return s;
}

const hasManual = (effects: Effect[]): boolean =>
  effects.some((e) =>
    e.op === "manual" || ((e.op === "may" || e.op === "mayCost") && hasManual(e.effects)) || (e.op === "choose" && hasManual(e.then)) || (e.op === "if" && (hasManual(e.then) || hasManual(e.else ?? []))));

const bodyManual = (b: { effects: Effect[]; modes?: ModeChoice }) =>
  hasManual(b.effects) || !!b.modes?.options.some((o) => hasManual(o.effects));

/** Lines of text that will need a person. Empty means the face is fully automated. */
export function manualParts(s: FaceScript): string[] {
  const out = [...s.manual];
  if (s.spell && bodyManual(s.spell)) out.push("Spell effect");
  for (const a of s.activated) if (bodyManual(a) || a.cost.manual) out.push(a.text);
  for (const t of s.triggered) if (bodyManual(t)) out.push(t.text);
  return out;
}

export function automation(def: CardDef): { level: "auto" | "partial" | "manual"; manual: string[] } {
  const scripts = def.faces.map((_, i) => compileFace(def, i));
  const manual = scripts.flatMap(manualParts);
  if (!manual.length) return { level: "auto", manual };
  const total = scripts.reduce((n, s) => n + (s.spell ? 1 : 0) + s.activated.length + s.triggered.length + s.statics.length + s.keywords.length + s.manual.length, 0);
  return { level: manual.length < total ? "partial" : "manual", manual };
}

export const ALL_MANA = MANA_TYPES;
