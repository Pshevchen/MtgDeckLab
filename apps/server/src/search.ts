// A local version of the most used parts of Scryfall's search syntax, compiled to SQL.

import type { DatabaseSync } from "node:sqlite";
import { colorMask, normalizeName, RARITY, rowToInfo } from "./cards.ts";
import type { CardInfo } from "./cards.ts";
import { UserError } from "./db.ts";
import type { Row } from "./db.ts";

type Sql = { sql: string; args: (string | number)[] };

const COLOR_NAMES: Record<string, string> = {
  white: "W", blue: "U", black: "B", red: "R", green: "G", colorless: "", c: "", azorius: "WU", dimir: "UB", rakdos: "BR", gruul: "RG", selesnya: "GW", orzhov: "WB",
  izzet: "UR", golgari: "BG", boros: "RW", simic: "GU", bant: "GWU", esper: "WUB", grixis: "UBR", jund: "BRG", naya: "RGW", abzan: "WBG", jeskai: "URW", sultai: "BGU",
  mardu: "RWB", temur: "GUR", wubrg: "WUBRG", fivecolor: "WUBRG",
};

function colors(v: string): number {
  const l = v.toLowerCase();
  const named = COLOR_NAMES[l];
  if (named !== undefined) return colorMask(named);
  if (!/^[wubrg]+$/.test(l)) throw new UserError(`"${v}" is not a colour. Use letters such as bg, or names such as golgari.`);
  return colorMask(l.toUpperCase());
}

/** Compares colour sets: "<=" means "fits within", as in Scryfall. */
function colorCompare(column: string, op: string, mask: number): Sql {
  const c = `c.${column}`;
  const sql: Record<string, string> = {
    "<=": `(${c} & ~?) = 0`, "<": `((${c} & ~?) = 0 AND ${c} <> ${mask})`, ">=": `(${c} & ?) = ${mask}`, ">": `((${c} & ?) = ${mask} AND ${c} <> ${mask})`, "=": `${c} = ?`, "!=": `${c} <> ?`,
  };
  return { sql: sql[op]!, args: [mask] };
}

const like = (column: string, value: string): Sql => ({ sql: `c.${column} LIKE ? ESCAPE '\\'`, args: [`%${value.replace(/[\\%_]/g, "\\$&")}%`] });

function compare(column: string, op: string, value: string): Sql {
  if (!/^-?\d+(\.\d+)?$/.test(value)) throw new UserError(`"${value}" is not a number.`);
  return { sql: `c.${column} ${op === ":" ? "=" : op} ?`, args: [Number(value)] };
}

function term(key: string, op: string, value: string): Sql {
  const eq = op === ":" ? "=" : op;
  switch (key) {
    case "name":
      return like("norm", normalizeName(value));
    case "t":
    case "type":
      return like("type_line", value);
    case "o":
    case "oracle":
      return like("oracle_text", value);
    case "kw":
    case "keyword":
      return { sql: "('|' || c.keywords || '|') LIKE ?", args: [`%|${value.toLowerCase()}|%`] };
    case "c":
    case "color":
    case "colors":
      if (/^\d$/.test(value)) return { sql: `${bitCount("colors")} ${eq} ?`, args: [Number(value)] };
      return colorCompare("colors", op === ":" ? (colors(value) ? ">=" : "=") : op, colors(value));
    case "id":
    case "identity":
    case "ci":
    case "commander":
      if (/^\d$/.test(value)) return { sql: `${bitCount("identity")} ${eq} ?`, args: [Number(value)] };
      return colorCompare("identity", op === ":" ? "<=" : op, colors(value));
    case "cmc":
    case "mv":
    case "manavalue":
      return compare("cmc", op, value);
    case "pow":
    case "power":
      return compare("power", op, value);
    case "tou":
    case "toughness":
      return compare("toughness", op, value);
    case "loy":
    case "loyalty":
      return compare("loyalty", op, value);
    case "usd":
    case "price":
      return compare("usd", op, value);
    case "edhrec":
      return compare("edhrec", op, value);
    case "s":
    case "set":
    case "e":
      return { sql: "c.set_code = ?", args: [value.toLowerCase()] };
    case "r":
    case "rarity": {
      const full = RARITY.find((r) => r.startsWith(value.toLowerCase()));
      if (!full) throw new UserError(`"${value}" is not a rarity.`);
      return { sql: `c.rarity ${eq} ?`, args: [RARITY.indexOf(full)] };
    }
    case "f":
    case "format":
    case "legal":
      return { sql: "json_extract(c.legalities, ?) IN ('legal','restricted')", args: [`$.${safeWord(value)}`] };
    case "banned":
      return { sql: "json_extract(c.legalities, ?) = 'banned'", args: [`$.${safeWord(value)}`] };
    case "otag":
    case "oracletag":
    case "function":
    case "tag":
      return { sql: "EXISTS (SELECT 1 FROM card_tags t WHERE t.oracle_id = c.oracle_id AND t.tag = ?)", args: [value.toLowerCase().replace(/\s+/g, "-")] };
    case "produces":
      return { sql: value.toUpperCase().split("").map(() => "instr(c.produces, ?) > 0").join(" AND "), args: value.toUpperCase().split("") };
    case "is":
      return isTerm(value.toLowerCase());
    default:
      throw new UserError(`The search word "${key}:" isn't supported. Supported: t, o, kw, c, id, mv, pow, tou, r, usd, f, otag, produces, is.`);
  }
}

const safeWord = (v: string) => {
  const w = v.toLowerCase();
  if (!/^[a-z]+$/.test(w)) throw new UserError(`"${v}" is not a format.`);
  return w;
};

const bitCount = (col: string) => `((c.${col} & 1) + (c.${col} >> 1 & 1) + (c.${col} >> 2 & 1) + (c.${col} >> 3 & 1) + (c.${col} >> 4 & 1))`;

function isTerm(v: string): Sql {
  const table: Record<string, string> = {
    commander: "(json_extract(c.legalities, '$.commander') = 'legal' AND ((c.type_line LIKE 'Legendary%Creature%' AND instr(c.type_line, '//') = 0) OR (c.type_line LIKE 'Legendary%' AND substr(c.type_line, 1, instr(c.type_line || ' //', ' //') - 1) LIKE '%Creature%') OR c.oracle_text LIKE '%can be your commander%' OR (c.type_line LIKE 'Legendary%' AND (c.type_line LIKE '%Vehicle%' OR c.type_line LIKE '%Spacecraft%') AND c.power IS NOT NULL)))",
    gamechanger: "c.game_changer = 1",
    permanent: "c.type_line NOT LIKE '%Instant%' AND c.type_line NOT LIKE '%Sorcery%'",
    spell: "c.type_line NOT LIKE '%Land%'",
    dfc: "c.layout IN ('transform','modal_dfc')",
    mdfc: "c.layout = 'modal_dfc'",
    vanilla: "c.oracle_text = ''",
    partner: "c.keywords LIKE '%partner%'",
  };
  const sql = table[v];
  if (!sql) throw new UserError(`"is:${v}" isn't supported. Supported: ${Object.keys(table).join(", ")}.`);
  return { sql: `(${sql})`, args: [] };
}

// ---------------------------------------------------------------- parsing

const TOKEN = /\s*(\(|\)|-?(?:[a-z]+(?:<=|>=|!=|[:=<>]))?(?:"[^"]*"|[^\s()"]+)|-)/giy;

export function compileQuery(query: string): Sql {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const q = query.trim();
  while (TOKEN.lastIndex < q.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(q);
    if (!m) throw new UserError(`The search has an unmatched quote near "${q.slice(at, at + 20)}".`);
    tokens.push(m[1]!);
  }
  let i = 0;
  const parseOr = (): Sql => {
    const parts = [parseAnd()];
    while (tokens[i]?.toLowerCase() === "or") {
      i++;
      parts.push(parseAnd());
    }
    return parts.length === 1 ? parts[0]! : { sql: `(${parts.map((p) => p.sql).join(" OR ")})`, args: parts.flatMap((p) => p.args) };
  };
  const parseAnd = (): Sql => {
    const parts: Sql[] = [];
    while (i < tokens.length && tokens[i] !== ")" && tokens[i]!.toLowerCase() !== "or") {
      if (tokens[i]!.toLowerCase() === "and") {
        i++;
        continue;
      }
      parts.push(parseOne());
    }
    if (!parts.length) return { sql: "1", args: [] };
    return { sql: `(${parts.map((p) => p.sql).join(" AND ")})`, args: parts.flatMap((p) => p.args) };
  };
  const parseOne = (): Sql => {
    let t = tokens[i++]!;
    let negate = false;
    if (t === "-" && tokens[i] === "(") {
      negate = true;
      t = tokens[i++]!;
    }
    if (t === "(") {
      const inner = parseOr();
      if (tokens[i] !== ")") throw new UserError("The search has an unclosed bracket.");
      i++;
      return negate ? { sql: `NOT ${inner.sql}`, args: inner.args } : inner;
    }
    if (t.length > 1 && t.startsWith("-")) {
      negate = true;
      t = t.slice(1);
    }
    const m = t.match(/^([a-z]+)(<=|>=|!=|[:=<>])(.*)$/i);
    const strip = (v: string) => v.replace(/^"|"$/g, "");
    const r = m ? term(m[1]!.toLowerCase(), m[2]!, strip(m[3]!)) : term("name", ":", strip(t));
    // Missing numbers (no price, no power) must not slip through a negated comparison as NULL.
    return negate ? { sql: `NOT coalesce(${r.sql}, 0)`, args: r.args } : r;
  };
  const out = parseOr();
  if (i < tokens.length) throw new UserError("The search has an extra closing bracket.");
  return out;
}

export interface SearchOptions {
  limit?: number;
  offset?: number;
  order?: "edhrec" | "name" | "cmc" | "usd";
  tokens?: boolean;
}

export function searchCards(db: DatabaseSync, query: string, o: SearchOptions = {}): { total: number; cards: CardInfo[] } {
  const where = compileQuery(query);
  const kind = o.tokens ? "token" : "card";
  const exact = normalizeName(query);
  const order = { edhrec: "c.edhrec IS NULL, c.edhrec", name: "c.name", cmc: "c.cmc, c.edhrec IS NULL, c.edhrec", usd: "c.usd IS NULL, c.usd DESC" }[o.order ?? "edhrec"];
  const total = (db.prepare(`SELECT count(*) n FROM cards c WHERE c.kind = ? AND ${where.sql}`).get(kind, ...where.args) as { n: number }).n;
  const rows = db
    .prepare(`SELECT c.* FROM cards c WHERE c.kind = ? AND ${where.sql} ORDER BY c.norm = ? DESC, ${order}, c.name LIMIT ? OFFSET ?`)
    .all(kind, ...where.args, exact, Math.min(o.limit ?? 60, 500), o.offset ?? 0) as Row[];
  return { total, cards: rows.map(rowToInfo) };
}
