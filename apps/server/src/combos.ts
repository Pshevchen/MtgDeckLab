// Combos from Commander Spellbook. Only card names are sent, and only when you ask.

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CardStore } from "./cards.ts";
import { now, UserError } from "./db.ts";
import type { Row } from "./db.ts";
import type { Deck } from "./decks.ts";

export interface Combo {
  id: string;
  cards: { id: string; name: string; zones: string[]; mustBeCommander: boolean }[];
  /** Generic pieces such as "a sacrifice outlet". */
  needs: string[];
  produces: string[];
  steps: string;
  prerequisites: string;
  mana: string;
  popularity: number;
  /** For near misses: cards the deck lacks. */
  missing: { id: string; name: string }[];
}

interface Variant {
  id: string;
  uses: { card: { name: string; oracleId: string | null }; zoneLocations: string[]; mustBeCommander: boolean }[];
  requires: { template: { name: string } }[];
  produces: { feature: { name: string } }[];
  description: string;
  easyPrerequisites?: string;
  notablePrerequisites?: string;
  manaNeeded: string;
  popularity: number | null;
}

export class ComboFinder {
  private readonly db: DatabaseSync;
  private readonly cards: CardStore;

  constructor(db: DatabaseSync, cards: CardStore) {
    this.db = db;
    this.cards = cards;
  }

  async find(deck: Deck): Promise<{ included: Combo[]; almost: Combo[] }> {
    const infos = this.cards.getMany(deck.cards.map((c) => c.id));
    const list = (board: string) =>
      deck.cards.filter((c) => c.board === board && infos.has(c.id)).map((c) => ({ card: infos.get(c.id)!.def.name, quantity: c.qty })).sort((a, b) => a.card.localeCompare(b.card));
    const body = JSON.stringify({ commanders: list("commander"), main: list("main") });
    const key = createHash("sha256").update(body).digest("hex");
    const hit = this.db.prepare("SELECT data FROM combo_cache WHERE key = ? AND created > ?").get(key, new Date(Date.now() - 7 * 86400e3).toISOString()) as Row | undefined;
    if (hit) return JSON.parse(hit["data"] as string) as { included: Combo[]; almost: Combo[] };

    let res: Response;
    try {
      res = await fetch("https://backend.commanderspellbook.com/find-my-combos?limit=200", {
        method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "MtgDeckLab/0.1" }, body, signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new UserError("Commander Spellbook couldn't be reached. Combo search needs an internet connection.", 502);
    }
    if (!res.ok) throw new UserError(`Commander Spellbook answered with an error (${res.status}). Try again later.`, 502);
    const data = (await res.json()) as { results: { included: Variant[]; almostIncluded: Variant[] } };
    const have = new Set(deck.cards.filter((c) => c.board === "main" || c.board === "commander").map((c) => c.id));
    const convert = (v: Variant): Combo => {
      const cards = v.uses.map((u) => ({ id: u.card.oracleId ?? "", name: u.card.name, zones: u.zoneLocations, mustBeCommander: u.mustBeCommander }));
      return {
        id: v.id, cards, needs: v.requires.map((r) => r.template.name), produces: v.produces.map((p) => p.feature.name), steps: v.description,
        prerequisites: [v.easyPrerequisites, v.notablePrerequisites].filter(Boolean).join("\n"), mana: v.manaNeeded, popularity: v.popularity ?? 0,
        missing: cards.filter((c) => !have.has(c.id)).map(({ id, name }) => ({ id, name })),
      };
    };
    const sort = (l: Combo[]) => l.sort((a, b) => b.popularity - a.popularity);
    const out = { included: sort(data.results.included.map(convert)), almost: sort(data.results.almostIncluded.map(convert)).filter((c) => c.missing.length === 1).slice(0, 60) };
    this.db.prepare("INSERT OR REPLACE INTO combo_cache VALUES (?,?,?)").run(key, JSON.stringify(out), now());
    return out;
  }
}
