// Saved scenarios: staged hands, draw orders and boards for a deck.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { RuleError, scenarioSchema } from "@mdl/engine";
import type { Scenario, ScenarioInput } from "@mdl/engine";
import { now, UserError } from "./db.ts";
import type { Row } from "./db.ts";
import type { DeckStore } from "./decks.ts";
import type { GameStore } from "./games.ts";

export interface SavedScenario {
  id: string;
  deckId: string;
  name: string;
  notes: string;
  scenario: Scenario;
  updated: string;
}

const toScenario = (r: Row): SavedScenario => ({
  id: r["id"] as string, deckId: r["deck_id"] as string, name: r["name"] as string, notes: r["notes"] as string,
  scenario: scenarioSchema.parse(JSON.parse(r["data"] as string)), updated: r["updated"] as string,
});

export class ScenarioStore {
  private readonly db: DatabaseSync;
  private readonly decks: DeckStore;
  private readonly games: GameStore;

  constructor(db: DatabaseSync, decks: DeckStore, games: GameStore) {
    this.db = db;
    this.decks = decks;
    this.games = games;
  }

  list(deckId: string): SavedScenario[] {
    return (this.db.prepare("SELECT * FROM scenarios WHERE deck_id = ? ORDER BY updated DESC").all(deckId) as Row[]).map(toScenario);
  }

  /** Throws a readable error when the deck can't produce this scenario. */
  check(deckId: string, scenario: ScenarioInput) {
    try {
      this.games.build(this.decks.get(deckId), { deckId, mode: "rules", opponents: 3, seed: 1, scenario: scenarioSchema.parse(scenario) });
    } catch (e) {
      if (e instanceof RuleError) throw new UserError(e.message);
      throw e;
    }
  }

  save(id: string | null, input: { deckId: string; name: string; notes: string; scenario: ScenarioInput }): SavedScenario {
    this.check(input.deckId, input.scenario);
    const key = id ?? randomUUID();
    this.db.prepare("INSERT OR REPLACE INTO scenarios VALUES (?,?,?,?,?,?)").run(key, input.deckId, input.name, input.notes, JSON.stringify(scenarioSchema.parse(input.scenario)), now());
    return toScenario(this.db.prepare("SELECT * FROM scenarios WHERE id = ?").get(key) as Row);
  }

  remove(id: string) {
    this.db.prepare("DELETE FROM scenarios WHERE id = ?").run(id);
  }
}
