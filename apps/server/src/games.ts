// Live games. The server owns the state; the browser and Claude both act through the same checked actions.

import { randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { applyAction, createGame, nameOf, RuleError, scenarioSchema } from "@mdl/engine";
import type { ActionInput, CardDef, FaceScript, GameState, ScenarioInput } from "@mdl/engine";
import type { CardStore } from "./cards.ts";
import { now, UserError } from "./db.ts";
import type { Row } from "./db.ts";
import type { Deck, DeckStore } from "./decks.ts";

export const setupSchema = z.object({
  deckId: z.string(),
  mode: z.enum(["rules", "tabletop"]).default("rules"),
  opponents: z.number().int().min(0).max(3).default(3),
  seed: z.number().int().min(1).max(2147483647).optional(),
  drawOnFirstTurn: z.boolean().optional(),
  scenario: scenarioSchema.optional(),
  scenarioName: z.string().max(100).optional(),
});
export type Setup = z.infer<typeof setupSchema>;

interface Live {
  id: string;
  deckId: string | null;
  name: string;
  rev: number;
  state: GameState;
  undo: GameState[];
  redo: GameState[];
  setup: Setup;
  timer: NodeJS.Timeout | null;
}

export interface GameView {
  id: string;
  deckId: string | null;
  name: string;
  rev: number;
  canUndo: number;
  canRedo: number;
  setup: Setup;
  state: GameState;
}

const MEMORY_UNDO = 200;
const SAVED_UNDO = 20;

export class StaleError extends UserError {
  readonly view: GameView;
  constructor(view: GameView) {
    super("The game moved on. The latest position is shown now.", 409);
    this.view = view;
  }
}

/** The definition used in play, with the deck's chosen picture. */
export const withPrint = (def: CardDef, print?: string): CardDef => (print ? { ...def, imageId: print } : def);

export class GameStore {
  private readonly db: DatabaseSync;
  private readonly cards: CardStore;
  private readonly decks: DeckStore;
  private readonly live = new Map<string, Live>();

  constructor(db: DatabaseSync, cards: CardStore, decks: DeckStore) {
    this.db = db;
    this.cards = cards;
    this.decks = decks;
  }

  // -------------------------------------------------------------- scripts

  scripts(): Record<string, FaceScript> {
    const out: Record<string, FaceScript> = {};
    for (const r of this.db.prepare("SELECT key, script FROM card_scripts").all() as Row[]) out[r["key"] as string] = JSON.parse(r["script"] as string) as FaceScript;
    return out;
  }

  saveScript(key: string, name: string, script: FaceScript) {
    this.db.prepare("INSERT OR REPLACE INTO card_scripts VALUES (?,?,?,?)").run(key, name, JSON.stringify(script), now());
    // Games in progress pick it up straight away.
    for (const g of this.live.values()) {
      const defId = key.slice(0, key.lastIndexOf(":"));
      if (g.state.defs[defId]) this.push(g, { ...g.state, scripts: { ...g.state.scripts, [key]: script } });
    }
  }

  removeScript(key: string) {
    this.db.prepare("DELETE FROM card_scripts WHERE key = ?").run(key);
    for (const g of this.live.values()) {
      if (!g.state.scripts[key]) continue;
      const { [key]: _, ...scripts } = g.state.scripts;
      this.push(g, { ...g.state, scripts });
    }
  }

  // -------------------------------------------------------------- setup

  build(deck: Deck, setup: Setup): GameState {
    const infos = this.cards.getMany(deck.cards.map((c) => c.id));
    const expand = (board: "main" | "commander") =>
      deck.cards.filter((c) => c.board === board).flatMap((c) => {
        const info = infos.get(c.id);
        return info ? Array.from({ length: c.qty }, () => withPrint(info.def, c.print)) : [];
      });
    const main = expand("main");
    if (!main.length) throw new UserError("This deck has no cards to play with.");
    const ids = new Set([...main, ...expand("commander")].map((d) => d.id));
    const scripts = Object.fromEntries(Object.entries(this.scripts()).filter(([k]) => ids.has(k.slice(0, k.lastIndexOf(":")))));
    return createGame({
      format: deck.format, mode: setup.mode, seed: setup.seed ?? 1, opponents: setup.opponents, commanders: expand("commander"), main, scripts,
      ...(setup.scenario ? { scenario: setup.scenario as ScenarioInput } : {}), ...(setup.drawOnFirstTurn !== undefined ? { drawOnFirstTurn: setup.drawOnFirstTurn } : {}),
    });
  }

  create(input: Setup): GameView {
    const deck = this.decks.get(input.deckId);
    const setup: Setup = { ...input, seed: input.seed ?? randomInt(1, 2147483647) };
    const state = this.build(deck, setup);
    const id = randomUUID();
    const g: Live = { id, deckId: deck.id, name: `${deck.name}${setup.scenarioName ? ` · ${setup.scenarioName}` : ""}`, rev: 1, state, undo: [], redo: [], setup, timer: null };
    const t = now();
    this.db.prepare("INSERT INTO games VALUES (?,?,?,?,?,?,?,?,?)").run(id, deck.id, g.name, 1, JSON.stringify(state), "[]", JSON.stringify(setup), t, t);
    this.live.set(id, g);
    this.prune();
    return this.view(g);
  }

  /** Keeps the list of saved games manageable. */
  private prune() {
    this.db.exec("DELETE FROM games WHERE id NOT IN (SELECT id FROM games ORDER BY updated DESC LIMIT 60)");
  }

  list(): { id: string; deckId: string | null; name: string; turn: number; mode: string; updated: string }[] {
    this.flush();
    return (this.db.prepare("SELECT id, deck_id, name, updated, json_extract(state, '$.turn') turn, json_extract(state, '$.mode') mode FROM games ORDER BY updated DESC").all() as Row[]).map((r) => ({
      id: r["id"] as string, deckId: r["deck_id"] as string | null, name: r["name"] as string, turn: r["turn"] as number, mode: r["mode"] as string, updated: r["updated"] as string,
    }));
  }

  remove(id: string) {
    const g = this.live.get(id);
    if (g?.timer) clearTimeout(g.timer);
    this.live.delete(id);
    this.db.prepare("DELETE FROM games WHERE id = ?").run(id);
  }

  // -------------------------------------------------------------- live state

  private load(id: string): Live {
    const hit = this.live.get(id);
    if (hit) return hit;
    const r = this.db.prepare("SELECT * FROM games WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new UserError("That game no longer exists.", 404);
    const state = JSON.parse(r["state"] as string) as GameState;
    // Undo steps are saved without the (identical) card definitions.
    const undo = (JSON.parse(r["undo"] as string) as Omit<GameState, "defs">[]).map((u) => ({ ...u, defs: state.defs }));
    const g: Live = {
      id, deckId: r["deck_id"] as string | null, name: r["name"] as string, rev: r["rev"] as number, state, undo, redo: [], setup: JSON.parse(r["setup"] as string) as Setup, timer: null,
    };
    this.live.set(id, g);
    return g;
  }

  private view(g: Live): GameView {
    return { id: g.id, deckId: g.deckId, name: g.name, rev: g.rev, canUndo: g.undo.length, canRedo: g.redo.length, setup: g.setup, state: g.state };
  }

  get(id: string): GameView {
    return this.view(this.load(id));
  }

  private push(g: Live, state: GameState) {
    if (state === g.state) return;
    g.undo.push(g.state);
    if (g.undo.length > MEMORY_UNDO) g.undo.shift();
    g.redo = [];
    g.state = state;
    this.touch(g);
  }

  private touch(g: Live) {
    g.rev++;
    g.timer ??= setTimeout(() => this.persist(g), 800);
  }

  private persist(g: Live) {
    if (g.timer) clearTimeout(g.timer);
    g.timer = null;
    const undo = g.undo.slice(-SAVED_UNDO).map(({ defs: _, ...rest }) => rest);
    this.db.prepare("UPDATE games SET rev = ?, state = ?, undo = ?, updated = ? WHERE id = ?").run(g.rev, JSON.stringify(g.state), JSON.stringify(undo), now(), g.id);
  }

  /** Writes every unsaved game. Called before listing and on shutdown. */
  flush() {
    for (const g of this.live.values()) if (g.timer) this.persist(g);
  }

  /** Applies one or more actions as a single undo step. */
  act(id: string, baseRev: number, actions: ActionInput[], force = false): GameView {
    const g = this.load(id);
    if (g.rev !== baseRev) throw new StaleError(this.view(g));
    this.push(g, this.run(g.state, actions, force));
    return this.view(g);
  }

  /** Checks actions without changing anything. */
  run(state: GameState, actions: ActionInput[], force = false): GameState {
    let s = state;
    for (const [i, a] of actions.entries()) {
      try {
        s = applyAction(s, a, { force });
      } catch (e) {
        if (e instanceof RuleError) throw new UserError(actions.length > 1 ? `Step ${i + 1} (${a.type}): ${e.message}` : e.message, 422);
        if (e instanceof z.ZodError) throw new UserError(`Step ${i + 1}: ${z.prettifyError(e)}`, 400);
        throw e;
      }
    }
    return s;
  }

  undo(id: string, baseRev: number, steps = 1): GameView {
    const g = this.load(id);
    if (g.rev !== baseRev) throw new StaleError(this.view(g));
    for (let i = 0; i < steps && g.undo.length; i++) {
      g.redo.push(g.state);
      g.state = g.undo.pop()!;
    }
    this.touch(g);
    return this.view(g);
  }

  redo(id: string, baseRev: number): GameView {
    const g = this.load(id);
    if (g.rev !== baseRev) throw new StaleError(this.view(g));
    const next = g.redo.pop();
    if (next) {
      g.undo.push(g.state);
      g.state = next;
      this.touch(g);
    }
    return this.view(g);
  }

  /** Replaces a card in play, optionally making the same change to the saved deck. */
  swap(id: string, baseRev: number, cardId: string, oracleId: string, saveToDeck: boolean): { view: GameView; deck: Deck | null } {
    const g = this.load(id);
    if (g.rev !== baseRev) throw new StaleError(this.view(g));
    const card = g.state.cards[cardId];
    const info = this.cards.get(oracleId);
    if (!card || !info) throw new UserError("That card isn't available.", 404);
    let deck: Deck | null = null;
    const next = this.run(g.state, [{ type: "replaceCard", id: cardId, def: info.def }]);
    if (saveToDeck) {
      if (!g.deckId) throw new UserError("The deck this game was started from was deleted, so the swap can only be made in this game.");
      if (card.isToken || card.owner !== "p0") throw new UserError("Only cards from your own deck can be saved to it.");
      const board = card.isCommander ? "commander" : "main";
      const d = this.decks.get(g.deckId);
      if (!d.cards.some((c) => c.id === card.def && c.board === board)) {
        throw new UserError(`${nameOf(g.state, cardId)} is no longer in the saved deck, so there is nothing to replace there. Swap it for this game only.`);
      }
      deck = this.decks.applyChanges(d.id, d.rev, [{ id: card.def, board, delta: -1 }, { id: oracleId, board, delta: 1 }]);
    }
    this.push(g, next);
    return { view: this.view(g), deck };
  }
}
