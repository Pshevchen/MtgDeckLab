// Reads deck lists from Moxfield, Archidekt, MTG Arena, MTGO (.txt and .dek) and simple CSV exports.

import type { CardInfo, CardStore } from "./cards.ts";
import { UserError } from "./db.ts";
import type { Board, DeckCard } from "./decks.ts";

export interface ParsedLine {
  qty: number;
  name: string;
  board: Board;
  set?: string;
  number?: string;
  category?: string;
}

const SECTION: Record<string, Board> = {
  commander: "commander", commanders: "commander", deck: "main", main: "main", mainboard: "main", maindeck: "main", sideboard: "side", side: "side",
  maybeboard: "maybe", maybe: "maybe", considering: "maybe", companion: "side", tokens: "maybe",
};

export function parseList(text: string): ParsedLine[] {
  const t = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (/^\s*<\?xml|<Deck\b/i.test(t)) return parseDek(t);
  const firstLine = t.split("\n").find((l) => l.trim()) ?? "";
  if (/(^|,)"?(name|card name|card)"?(,|$)/i.test(firstLine) && firstLine.includes(",")) return parseCsv(t);
  return parsePlain(t);
}

function parsePlain(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  let board: Board = "main";
  const lines = text.split("\n").map((l) => l.trim());
  const sawHeader = lines.some((l) => headerOf(l));
  // Without headers, blank lines split the list into groups; what they mean is decided at the end.
  const groups: ParsedLine[][] = [[]];

  lines.forEach((raw) => {
    if (!raw) {
      if (groups.at(-1)!.length) groups.push([]);
      return;
    }
    if (/^(\/\/|#)/.test(raw) && !headerOf(raw)) return;
    if (/^about$/i.test(raw) || /^name /i.test(raw)) return;
    const header = headerOf(raw);
    if (header) {
      board = header;
      return;
    }
    let line = raw;
    let lineBoard = board;
    if (/^SB:\s*/i.test(line)) {
      lineBoard = "side";
      line = line.replace(/^SB:\s*/i, "");
    }
    const commanderMark = /\*CMDR\*/i.test(line) || /\[commander(\{[^}]*\})?[^\]]*\]/i.test(line);
    if (commanderMark) lineBoard = "commander";
    const category = line.match(/\[([^\]{]+)(?:\{[^}]*\})?[^\]]*\]/)?.[1]?.trim();
    if (category && /^maybeboard/i.test(category)) lineBoard = "maybe";
    if (category && /^sideboard/i.test(category)) lineBoard = "side";
    line = line.replace(/\*[A-Z]+\*/gi, "").replace(/\[[^\]]*\]/g, "").replace(/\^[^^]*\^/g, "").replace(/\s#.*$/, "").trim();
    const m = line.match(/^(?:(\d+)\s*x?\s+)?(.+?)(?:\s+\(([A-Za-z0-9_]{2,6})\)(?:\s+([A-Za-z0-9★†-]+))?)?$/);
    if (!m || !m[2]) return;
    const parsed: ParsedLine = {
      qty: m[1] ? Number(m[1]) : 1, name: m[2].trim(), board: lineBoard, ...(m[3] ? { set: m[3].toLowerCase() } : {}), ...(m[4] ? { number: m[4] } : {}),
      ...(category && !/^(commander|maybeboard|sideboard)/i.test(category) ? { category } : {}),
    };
    out.push(parsed);
    groups.at(-1)!.push(parsed);
  });

  const filled = groups.filter((g) => g.length);
  if (!sawHeader && filled.length > 1) {
    const size = (g: ParsedLine[]) => g.reduce((n, l) => n + l.qty, 0);
    const total = filled.reduce((n, g) => n + size(g), 0);
    const alone = [filled[0]!, filled.at(-1)!].find((g) => size(g) <= 2);
    // Commander lists often put the commander by itself at the top (or, from MTGO, at the bottom).
    if (total >= 90 && alone) for (const l of alone) l.board = "commander";
    // MTGO separates a 60-card deck from its sideboard with one blank line.
    else if (total < 90 && filled.length === 2) for (const l of filled[1]!) if (l.board === "main") l.board = "side";
  }
  return out;
}

function headerOf(line: string): Board | null {
  const t = line.replace(/^(\/\/|#)\s*/, "").replace(/\s*\(\d+\)$/, "").replace(/:$/, "").trim().toLowerCase();
  return SECTION[t] ?? null;
}

function parseDek(xml: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  for (const m of xml.matchAll(/<Cards\b([^>]*)\/?>/gi)) {
    const attr = (k: string) => m[1]!.match(new RegExp(`\\b${k}="([^"]*)"`, "i"))?.[1];
    const name = attr("Name")?.replace(/&apos;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    if (name) out.push({ qty: Number(attr("Quantity") ?? 1) || 1, name, board: /true/i.test(attr("Sideboard") ?? "") ? "side" : "main" });
  }
  return out;
}

export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c.trim()));
}

function parseCsv(text: string): ParsedLine[] {
  const [head = [], ...rows] = csvRows(text);
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h.trim().toLowerCase()));
  const name = col("name", "card name", "card");
  const qty = col("quantity", "count", "qty", "amount");
  const set = col("set code", "edition code", "set", "edition");
  const number = col("collector number", "number");
  const board = col("board", "section", "type of board", "category", "categories");
  return rows.filter((r) => r[name]?.trim()).map((r) => {
    const b = board >= 0 ? (r[board] ?? "").trim() : "";
    const s = set >= 0 ? (r[set] ?? "").trim().toLowerCase() : "";
    const known = SECTION[b.split(",")[0]!.trim().toLowerCase()];
    return {
      qty: qty >= 0 ? Number(r[qty]) || 1 : 1, name: r[name]!.trim(), board: known ?? "main", ...(/^[a-z0-9]{2,6}$/.test(s) ? { set: s } : {}),
      ...(number >= 0 && r[number]?.trim() ? { number: r[number]!.trim() } : {}), ...(b && !known ? { category: b } : {}),
    };
  });
}

export interface ImportResult {
  cards: DeckCard[];
  unknown: { line: string; qty: number; board: Board; suggestions: string[] }[];
  commanderGuess: string[];
}

export function canBeCommander(c: CardInfo): boolean {
  const f = c.def.faces[0]!;
  if (/can be your commander/i.test(f.oracleText)) return true;
  if (!/\bLegendary\b/.test(f.typeLine)) return false;
  return /\bCreature\b/.test(f.typeLine) || (/\b(Vehicle|Spacecraft)\b/.test(f.typeLine) && f.power !== undefined);
}

export const isBackground = (c: CardInfo) => /\bBackground\b/.test(c.def.faces[0]!.typeLine);

export function importList(store: CardStore, text: string): ImportResult {
  const lines = parseList(text);
  if (!lines.length) throw new UserError("No cards were found in that list.");
  if (lines.length > 2000) throw new UserError("That list is too long to be a deck.");
  const cards: DeckCard[] = [];
  const unknown: ImportResult["unknown"] = [];
  const infos = new Map<string, CardInfo>();
  for (const l of lines) {
    const qty = Math.min(Math.max(1, Math.floor(l.qty)), 250);
    const info = store.byName(l.name);
    if (!info || info.def.isToken) {
      if (info?.def.isToken) continue; // token lists are common in exports and are not part of the deck
      unknown.push({ line: l.name, qty, board: l.board, suggestions: store.suggest(l.name) });
      continue;
    }
    infos.set(info.def.id, info);
    const same = cards.find((c) => c.id === info.def.id && c.board === l.board);
    if (same) same.qty += qty;
    else cards.push({ id: info.def.id, qty, board: l.board, ...(l.category ? { category: l.category } : {}) });
  }

  // No commander marked: if this looks like a Commander deck, suggest the first legendary that fits the colours.
  let commanderGuess: string[] = [];
  const main = cards.filter((c) => c.board === "main");
  const count = main.reduce((n, c) => n + c.qty, 0) + cards.filter((c) => c.board === "side").reduce((n, c) => n + c.qty, 0);
  if (!cards.some((c) => c.board === "commander") && count >= 90) {
    const identity = new Set(main.flatMap((c) => infos.get(c.id)!.def.colorIdentity));
    const fits = (c: CardInfo) => [...identity].every((x) => c.def.colorIdentity.includes(x));
    const side = cards.filter((c) => c.board === "side" && canBeCommander(infos.get(c.id)!));
    const legends = [...side, ...main].filter((c) => c.qty === 1 && canBeCommander(infos.get(c.id)!));
    commanderGuess = [...new Set([...legends.filter((c) => fits(infos.get(c.id)!)), ...legends].map((c) => c.id))].slice(0, 20);
  }
  return { cards, unknown, commanderGuess };
}
