import { applyAction, createGame, nameOf, PLAYER_ZONES } from "../src/index.ts";
import type { ActionInput, CardDef, GameMode, GameState, ScenarioInput } from "../src/index.ts";
import data from "./cards.json" with { type: "json" };

export const CARDS = data as unknown as Record<string, CardDef>;
export const def = (name: string): CardDef => {
  const d = CARDS[name];
  if (!d) throw new Error(`No fixture for ${name}`);
  return d;
};
export const ids = (...names: string[]) => names.map((n) => def(n).id);

export interface TestSetup {
  mode?: GameMode;
  seed?: number;
  opponents?: number;
  commander?: string;
  hand?: string[];
  top?: string[];
  battlefield?: string[];
  graveyard?: string[];
  /** Cards left in the library besides everything staged. */
  filler?: number;
  mana?: ScenarioInput["mana"];
}

/** A game on turn 3, main phase, with exactly the given cards in place and a library of Plains. */
export function board(o: TestSetup = {}): GameState {
  const staged = [...(o.hand ?? []), ...(o.top ?? []), ...(o.battlefield ?? []), ...(o.graveyard ?? [])];
  return createGame({
    format: o.commander ? "commander" : "modern", mode: o.mode ?? "rules", seed: o.seed ?? 1, opponents: o.opponents ?? 1,
    commanders: o.commander ? [def(o.commander)] : [], main: [...staged.filter((n) => n !== o.commander).map(def), ...Array.from({ length: o.filler ?? 20 }, () => def("Plains"))],
    scenario: {
      hand: ids(...(o.hand ?? [])), handSize: (o.hand ?? []).length, top: ids(...(o.top ?? [])), battlefield: ids(...(o.battlefield ?? [])),
      graveyard: ids(...(o.graveyard ?? [])), startTurn: 3, mana: o.mana ?? {},
    },
  });
}

/** A small wrapper so tests read like a game. */
export class Table {
  s: GameState;
  constructor(s: GameState) {
    this.s = s;
  }
  do(a: ActionInput, force = false): this {
    this.s = applyAction(this.s, a, { force });
    return this;
  }
  find(name: string, zone?: string): string {
    const c = Object.values(this.s.cards).find((x) => nameOf(this.s, x.id) === name && (!zone || x.zone === zone));
    if (!c) throw new Error(`${name} not found${zone ? ` in ${zone}` : ""}`);
    return c.id;
  }
  count(name: string, zone: string): number {
    return Object.values(this.s.cards).filter((x) => nameOf(this.s, x.id) === name && x.zone === zone).length;
  }
  cast(name: string, extra: Partial<Extract<ActionInput, { type: "cast" }>> = {}): this {
    return this.do({ type: "cast", id: this.find(name, extra.id ? undefined : "hand"), ...extra });
  }
  targets(...targets: (string | null)[]): this {
    return this.do({ type: "answer", answer: { targets } });
  }
  pick(...picked: string[]): this {
    return this.do({ type: "answer", answer: { ids: picked } });
  }
  yes(yes = true): this {
    return this.do({ type: "answer", answer: { yes } });
  }
  resolve(): this {
    return this.do({ type: "pass" });
  }
  /** Passes until the given step. */
  to(step: GameState["step"]): this {
    for (let i = 0; i < 20 && this.s.step !== step; i++) this.do({ type: "pass" });
    if (this.s.step !== step) throw new Error(`Never reached ${step}, stuck in ${this.s.step}`);
    return this;
  }
  get me() {
    return this.s.players[0]!;
  }
  get opp() {
    return this.s.players[1]!;
  }
  /** Puts a creature on an opponent's side. */
  enemy(name: string, player = "p1"): string {
    const before = new Set(this.s.battlefield);
    this.do({ type: "addCard", def: def(name), zone: "battlefield", player });
    return this.s.battlefield.find((id) => !before.has(id))!;
  }
}

/** Every card is in exactly the place it says it is. */
export function checkConsistent(s: GameState) {
  const seen = new Map<string, string>();
  const note = (id: string, where: string) => {
    if (seen.has(id)) throw new Error(`${id} is in both ${seen.get(id)} and ${where}`);
    seen.set(id, where);
  };
  for (const p of s.players) for (const z of PLAYER_ZONES) for (const id of p.zones[z]) note(id, z);
  for (const id of s.battlefield) note(id, "battlefield");
  for (const c of Object.values(s.cards)) {
    if (c.zone === "stack") continue;
    if (seen.get(c.id) !== c.zone) throw new Error(`${c.id} says ${c.zone} but is in ${seen.get(c.id) ?? "nothing"}`);
  }
  for (const id of seen.keys()) if (!s.cards[id]) throw new Error(`${id} is listed but does not exist`);
}
