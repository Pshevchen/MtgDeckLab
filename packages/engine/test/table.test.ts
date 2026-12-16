import { describe, expect, it } from "vitest";
import { applyAction, automation, compileFace, createGame, makeRng, matches, mentionedTokens, parseFilter, parseManaCost, parseScript, RuleError, solvePayment, emptyPool } from "../src/index.ts";
import type { ActionInput, GameState } from "../src/index.ts";
import { board, CARDS, checkConsistent, def, ids, Table } from "./helpers.ts";

const deck = [...Object.values(CARDS).slice(0, 60), ...Array.from({ length: 39 }, () => def("Island"))];
const fresh = (seed: number, scenario = {}, mode: "tabletop" | "rules" = "tabletop") =>
  createGame({ format: "commander", mode, seed, opponents: 3, commanders: [def("Meren of Clan Nel Toth")], main: deck, scenario });

describe("shuffling and scenarios", () => {
  it("same seed, same shuffle; different seed, different shuffle", () => {
    const order = (s: GameState) => [...s.players[0]!.zones.hand, ...s.players[0]!.zones.library].join();
    expect(order(fresh(42))).toBe(order(fresh(42)));
    expect(order(fresh(42))).not.toBe(order(fresh(43)));
  });

  it("keeps every promise for many seeds", () => {
    const [ring, tutor, oracle, opt] = ids("Sol Ring", "Demonic Tutor", "Thassa's Oracle", "Opt") as [string, string, string, string];
    for (let seed = 1; seed <= 200; seed++) {
      const s = fresh(seed, { hand: [ring], top: [null, tutor], byTurn: [{ card: oracle, turn: 3 }, { card: opt, turn: 1 }] });
      checkConsistent(s);
      const me = s.players[0]!;
      const defs = (list: string[]) => list.map((id) => s.cards[id]!.def);
      expect(me.zones.hand).toHaveLength(7);
      expect(defs(me.zones.hand)).toContain(ring);
      expect(s.cards[me.zones.library[1]!]!.def).toBe(tutor);
      expect(defs([...me.zones.hand, ...me.zones.library.slice(0, 3)])).toContain(oracle);
      expect(defs([...me.zones.hand, ...me.zones.library.slice(0, 1)])).toContain(opt);
    }
  });

  it("explains impossible scenarios", () => {
    expect(() => fresh(1, { hand: ids("Sol Ring", "Sol Ring") })).toThrow(/more copies/);
    expect(() => fresh(1, { hand: ids("Sol Ring"), handSize: 1, top: ids("Opt"), byTurn: [{ card: def("Ponder").id, turn: 1 }] })).toThrow(/no room/);
  });

  it("London mulligan, with the first one free in multiplayer", () => {
    const t = new Table(fresh(5, {}, "rules"));
    t.do({ type: "mulligan" }).do({ type: "mulligan" });
    expect(t.me.zones.hand).toHaveLength(7);
    expect(() => t.do({ type: "keep" })).toThrow(/1 card/);
    t.do({ type: "keep", bottom: [t.me.zones.hand[0]!] });
    expect(t.s).toMatchObject({ phase: "playing", turn: 1, step: "main1" });
    expect(t.me.zones.hand).toHaveLength(7); // 6 kept + first draw
    checkConsistent(t.s);
  });
});

describe("tabletop mode", () => {
  it("lets you move anything anywhere", () => {
    const t = new Table(board({ mode: "tabletop", hand: ["Serra Angel", "Murder"] }));
    const angel = t.find("Serra Angel");
    t.do({ type: "move", ids: [angel], to: "battlefield" }).do({ type: "tap", ids: [angel], tapped: true });
    t.do({ type: "move", ids: [t.find("Murder")], to: "library", position: "bottom" });
    expect(t.me.zones.library.at(-1)).toBe(t.find("Murder"));
    t.do({ type: "nextTurn" });
    expect(t.s.cards[angel]!.tapped).toBe(false);
    expect(t.me.zones.hand).toHaveLength(1);
    checkConsistent(t.s);
  });

  it("swaps a card in place", () => {
    const t = new Table(board({ mode: "tabletop", hand: ["Serra Angel"] }));
    const id = t.find("Serra Angel");
    t.do({ type: "replaceCard", id, def: def("Sol Ring") });
    expect(t.find("Sol Ring", "hand")).toBe(id);
  });

  it("never loses or duplicates a card, and undo is exact", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const holder = { rng: seed };
      const rng = makeRng(holder);
      let s = applyAction(fresh(seed), { type: "keep" });
      const total = Object.keys(s.cards).length;
      let made = 0;
      for (let i = 0; i < 80; i++) {
        const all = Object.keys(s.cards);
        const any = () => all[rng.int(all.length)]!;
        const actions: ActionInput[] = [
          { type: "draw", n: 1 + rng.int(3) },
          { type: "move", ids: [any()], to: (["hand", "battlefield", "graveyard", "exile", "library", "stack"] as const)[rng.int(6)]!, ...(rng.int(2) ? { position: rng.int(5) } : {}) },
          { type: "shuffle" }, { type: "nextTurn" }, { type: "tap", ids: [any()], tapped: true }, { type: "replaceCard", id: any(), def: def("Opt") },
          { type: "attach", id: any(), to: s.battlefield[0] ?? null }, { type: "reorder", id: any(), before: any() }, { type: "counter", id: any(), kind: "+1/+1", delta: 1 },
        ];
        const before = s;
        const copy = JSON.stringify(s);
        try {
          s = applyAction(s, actions[rng.int(actions.length)]!);
        } catch (e) {
          if (!(e instanceof RuleError)) throw e;
        }
        expect(JSON.stringify(before)).toBe(copy);
        checkConsistent(s);
      }
      expect(Object.keys(s.cards)).toHaveLength(total + made);
    }
  });
});

describe("random play in rules mode", () => {
  it("stays consistent whatever is done", async () => {
    const { playOptions } = await import("../src/index.ts");
    for (let seed = 1; seed <= 30; seed++) {
      const rng = makeRng({ rng: seed * 7 });
      let s = applyAction(fresh(seed, {}, "rules"), { type: "keep" });
      const real = Object.values(s.cards).filter((c) => !c.isToken).length;
      for (let i = 0; i < 150 && s.phase === "playing"; i++) {
        s = step(s, rng, playOptions);
        checkConsistent(s);
        expect(Object.values(s.cards).filter((c) => !c.isToken)).toHaveLength(real);
      }
    }
  });
});

function step(s: GameState, rng: ReturnType<typeof makeRng>, playOptions: typeof import("../src/index.ts").playOptions): GameState {
  const some = (from: string[], n: number) => rng.shuffle([...from]).slice(0, n);
  const tryIt = (a: ActionInput) => {
    try {
      return applyAction(s, a);
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      return null;
    }
  };
  const p = s.pending;
  if (p) {
    switch (p.kind) {
      case "cards": case "legend": case "handSize": return applyAction(s, { type: "answer", answer: { ids: some(p.from, p.max) } });
      case "arrange": return applyAction(s, { type: "answer", answer: { top: p.cards } });
      case "yesno": case "commander": return applyAction(s, { type: "answer", answer: { yes: !!rng.int(2) } });
      case "option": case "modes": return applyAction(s, { type: "answer", answer: { options: Array.from({ length: Math.max(1, p.min) }, (_, i) => i) } });
      case "name": case "creatureType": return applyAction(s, { type: "answer", answer: { name: "Island" } });
      case "manual": return applyAction(s, { type: "answer", answer: {} });
      case "targets": {
        const pool = [...s.players.map((x) => x.id), ...s.battlefield, ...s.stack.map((x) => x.id), ...s.players[0]!.zones.graveyard];
        for (let i = 0; i < 400; i++) {
          const r = tryIt({ type: "answer", answer: { targets: p.specs.map(() => pool[rng.int(pool.length)]!) } });
          if (r) return r;
        }
        return applyAction(s, { type: "setMode", mode: "tabletop" });
      }
    }
  }
  const options = [...s.players[0]!.zones.hand, ...s.players[0]!.zones.command, ...s.battlefield].flatMap((id) => playOptions(s, id)).filter((o) => !o.reason && o.kind !== "mana");
  if (options.length && rng.int(3)) {
    const o = options[rng.int(options.length)]!;
    const costIds = o.picks.flatMap((k) => some(k.from, k.n));
    const a: ActionInput =
      o.kind === "land" ? { type: "playLand", id: o.id, face: o.face, payLife: !!o.payLife }
        : o.kind === "cast" ? { type: "cast", id: o.id, face: o.face, x: o.maxX, kicked: !!o.kicked, free: !!o.free, costIds }
          : { type: "activate", id: o.id, ability: o.ability!, x: o.maxX, costIds };
    const r = tryIt(a);
    if (r) return r;
  }
  return applyAction(s, { type: "pass" });
}

describe("mana solver", () => {
  const src = (id: string, ...options: string[]) => options.map((o, option) => ({ id, ability: 0, option, produces: o.split("") as never[], penalty: 0 }));
  it("finds the one assignment that works", () => {
    const sources = [...src("tower", "W", "U", "B"), ...src("river", "U", "B"), ...src("island", "U")];
    const p = solvePayment(parseManaCost("{W}{U}{B}"), 0, emptyPool(), sources, 20);
    expect(p?.sources.map((x) => `${x.id}:${x.produces[0]}`).sort()).toEqual(["island:U", "river:B", "tower:W"]);
  });
  it("handles hybrid, Phyrexian and impossible costs", () => {
    expect(solvePayment(parseManaCost("{W/U}{W/U}"), 0, emptyPool(), [...src("a", "W"), ...src("b", "U")], 20)).not.toBeNull();
    expect(solvePayment(parseManaCost("{1}{B/P}{B/P}"), 0, emptyPool(), src("a", "C"), 20)?.life).toBe(4);
    expect(solvePayment(parseManaCost("{G}{G}"), 0, emptyPool(), [...src("a", "G"), ...src("b", "U")], 20)).toBeNull();
  });
  it("gives up quickly on big impossible boards", () => {
    const many = Array.from({ length: 30 }, (_, i) => src(`l${i}`, "U", "B", "R")).flat();
    const t0 = performance.now();
    expect(solvePayment(parseManaCost("{20}{G}{G}"), 0, emptyPool(), many, 20)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("card text parser", () => {
  it("automates common staples fully", () => {
    for (const n of ["Sol Ring", "Command Tower", "Cultivate", "Llanowar Elves", "Lightning Bolt", "Counterspell", "Murder", "Wrath of God", "Demonic Tutor", "Solemn Simulacrum",
      "Eternal Witness", "Reanimate", "Blood Artist", "Krenko, Mob Boss", "Rancor", "Skullclamp", "Phyrexian Arena", "Polluted Delta", "Austere Command", "Grapeshot", "Raise the Alarm"]) {
      expect([n, automation(def(n)).manual]).toEqual([n, []]);
    }
  });

  it("marks what it does not understand instead of guessing", () => {
    for (const n of ["Rhystic Study", "Teferi's Protection", "Propaganda", "Mizzix of the Izmagnus", "Hedge Shredder"]) expect(automation(def(n)).manual.length, n).toBeGreaterThan(0);
  });

  it("leaves an X it can't know to the player", () => {
    for (const n of ["Rise of the Hobgoblins", "Spell Swindle"]) expect(automation(def(n)).manual.length, n).toBeGreaterThan(0);
  });

  it("reads more triggers and conditions", () => {
    const trig = (n: string) => compileFace(def(n), 0).triggered.map((x) => [x.event, x.subject, JSON.stringify(x.effects)]);
    expect(trig("Angel of Finality")).toEqual([["enters", "self", '[{"op":"exileGraveyard","who":{"target":0}}]']]);
    expect(trig("Felidar Sovereign")[0]![2]).toBe('[{"op":"if","cond":{"lifeMin":40},"then":[{"op":"win"}]}]');
    expect(trig("Knight of the White Orchid")[0]![2]).toContain('"opponentMore":{"types":["land"]}');
    expect(trig("Angelic Sleuth")[0]![2]).toContain('"eventHadCounters":true');
    expect(trig("Exemplar of Light")[1]!.slice(0, 2)).toEqual(["plusCounters", "self"]);
    expect(compileFace(def("Tome of Legends"), 0).triggered.map((x) => [x.event, x.filter])).toEqual([
      ["enters", { commander: true, controller: "you" }], ["attacks", { commander: true, controller: "you" }],
    ]);
    expect(compileFace(def("Giada, Font of Hope"), 0).manual).toEqual([]);
    // Abilities that work from the graveyard never see the event, so they stay manual.
    for (const n of ["Vivi's Persistence", "Bloodghast"]) expect(automation(def(n)).manual.length, n).toBeGreaterThan(0);
  });

  it("reads counters that go on a player", () => {
    const daxos = compileFace(def("Daxos the Returned"), 0);
    expect(daxos.triggered[0]).toMatchObject({ event: "cast", filter: { types: ["enchantment"] }, effects: [{ op: "playerCounter", who: "you", kind: "experience", n: 1 }] });
    const ezuri = compileFace(def("Ezuri, Claw of Progress"), 0);
    expect(ezuri.triggered.map((t) => t.effects)).toEqual([
      [{ op: "playerCounter", who: "you", kind: "experience", n: 1 }],
      [{ op: "counter", what: { target: 0 }, kind: "+1/+1", n: { playerCounters: "experience" } }],
    ]);
    expect(parseScript(JSON.parse(JSON.stringify(compileFace(def("Meren of Clan Nel Toth"), 0)))).triggered).toHaveLength(2);
  });

  it("finds the tokens a card mentions", () => {
    const of = (n: string) => mentionedTokens(def(n).faces[0]!.oracleText).map((m) => [m.n, m.token.name, m.variable, m.token.keywords.join()]);
    expect(of("Ovika, Enigma Goliath")).toEqual([[1, "Phyrexian Goblin", false, ""]]);
    expect(of("Manaform Hellkite")).toEqual([[1, "Dragon Illusion", true, "flying,haste"]]);
    expect(of("Mardu Monument")).toEqual([[3, "Warrior", false, ""]]);
    expect(of("Lightning Bolt")).toEqual([]);
  });

  it("reads 'one or more' modes correctly", () => {
    expect(compileFace(def("Black Market Connections"), 0).triggered[0]!.modes).toMatchObject({ min: 1, max: 3 });
  });

  it("understands noun phrases or rejects them", () => {
    expect(parseFilter("nonland permanent an opponent controls")).toEqual({ controller: "opponent", notTypes: ["land"], types: ["permanent"] });
    expect(parseFilter("Elf or Goblin creatures you control")).toMatchObject({ controller: "you", subtypes: ["elf", "goblin"], types: ["creature"] });
    expect(parseFilter("creature that was dealt damage this turn")).toBeNull();
    expect(parseFilter("modified creature you control")).toBeNull();
  });

  it("matches plural and irregular types", () => {
    const look = { info: { supertypes: [], types: ["creature"], subtypes: ["elf"] }, name: "x", colors: [], cmc: 1, power: 1, toughness: 1, keywords: [], isToken: false, tapped: false, attacking: false, controller: "p0" };
    expect(matches(parseFilter("other Elves you control")!, look, "p0")).toBe(true);
  });

  it("validates saved scripts", () => {
    expect(() => parseScript({ spell: { targets: [], effects: [{ op: "destroy", what: { target: 0 } }] } })).toThrow(/target 0/);
    expect(() => parseScript({ spell: { targets: [], effects: [{ op: "runCode", code: "1" }] } })).toThrow();
    expect(parseScript({ spell: { targets: [], effects: [{ op: "draw", who: "you", n: 2 }] } }).spell!.effects).toHaveLength(1);
  });
});
