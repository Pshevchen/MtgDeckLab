// Changes Claude suggests. Creating one never changes a deck or a game: only `apply`, called from the user's click, does.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ActionInput, FaceScript, ScenarioInput } from "@mdl/engine";
import type { CardStore } from "../cards.ts";
import { now, UserError } from "../db.ts";
import type { Row } from "../db.ts";
import type { DeckCard, DeckChange, DeckStore, Format } from "../decks.ts";
import type { GameStore, GameView } from "../games.ts";
import type { ScenarioStore } from "../scenarios.ts";

export type Payload =
  | { kind: "deckChanges"; deckId: string; deckName: string; rev: number; changes: (DeckChange & { name: string; why?: string })[] }
  | { kind: "newDeck"; name: string; format: Format; cards: (DeckCard & { name: string })[]; notes: string; usd: number }
  | { kind: "gameActions"; gameId: string; rev: number; actions: ActionInput[]; steps: string[]; force: boolean }
  | { kind: "scenario"; deckId: string; deckName: string; rev: number; name: string; notes: string; scenario: ScenarioInput; summary: string[] }
  | { kind: "cardScript"; key: string; name: string; script: FaceScript; summary: string };

export interface Proposal {
  id: string;
  chatId: string;
  title: string;
  reason: string;
  payload: Payload;
  status: "open" | "applied" | "rejected";
  result: string;
  created: string;
}

export interface ApplyResult {
  proposal: Proposal;
  deckId?: string;
  scenarioId?: string;
  game?: GameView;
}

const toProposal = (r: Row): Proposal => ({
  id: r["id"] as string, chatId: r["chat_id"] as string, title: r["title"] as string, reason: r["reason"] as string, payload: JSON.parse(r["payload"] as string) as Payload,
  status: r["status"] as Proposal["status"], result: r["result"] as string, created: r["created"] as string,
});

export class ProposalStore {
  private readonly db: DatabaseSync;
  private readonly cards: CardStore;
  private readonly decks: DeckStore;
  private readonly games: GameStore;
  private readonly scenarios: ScenarioStore;

  constructor(db: DatabaseSync, cards: CardStore, decks: DeckStore, games: GameStore, scenarios: ScenarioStore) {
    this.db = db;
    this.cards = cards;
    this.decks = decks;
    this.games = games;
    this.scenarios = scenarios;
  }

  create(chatId: string, title: string, reason: string, payload: Payload): Proposal {
    const id = randomUUID();
    this.db.prepare("INSERT INTO proposals VALUES (?,?,?,?,?,?,'open','',?)").run(id, chatId, payload.kind, title, reason, JSON.stringify(payload), now());
    return this.get(id);
  }

  get(id: string): Proposal {
    const r = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new UserError("That suggestion no longer exists.", 404);
    return toProposal(r);
  }

  forChat(chatId: string): Proposal[] {
    return (this.db.prepare("SELECT * FROM proposals WHERE chat_id = ? ORDER BY created").all(chatId) as Row[]).map(toProposal);
  }

  private finish(id: string, status: Proposal["status"], result: string): Proposal {
    this.db.prepare("UPDATE proposals SET status = ?, result = ? WHERE id = ?").run(status, result, id);
    return this.get(id);
  }

  reject(id: string): Proposal {
    const p = this.get(id);
    if (p.status !== "open") throw new UserError("That suggestion was already handled.", 409);
    return this.finish(id, "rejected", "");
  }

  apply(id: string): ApplyResult {
    const p = this.get(id);
    if (p.status !== "open") throw new UserError("That suggestion was already handled.", 409);
    const x = p.payload;
    switch (x.kind) {
      case "deckChanges": {
        const deck = this.decks.get(x.deckId);
        if (deck.rev !== x.rev) throw new UserError("The deck changed after Claude suggested this. Ask Claude to look at it again.", 409);
        const saved = this.decks.applyChanges(deck.id, deck.rev, x.changes.map(({ id: card, board, delta }) => ({ id: card, board, delta })), `Claude: ${p.title}`);
        return { proposal: this.finish(id, "applied", `Saved as revision ${saved.rev}`), deckId: deck.id };
      }
      case "newDeck": {
        const deck = this.decks.create({ name: x.name, format: x.format, cards: x.cards.map(({ name: _, ...c }) => c), notes: x.notes }, "Built with Claude");
        return { proposal: this.finish(id, "applied", "Deck created"), deckId: deck.id };
      }
      case "gameActions": {
        const view = this.games.get(x.gameId);
        if (view.rev !== x.rev) throw new UserError("The game moved on after Claude suggested this. Ask Claude to look at it again.", 409);
        const game = this.games.act(x.gameId, x.rev, x.actions, x.force);
        return { proposal: this.finish(id, "applied", "Done in the game"), game };
      }
      case "scenario": {
        const deck = this.decks.get(x.deckId);
        if (deck.rev !== x.rev) throw new UserError("The deck changed after Claude suggested this. Ask Claude to look at it again.", 409);
        const s = this.scenarios.save(null, { deckId: x.deckId, name: x.name, notes: x.notes, scenario: x.scenario });
        return { proposal: this.finish(id, "applied", "Scenario saved"), deckId: x.deckId, scenarioId: s.id };
      }
      case "cardScript":
        if (!this.cards.get(x.key.slice(0, x.key.lastIndexOf(":")))) throw new UserError("That card is no longer in the card data.", 404);
        this.games.saveScript(x.key, x.name, x.script);
        return { proposal: this.finish(id, "applied", "Automation saved") };
    }
  }
}
