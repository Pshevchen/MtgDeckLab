// Saved decks: variants grouped by commander, revisions, comparison, statistics and legality checks.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { automation, parseManaCost, parseTypeLine } from "@mdl/engine";
import type { Color } from "@mdl/engine";
import type { CardInfo, CardStore } from "./cards.ts";
import { now, transaction, UserError } from "./db.ts";
import type { Row } from "./db.ts";
import { canBeCommander, isBackground } from "./importer.ts";

export type Board = "main" | "commander" | "side" | "maybe";

export const deckCardSchema = z.object({
  id: z.string().min(1).max(60),
  qty: z.number().int().min(1).max(250),
  board: z.enum(["main", "commander", "side", "maybe"]),
  category: z.string().max(60).optional(),
  /** Scryfall printing id, when a specific picture was chosen. */
  print: z.string().regex(/^[0-9a-f-]{36}$/).optional(),
});
export type DeckCard = z.infer<typeof deckCardSchema>;

export const FORMATS = ["commander", "standard", "pioneer", "modern", "legacy", "vintage", "pauper", "casual"] as const;
export type Format = (typeof FORMATS)[number];

export interface Deck {
  id: string;
  name: string;
  format: Format;
  commanderKey: string;
  cards: DeckCard[];
  notes: string;
  rev: number;
  created: string;
  updated: string;
}

/** One card moved in or out. Negative removes. */
export const deckChangeSchema = z.object({ id: z.string().min(1).max(60), board: z.enum(["main", "commander", "side", "maybe"]).default("main"), delta: z.number().int().min(-250).max(250) });
export type DeckChange = z.infer<typeof deckChangeSchema>;

const toDeck = (r: Row): Deck => ({
  id: r["id"] as string, name: r["name"] as string, format: r["format"] as Format, commanderKey: r["commander_key"] as string, cards: JSON.parse(r["cards"] as string) as DeckCard[],
  notes: r["notes"] as string, rev: r["rev"] as number, created: r["created"] as string, updated: r["updated"] as string,
});

function normalize(cards: DeckCard[]): DeckCard[] {
  const out = new Map<string, DeckCard>();
  for (const c of cards) {
    const key = `${c.board}:${c.id}`;
    const same = out.get(key);
    if (same) same.qty += c.qty;
    else out.set(key, { ...c });
  }
  return [...out.values()].filter((c) => c.qty > 0);
}

/** Partners share a key whichever is listed first. */
export const commanderKey = (cards: DeckCard[]) => cards.filter((c) => c.board === "commander").map((c) => c.id).sort().join("+");

export class DeckStore {
  private readonly db: DatabaseSync;
  private readonly cards: CardStore;

  constructor(db: DatabaseSync, cards: CardStore) {
    this.db = db;
    this.cards = cards;
  }

  get(id: string): Deck {
    const r = this.db.prepare("SELECT * FROM decks WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new UserError("That deck no longer exists.", 404);
    return toDeck(r);
  }

  all(): Deck[] {
    return (this.db.prepare("SELECT * FROM decks ORDER BY updated DESC").all() as Row[]).map(toDeck);
  }

  variants(key: string): Deck[] {
    return key ? this.all().filter((d) => d.commanderKey === key) : [];
  }

  create(input: { name: string; format: Format; cards: DeckCard[]; notes?: string }, summary = "Created"): Deck {
    const cards = normalize(input.cards);
    this.checkKnown(cards);
    const id = randomUUID();
    const t = now();
    transaction(this.db, () => {
      this.db.prepare("INSERT INTO decks VALUES (?,?,?,?,?,?,1,?,?)").run(id, input.name, input.format, commanderKey(cards), JSON.stringify(cards), input.notes ?? "", t, t);
      this.db.prepare("INSERT INTO deck_revisions VALUES (?,1,?,?,?)").run(id, JSON.stringify(cards), summary, t);
    });
    return this.get(id);
  }

  /** Saves a new card list. `baseRev` guards against overwriting a change made elsewhere. */
  save(id: string, baseRev: number, cardsIn: DeckCard[], summary?: string): Deck {
    const deck = this.get(id);
    if (deck.rev !== baseRev) throw new UserError("This deck was changed somewhere else. Reload it and try again.", 409);
    const cards = normalize(cardsIn);
    this.checkKnown(cards);
    const text = summary ?? this.describe(deck.cards, cards);
    if (!text) return deck;
    transaction(this.db, () => {
      this.db.prepare("UPDATE decks SET cards = ?, commander_key = ?, rev = rev + 1, updated = ? WHERE id = ?").run(JSON.stringify(cards), commanderKey(cards), now(), id);
      this.db.prepare("INSERT INTO deck_revisions VALUES (?,?,?,?,?)").run(id, deck.rev + 1, JSON.stringify(cards), text, now());
    });
    return this.get(id);
  }

  applyChanges(id: string, baseRev: number, changes: DeckChange[], summary?: string): Deck {
    return this.save(id, baseRev, applyDeckChanges(this.get(id).cards, changes, (x) => this.cards.get(x)?.def.name ?? x), summary);
  }

  rename(id: string, patch: { name?: string; notes?: string; format?: Format }): Deck {
    const d = this.get(id);
    this.db.prepare("UPDATE decks SET name = ?, notes = ?, format = ?, updated = ? WHERE id = ?").run(patch.name ?? d.name, patch.notes ?? d.notes, patch.format ?? d.format, now(), id);
    return this.get(id);
  }

  duplicate(id: string, name: string): Deck {
    const d = this.get(id);
    const copy = this.create({ name, format: d.format, cards: d.cards, notes: d.notes }, `Variant of ${d.name}`);
    for (const s of this.db.prepare("SELECT * FROM scenarios WHERE deck_id = ?").all(id) as Row[]) {
      this.db.prepare("INSERT INTO scenarios VALUES (?,?,?,?,?,?)").run(randomUUID(), copy.id, s["name"]!, s["notes"]!, s["data"]!, now());
    }
    return copy;
  }

  remove(id: string) {
    this.get(id);
    this.db.prepare("DELETE FROM decks WHERE id = ?").run(id);
  }

  revisions(id: string): { rev: number; summary: string; created: string; cards: number }[] {
    return (this.db.prepare("SELECT rev, summary, created, cards FROM deck_revisions WHERE deck_id = ? ORDER BY rev DESC").all(id) as Row[]).map((r) => ({
      rev: r["rev"] as number, summary: r["summary"] as string, created: r["created"] as string,
      cards: (JSON.parse(r["cards"] as string) as DeckCard[]).filter((c) => c.board === "main" || c.board === "commander").reduce((n, c) => n + c.qty, 0),
    }));
  }

  restore(id: string, rev: number): Deck {
    const r = this.db.prepare("SELECT cards FROM deck_revisions WHERE deck_id = ? AND rev = ?").get(id, rev) as Row | undefined;
    if (!r) throw new UserError("That revision doesn't exist.", 404);
    return this.save(id, this.get(id).rev, JSON.parse(r["cards"] as string) as DeckCard[], `Restored revision ${rev}`);
  }

  private checkKnown(cards: DeckCard[]) {
    const found = this.cards.getMany(cards.map((c) => c.id));
    const bad = cards.filter((c) => !found.has(c.id));
    if (bad.length) throw new UserError(`${bad.length} card(s) are not in the card database. Update the card data and try again.`);
  }

  private describe(before: DeckCard[], after: DeckCard[]): string {
    const diff = diffCards(before, after);
    const names = this.cards.getMany(diff.map((d) => d.id));
    const parts = diff.map((d) => `${d.delta > 0 ? "+" : ""}${d.delta} ${names.get(d.id)?.def.name ?? d.id}${d.board === "main" ? "" : ` (${d.board})`}`);
    if (!parts.length) return JSON.stringify(before) === JSON.stringify(after) ? "" : "Changed categories or printings";
    return parts.length > 6 ? `${parts.slice(0, 6).join(", ")} and ${parts.length - 6} more` : parts.join(", ");
  }

  compare(aId: string, bId: string) {
    const a = this.get(aId);
    const b = this.get(bId);
    const playable = (d: Deck) => d.cards.filter((c) => c.board === "main" || c.board === "commander");
    const diff = diffCards(playable(a), playable(b));
    return { a, b, onlyA: diff.filter((d) => d.delta < 0).map((d) => ({ ...d, delta: -d.delta })), onlyB: diff.filter((d) => d.delta > 0), statsA: this.stats(a), statsB: this.stats(b) };
  }

  // -------------------------------------------------------------- analysis

  stats(d: Deck): DeckStats {
    const infos = this.cards.getMany(d.cards.map((c) => c.id));
    const main = d.cards.filter((c) => c.board === "main" || c.board === "commander");
    const curve = Array<number>(8).fill(0);
    const pips: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
    const sources: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
    const types: Record<string, number> = {};
    const auto = { auto: 0, partial: 0, manual: 0 };
    const roles: Record<string, number> = {};
    let usd = 0;
    let unpriced = 0;
    let mv = 0;
    let spells = 0;
    let total = 0;
    for (const c of main) {
      const info = infos.get(c.id);
      if (!info) continue;
      total += c.qty;
      const f = info.def.faces[0]!;
      const t = parseTypeLine(f.typeLine).types;
      const kind = ["land", "creature", "planeswalker", "battle", "instant", "sorcery", "artifact", "enchantment"].find((k) => t.includes(k)) ?? "other";
      types[kind] = (types[kind] ?? 0) + c.qty;
      auto[automation(info.def).level] += c.qty;
      if (info.usd === null) unpriced += /\bBasic\b/.test(f.typeLine) ? 0 : c.qty;
      else usd += info.usd * c.qty;
      if (kind !== "land") {
        spells += c.qty;
        mv += info.def.cmc * c.qty;
        curve[Math.min(7, Math.floor(info.def.cmc))]! += c.qty;
        for (const p of parseManaCost(f.manaCost).pips) for (const col of p.colors) if (col !== "C") pips[col] += c.qty;
      }
      if (kind === "land" || info.def.producedMana.length) {
        for (const col of info.def.producedMana) if (col in sources) sources[col as Color] += c.qty;
      }
      for (const r of this.roles(info)) roles[r] = (roles[r] ?? 0) + c.qty;
    }
    return { total, curve, pips, sources, types, automation: auto, roles, usd: Math.round(usd * 100) / 100, unpriced, averageCmc: spells ? Math.round((mv / spells) * 100) / 100 : 0 };
  }

  roles(info: CardInfo): string[] {
    const tags = new Set(this.cards.tags(info.def.id));
    const isLand = /\bLand\b/.test(info.def.faces[0]!.typeLine);
    const out: string[] = [];
    if (isLand) return ["Lands"];
    if (tags.has("ramp")) out.push("Ramp");
    if (tags.has("card-advantage") || tags.has("draw")) out.push("Card advantage");
    if (tags.has("sweeper")) out.push("Board wipes");
    else if (tags.has("removal") || tags.has("counterspell")) out.push("Interaction");
    if (tags.has("tutor") && !tags.has("tutor-land")) out.push("Tutors");
    if (tags.has("recursion")) out.push("Recursion");
    return out;
  }

  validate(d: Deck): DeckIssue[] {
    return validateCards(d.format, d.cards, this.cards.getMany(d.cards.map((c) => c.id)));
  }
}

export interface DeckStats {
  total: number;
  curve: number[];
  pips: Record<Color, number>;
  sources: Record<Color, number>;
  types: Record<string, number>;
  automation: { auto: number; partial: number; manual: number };
  roles: Record<string, number>;
  usd: number;
  unpriced: number;
  averageCmc: number;
}

export interface DeckIssue {
  severity: "error" | "warning";
  text: string;
  cards?: string[];
}

export function diffCards(before: DeckCard[], after: DeckCard[]): DeckChange[] {
  const m = new Map<string, DeckChange>();
  const add = (c: DeckCard, sign: number) => {
    const key = `${c.board}:${c.id}`;
    const e = m.get(key) ?? { id: c.id, board: c.board, delta: 0 };
    e.delta += sign * c.qty;
    m.set(key, e);
  };
  before.forEach((c) => add(c, -1));
  after.forEach((c) => add(c, 1));
  return [...m.values()].filter((d) => d.delta);
}

export function applyDeckChanges(cards: DeckCard[], changes: DeckChange[], name: (id: string) => string): DeckCard[] {
  const out = cards.map((c) => ({ ...c }));
  for (const ch of changes) {
    const c = out.find((x) => x.id === ch.id && x.board === ch.board);
    if (ch.delta < 0 && (!c || c.qty < -ch.delta)) throw new UserError(`The deck doesn't have ${-ch.delta} ${name(ch.id)} in ${ch.board} to remove.`);
    if (c) c.qty += ch.delta;
    else if (ch.delta > 0) out.push({ id: ch.id, qty: ch.delta, board: ch.board });
  }
  return out.filter((c) => c.qty > 0);
}

/** How many copies a card's own text allows, e.g. Relentless Rats. */
function copyLimit(info: CardInfo, normal: number): number {
  const f = info.def.faces[0]!;
  if (/\bBasic\b/.test(f.typeLine)) return Infinity;
  if (/a deck can have any number of cards named/i.test(f.oracleText)) return Infinity;
  const m = f.oracleText.match(/a deck can have (?:only )?(?:up to )?(one|two|three|four|five|six|seven|eight|nine) cards? named/i);
  return m ? ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"].indexOf(m[1]!.toLowerCase()) + 1 : normal;
}

export function validateCards(format: Format, cards: DeckCard[], infos: Map<string, CardInfo>): DeckIssue[] {
  const issues: DeckIssue[] = [];
  const of = (b: Board) => cards.filter((c) => c.board === b && infos.has(c.id));
  const count = (list: DeckCard[]) => list.reduce((n, c) => n + c.qty, 0);
  const name = (c: DeckCard) => infos.get(c.id)!.def.name;
  const main = of("main");
  const commanders = of("commander");
  const side = of("side");
  const played = [...main, ...commanders, ...(format === "commander" ? [] : side)];

  if (format === "commander") {
    const total = count(main) + count(commanders);
    if (!commanders.length) issues.push({ severity: "error", text: "No commander is set." });
    if (count(commanders) > 2) issues.push({ severity: "error", text: "A deck can have at most two commanders." });
    if (total !== 100) issues.push({ severity: "error", text: `The deck has ${total} cards. It needs exactly 100 including the commander.` });
    const legends = commanders.filter((c) => !canBeCommander(infos.get(c.id)!) && !isBackground(infos.get(c.id)!));
    if (legends.length) issues.push({ severity: "error", text: "Not a legal commander", cards: legends.map(name) });
    if (commanders.length === 2 && !canPair(infos.get(commanders[0]!.id)!, infos.get(commanders[1]!.id)!)) issues.push({ severity: "error", text: "These two commanders can't be paired", cards: commanders.map(name) });
    if (commanders.length) {
      const identity = new Set(commanders.flatMap((c) => infos.get(c.id)!.def.colorIdentity));
      const outside = main.filter((c) => infos.get(c.id)!.def.colorIdentity.some((x) => !identity.has(x)));
      if (outside.length) issues.push({ severity: "error", text: "Outside the commander's colour identity", cards: outside.map(name) });
    }
  } else {
    if (count(main) < 60) issues.push({ severity: "error", text: `The main deck has ${count(main)} cards. It needs at least 60.` });
    if (format !== "casual" && count(side) > 15) issues.push({ severity: "error", text: `The sideboard has ${count(side)} cards. The limit is 15.` });
  }

  const byId = new Map<string, number>();
  for (const c of played) byId.set(c.id, (byId.get(c.id) ?? 0) + c.qty);
  const limit = format === "commander" ? 1 : 4;
  const tooMany = [...byId].filter(([id, n]) => n > copyLimit(infos.get(id)!, limit)).map(([id, n]) => `${n} ${infos.get(id)!.def.name}`);
  if (tooMany.length) issues.push({ severity: "error", text: `More than ${limit} cop${limit === 1 ? "y" : "ies"}`, cards: tooMany });

  if (format !== "casual") {
    const status = (id: string) => infos.get(id)!.legalities[format];
    const banned = [...byId.keys()].filter((id) => status(id) === "banned");
    const illegal = [...byId.keys()].filter((id) => status(id) === "not_legal");
    const restricted = [...byId].filter(([id, n]) => status(id) === "restricted" && n > 1).map(([id]) => id);
    const names = (list: string[]) => list.map((id) => infos.get(id)!.def.name);
    if (banned.length) issues.push({ severity: "error", text: `Banned in ${format}`, cards: names(banned) });
    if (illegal.length) issues.push({ severity: "error", text: `Not legal in ${format}`, cards: names(illegal) });
    if (restricted.length) issues.push({ severity: "error", text: "Restricted to one copy", cards: names(restricted) });
    if (format === "commander") {
      const changers = [...byId.keys()].filter((id) => infos.get(id)!.gameChanger);
      if (changers.length) issues.push({ severity: "warning", text: `${changers.length} Game Changer${changers.length === 1 ? "" : "s"} (matters for bracket discussions)`, cards: names(changers) });
    }
  }
  return issues;
}

function canPair(a: CardInfo, b: CardInfo): boolean {
  const text = (c: CardInfo) => c.def.faces[0]!.oracleText;
  const line = (c: CardInfo, re: RegExp) => text(c).split("\n").some((l) => re.test(l));
  if (line(a, /^Partner(?: \(|$)/) && line(b, /^Partner(?: \(|$)/)) return true;
  if (line(a, new RegExp(`^Partner with ${escapeRe(b.def.faces[0]!.name)}`)) && line(b, new RegExp(`^Partner with ${escapeRe(a.def.faces[0]!.name)}`))) return true;
  // "Partner—Survivors", "Partner—Father & son" and similar: both must have the same group.
  const group = (c: CardInfo) => text(c).match(/^Partner—([^(\n]+)/m)?.[1]?.trim();
  if (group(a) && group(a) === group(b)) return true;
  if (line(a, /^Friends forever/) && line(b, /^Friends forever/)) return true;
  if ((line(a, /^Choose a Background/) && isBackground(b)) || (line(b, /^Choose a Background/) && isBackground(a))) return true;
  const doctor = (c: CardInfo) => /Time Lord Doctor$/.test(c.def.faces[0]!.typeLine);
  return (line(a, /^Doctor's companion/) && doctor(b)) || (line(b, /^Doctor's companion/) && doctor(a));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
