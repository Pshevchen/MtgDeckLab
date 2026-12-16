// Starting a game: a random shuffle by default, or a staged "scenario" where chosen cards are guaranteed.

import { produce } from "immer";
import { z } from "zod";
import { emptyPool } from "./mana.ts";
import { makeRng } from "./rng.ts";
import { draw, log, makeCard, moveCard } from "./rules/core.ts";
import { scriptOf } from "./rules/chars.ts";
import { settle } from "./rules/resolve.ts";
import type { CardDef, FaceScript, GameMode, GameState, Player } from "./types.ts";
import { MANA_TYPES, RuleError, YOU } from "./types.ts";

const oracle = z.string().min(1).max(400);

export const scenarioSchema = z.object({
  /** Guaranteed in the opening hand (oracle ids; repeat an id for several copies). */
  hand: z.array(oracle).max(20).default([]),
  /** Total opening hand size; random cards fill the gap. */
  handSize: z.number().int().min(0).max(20).default(7),
  /** Exact order of the next draws. null = a random card in that position. */
  top: z.array(oracle.nullable()).max(60).default([]),
  /** Somewhere in the cards seen by this turn (opening hand plus draws). */
  byTurn: z.array(z.object({ card: oracle, turn: z.number().int().min(1).max(30) })).max(30).default([]),
  battlefield: z.array(oracle).max(60).default([]),
  graveyard: z.array(oracle).max(100).default([]),
  exile: z.array(oracle).max(100).default([]),
  /** Start on this turn, in the first main phase, skipping the mulligan. 0 = a normal game from the start. */
  startTurn: z.number().int().min(0).max(50).default(0),
  mana: z.partialRecord(z.enum(["W", "U", "B", "R", "G", "C"]), z.number().int().min(0).max(99)).default({}),
  life: z.number().int().min(1).max(999).nullable().default(null),
  opponentLife: z.number().int().min(1).max(999).nullable().default(null),
});
export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioInput = z.input<typeof scenarioSchema>;

export interface SetupOptions {
  format: string;
  mode: GameMode;
  seed: number;
  opponents: number;
  commanders: CardDef[];
  /** One entry per physical card. */
  main: CardDef[];
  scripts?: Record<string, FaceScript>;
  scenario?: ScenarioInput;
  drawOnFirstTurn?: boolean;
}

function makePlayer(id: string, name: string, life: number, isDummy: boolean): Player {
  return { id, name, isDummy, life, counters: {}, commanderDamage: {}, zones: { library: [], hand: [], graveyard: [], exile: [], command: [] }, lost: false };
}

export function createGame(o: SetupOptions): GameState {
  const commanderGame = o.commanders.length > 0;
  const scenario = scenarioSchema.parse(o.scenario ?? {});
  const startLife = commanderGame ? 40 : 20;
  const defs: Record<string, CardDef> = {};
  for (const d of [...o.commanders, ...o.main]) defs[d.id] = d;
  const opponents = Math.max(0, Math.min(3, o.opponents));

  const base: GameState = {
    version: 1, format: o.format, mode: o.mode, seed: o.seed, rng: o.seed | 0, nextId: 1, turn: 0, step: "untap", phase: "mulligan", mulligans: 0,
    drawOnFirstTurn: o.drawOnFirstTurn ?? opponents !== 1,
    players: [
      makePlayer(YOU, "You", scenario.life ?? startLife, false),
      ...Array.from({ length: opponents }, (_, i) => makePlayer(`p${i + 1}`, `Opponent ${i + 1}`, scenario.opponentLife ?? startLife, true)),
    ],
    cards: {}, battlefield: [], stack: [], defs, scripts: o.scripts ?? {}, pool: emptyPool(), landsPlayed: 0, spellsCast: 0, extraTurns: 0, triggers: [],
    resolution: null, pending: null, drewFromEmpty: false, result: null, log: [],
  };

  return produce(base, (s: GameState) => {
    for (const d of o.commanders) s.players[0]!.zones.command.push(makeCard(s, d.id, YOU, "command", { isCommander: true }).id);
    const rest = makeRng(s).shuffle(o.main.map((d) => makeCard(s, d.id, YOU, "library").id));
    stage(s, rest, scenario);
  });
}

/** Deals a shuffled pile according to the scenario. Cards that are not mentioned stay random. */
function stage(s: GameState, pile: string[], sc: Scenario) {
  const rng = makeRng(s);
  const me = s.players[0]!;
  const missing: string[] = [];
  const take = (oracleId: string): string | null => {
    const i = pile.findIndex((id) => s.cards[id]!.def === oracleId);
    if (i < 0) {
      // A commander can also be staged on the battlefield or elsewhere.
      const c = me.zones.command.find((id) => s.cards[id]!.def === oracleId);
      if (c) return me.zones.command.splice(me.zones.command.indexOf(c), 1)[0]!;
      missing.push(s.defs[oracleId]?.name ?? oracleId);
      return null;
    }
    return pile.splice(i, 1)[0]!;
  };
  const takeAll = (list: string[]) => list.map(take).filter((id): id is string => !!id);

  const battlefield = takeAll(sc.battlefield);
  const graveyard = takeAll(sc.graveyard);
  const exile = takeAll(sc.exile);
  const fixedHand = takeAll(sc.hand);
  const topFixed = sc.top.map((t) => (t === null ? null : take(t)));
  const timed = sc.byTurn.map((b) => ({ id: take(b.card), turn: b.turn })).filter((b): b is { id: string; turn: number } => !!b.id);

  if (missing.length) throw new RuleError(`The scenario needs more copies than the deck has: ${[...new Set(missing)].join(", ")}.`);
  const handSize = Math.max(sc.handSize, fixedHand.length);

  // Positions: the hand is 0..handSize-1, then draws in order. A slot is free when nothing is fixed there.
  const firstDrawTurn = sc.startTurn > 0 ? sc.startTurn + 1 : s.drawOnFirstTurn ? 1 : 2;
  const slots: (string | null)[] = [...fixedHand, ...Array<null>(handSize - fixedHand.length).fill(null), ...topFixed];
  for (const b of [...timed].sort((x, y) => x.turn - y.turn)) {
    const seen = handSize + Math.max(0, b.turn - firstDrawTurn + 1);
    while (slots.length < seen) slots.push(null);
    const free = Array.from({ length: seen }, (_, i) => i).filter((i) => slots[i] === null);
    if (!free.length) throw new RuleError(`There is no room to draw ${s.defs[s.cards[b.id]!.def]!.name} by turn ${b.turn}: every draw up to then is already fixed.`);
    slots[free[rng.int(free.length)]!] = b.id;
  }
  const ordered: string[] = [];
  for (const slot of slots) {
    const id = slot ?? pile.shift();
    if (id) ordered.push(id);
  }
  ordered.push(...pile);

  me.zones.library = [];
  for (const id of ordered) {
    s.cards[id]!.zone = "library";
    me.zones.library.push(id);
  }
  const commanderBack = (id: string) => {
    if (s.cards[id]!.isCommander) s.cards[id]!.zone = "command";
  };
  for (const id of battlefield) {
    commanderBack(id);
    s.cards[id]!.zone = "command"; // a neutral origin, so moving in applies loyalty and similar counters
    moveCard(s, id, "battlefield", { tapped: false });
    s.cards[id]!.sick = false;
    // Staged cards are past their enter triggers, so Animate Dead has nothing left to bring back: attach it by hand.
    if (scriptOf(s, s.cards[id]!).enchant?.kind === "graveyard" && s.cards[id]!.askHost) {
      delete s.cards[id]!.askHost;
      s.cards[id]!.loose = true;
    }
  }
  for (const id of graveyard) moveCard(s, id, "graveyard");
  for (const id of exile) moveCard(s, id, "exile");
  for (const c of Object.values(s.cards)) delete c.askCommand;
  s.triggers = [];

  const staged = fixedHand.length + topFixed.filter(Boolean).length + timed.length + battlefield.length + graveyard.length + exile.length;
  draw(s, handSize);
  s.drewFromEmpty = false;
  log(s, staged ? `Staged game: ${staged} card${staged === 1 ? "" : "s"} placed, the rest shuffled (seed ${s.seed}).` : `Shuffled (seed ${s.seed}).`);

  if (sc.startTurn > 0) {
    s.turn = sc.startTurn;
    s.step = "main1";
    s.phase = "playing";
    for (const t of MANA_TYPES) s.pool[t] = sc.mana[t] ?? 0;
    log(s, `Turn ${s.turn}`, "turn");
    settle(s);
  }
}
