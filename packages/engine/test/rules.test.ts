import { describe, expect, it } from "vitest";
import { chars, playOptions, poolTotal } from "../src/index.ts";
import { board, checkConsistent, def, Table } from "./helpers.ts";

describe("mana and casting", () => {
  it("pays automatically and keeps flexible lands for later", () => {
    const t = new Table(board({ hand: ["Grizzly Bears"], battlefield: ["Forest", "Island", "Command Tower"] }));
    t.cast("Grizzly Bears");
    expect(t.s.cards[t.find("Command Tower")]!.tapped).toBe(false);
    expect(t.s.stack).toHaveLength(1);
    t.resolve();
    expect(t.count("Grizzly Bears", "battlefield")).toBe(1);
  });

  it("refuses a spell without the right colours, but lets you do it anyway", () => {
    const t = new Table(board({ hand: ["Serra Angel"], battlefield: ["Island", "Forest"] }));
    expect(() => t.cast("Serra Angel")).toThrow(/mana/i);
    t.do({ type: "cast", id: t.find("Serra Angel") }, true).resolve();
    expect(t.count("Serra Angel", "battlefield")).toBe(1);
    expect(t.s.cards[t.find("Island")]!.tapped).toBe(false);
  });

  it("spends colourless sources on generic costs first", () => {
    const t = new Table(board({ hand: ["Cultivate"], battlefield: ["Forest", "Swamp", "Swamp", "Sol Ring"] }));
    t.cast("Cultivate");
    expect(t.s.cards[t.find("Sol Ring")]!.tapped).toBe(true);
    expect(t.s.cards[t.find("Swamp")]!.tapped).toBe(false);
  });

  it("enforces sorcery timing and one land per turn", () => {
    const t = new Table(board({ hand: ["Divination", "Opt", "Island", "Swamp"], battlefield: ["Island", "Island", "Island", "Island"] }));
    t.do({ type: "playLand", id: t.find("Island", "hand") });
    expect(() => t.do({ type: "playLand", id: t.find("Swamp") })).toThrow(/already played a land/i);
    t.cast("Opt");
    expect(() => t.cast("Divination")).toThrow(/stack is empty/i);
  });

  it("Azusa allows more lands", () => {
    const t = new Table(board({ hand: ["Island", "Swamp", "Forest", "Mountain"], battlefield: ["Azusa, Lost but Seeking"] }));
    for (const l of ["Island", "Swamp", "Forest"]) t.do({ type: "playLand", id: t.find(l) });
    expect(() => t.do({ type: "playLand", id: t.find("Mountain") })).toThrow();
  });

  it("offers a shock land tapped or for 2 life", () => {
    const t = new Table(board({ hand: ["Watery Grave"] }));
    const o = playOptions(t.s, t.find("Watery Grave"));
    expect(o.map((x) => x.payLife ?? 0)).toEqual([2, 0]);
    const paid = new Table(t.s).do({ type: "playLand", id: t.find("Watery Grave"), payLife: true });
    expect(paid.me.life).toBe(18);
    expect(paid.s.cards[paid.find("Watery Grave")]!.tapped).toBe(false);
    t.do({ type: "playLand", id: t.find("Watery Grave") });
    expect(t.s.cards[t.find("Watery Grave")]!.tapped).toBe(true);
  });

  it("summoning-sick mana creatures can't be tapped", () => {
    const t = new Table(board({ hand: ["Llanowar Elves", "Elvish Mystic"], battlefield: ["Forest"] }));
    t.cast("Llanowar Elves").resolve();
    expect(() => t.cast("Elvish Mystic")).toThrow(/mana/i);
  });

  it("a Signet turns one mana into two, and mana empties between steps", () => {
    const t = new Table(board({ battlefield: ["Dimir Signet", "Island"] }));
    const o = playOptions(t.s, t.find("Dimir Signet")).find((x) => x.kind === "activate")!;
    t.do({ type: "activate", id: o.id, ability: o.ability! });
    expect(t.s.pool).toMatchObject({ U: 1, B: 1 });
    t.resolve();
    expect(poolTotal(t.s.pool)).toBe(0);
  });

  it("Basalt Monolith untaps only by paying", () => {
    const t = new Table(board({ battlefield: ["Basalt Monolith"] }));
    const id = t.find("Basalt Monolith");
    t.do({ type: "tapForMana", id, ability: 0 });
    expect(t.s.pool.C).toBe(3);
    t.do({ type: "activate", id, ability: 1 }).resolve();
    expect(t.s.cards[id]!.tapped).toBe(false);
    t.do({ type: "tapForMana", id, ability: 0 }).do({ type: "nextTurn" });
    expect(t.s.cards[id]!.tapped).toBe(true);
  });

  it("casts X spells for a chosen X", () => {
    const t = new Table(board({ hand: ["Exsanguinate"], opponents: 3, battlefield: Array<string>(7).fill("Swamp") }));
    expect(playOptions(t.s, t.find("Exsanguinate"))[0]!.maxX).toBe(5);
    t.cast("Exsanguinate", { x: 5 }).resolve();
    expect(t.s.players.map((p) => p.life)).toEqual([35, 15, 15, 15]);
  });

  it("additional costs ask for a sacrifice", () => {
    const t = new Table(board({ hand: ["Deadly Dispute"], battlefield: ["Swamp", "Swamp", "Grizzly Bears"] }));
    expect(() => t.cast("Deadly Dispute")).toThrow(/sacrifice/i);
    t.cast("Deadly Dispute", { costIds: [t.find("Grizzly Bears")] }).resolve();
    expect(t.me.zones.hand).toHaveLength(2);
    expect(t.count("Treasure", "battlefield")).toBe(1);
  });
});

describe("the stack and targets", () => {
  it("resolves last in, first out, and countered spells go to the graveyard", () => {
    const t = new Table(board({ hand: ["Grizzly Bears", "Counterspell"], battlefield: ["Forest", "Forest", "Island", "Island"] }));
    t.cast("Grizzly Bears");
    const bears = t.s.stack[0]!.id;
    t.cast("Counterspell").targets(bears).resolve();
    expect(t.count("Grizzly Bears", "graveyard")).toBe(1);
    expect(t.s.stack).toHaveLength(0);
  });

  it("rejects illegal targets and fizzles when the target is gone", () => {
    const t = new Table(board({ hand: ["Murder", "Lightning Bolt"], battlefield: ["Swamp", "Swamp", "Swamp", "Mountain"] }));
    const foe = t.enemy("Grizzly Bears");
    t.cast("Murder");
    expect(() => t.targets("p1")).toThrow(/not a legal/i);
    t.targets(foe);
    t.cast("Lightning Bolt").targets(foe).resolve();
    expect(t.s.cards[foe]!.zone).toBe("graveyard");
    t.resolve();
    expect(t.s.log.some((l) => /no legal targets left/.test(l.text))).toBe(true);
  });

  it("can't target shroud, and respects indestructible", () => {
    const t = new Table(board({ hand: ["Wrath of God"], battlefield: ["Plains", "Plains", "Plains", "Plains", "Darksteel Myr", "Grizzly Bears"] }));
    t.cast("Wrath of God").resolve();
    expect(t.count("Darksteel Myr", "battlefield")).toBe(1);
    expect(t.count("Grizzly Bears", "graveyard")).toBe(1);
  });

  it("modal spells choose modes first and keep targets straight", () => {
    const t = new Table(board({ hand: ["Boros Charm"], battlefield: ["Plains", "Mountain"] }));
    t.cast("Boros Charm").do({ type: "answer", answer: { options: [0] } }).targets("p1").resolve();
    expect(t.opp.life).toBe(16);
  });

  it("returns a spell from the stack to hand", () => {
    const t = new Table(board({ hand: ["Grizzly Bears", "Reprieve"], battlefield: ["Forest", "Forest", "Plains", "Plains"] }));
    t.cast("Grizzly Bears");
    t.cast("Reprieve").targets(t.s.stack[0]!.id).resolve();
    expect(t.count("Grizzly Bears", "hand")).toBe(1);
    expect(t.s.stack).toHaveLength(0);
  });

  it("storm copies for each earlier spell", () => {
    const t = new Table(board({ hand: ["Sol Ring", "Arcane Signet", "Grapeshot"], battlefield: ["Mountain", "Mountain", "Mountain", "Mountain", "Mountain"] }));
    t.cast("Sol Ring").resolve();
    t.cast("Arcane Signet").resolve();
    t.cast("Grapeshot").targets("p1"); // the storm trigger resolves by itself
    expect(t.s.stack).toHaveLength(3);
    t.resolve().resolve().resolve();
    expect(t.opp.life).toBe(17);
  });

  it("flashback exiles the card afterwards", () => {
    const t = new Table(board({ graveyard: ["Faithless Looting"], hand: ["Island", "Swamp"], battlefield: ["Mountain", "Mountain", "Mountain"] }));
    t.do({ type: "cast", id: t.find("Faithless Looting") }).resolve();
    t.pick(t.find("Island", "hand"), t.find("Swamp", "hand"));
    expect(t.count("Faithless Looting", "exile")).toBe(1);
  });

  it("an Adventure goes to exile and can then be cast as a creature", () => {
    const t = new Table(board({ hand: ["Bonecrusher Giant // Stomp"], battlefield: Array<string>(5).fill("Mountain") }));
    const id = t.find("Bonecrusher Giant");
    const stomp = playOptions(t.s, id).find((o) => o.face === 1)!;
    expect(stomp.reason).toBeNull();
    t.do({ type: "cast", id, face: 1 });
    if (t.s.pending?.kind === "targets") t.targets("p1");
    t.resolve();
    if (t.s.pending?.kind === "manual") t.do({ type: "answer", answer: {} });
    expect(t.s.cards[id]!.zone).toBe("exile");
    expect(playOptions(t.s, id)[0]!.reason).toBeNull();
  });
});

describe("state-based actions", () => {
  it("legend rule asks which to keep", () => {
    const t = new Table(board({ hand: ["Isamaru, Hound of Konda"], battlefield: ["Plains", "Isamaru, Hound of Konda"] }));
    t.cast("Isamaru, Hound of Konda").resolve();
    expect(t.s.pending?.kind).toBe("legend");
    t.pick(t.find("Isamaru, Hound of Konda", "battlefield"));
    expect(t.count("Isamaru, Hound of Konda", "battlefield")).toBe(1);
  });

  it("+1/+1 and -1/-1 counters cancel and 0 toughness dies", () => {
    const t = new Table(board({ battlefield: ["Grizzly Bears"] }));
    const id = t.find("Grizzly Bears");
    t.do({ type: "counter", id, kind: "+1/+1", delta: 1 }).do({ type: "counter", id, kind: "-1/-1", delta: 2 });
    expect(chars(t.s, t.s.cards[id]!).power).toBe(1);
    t.do({ type: "counter", id, kind: "-1/-1", delta: 1 });
    expect(t.s.cards[id]!.zone).toBe("graveyard");
  });

  it("a creature with * toughness is left for you to size", () => {
    const t = new Table(board({ battlefield: ["Tarmogoyf"] }));
    t.do({ type: "life", player: "p0", delta: -1 });
    expect(t.count("Tarmogoyf", "battlefield")).toBe(1);
  });

  it("an Aura falls off when its creature dies", () => {
    const t = new Table(board({ hand: ["Rancor", "Lightning Bolt"], battlefield: ["Forest", "Mountain", "Grizzly Bears"] }));
    const bears = t.find("Grizzly Bears");
    t.cast("Rancor").targets(bears).resolve();
    expect(chars(t.s, t.s.cards[bears]!)).toMatchObject({ power: 4, toughness: 2 });
    t.cast("Lightning Bolt").targets(bears).resolve();
    // Rancor's own trigger has already resolved.
    expect(t.count("Rancor", "hand")).toBe(1);
  });

  it("drawing from an empty library loses", () => {
    const t = new Table(board({ hand: ["Divination"], battlefield: ["Island", "Island", "Island"], filler: 1 }));
    t.cast("Divination").resolve();
    expect(t.s.phase).toBe("over");
    expect(t.s.result).toMatch(/empty library/);
  });
});

describe("triggers and abilities", () => {
  it("death triggers see creatures dying together", () => {
    const t = new Table(board({ hand: ["Wrath of God"], battlefield: ["Plains", "Plains", "Plains", "Plains", "Blood Artist", "Grizzly Bears", "Serra Angel"] }));
    t.cast("Wrath of God").resolve();
    for (let i = 0; i < 3; i++) t.targets("p1");
    while (t.s.stack.length) t.resolve();
    expect(t.opp.life).toBe(17);
    expect(t.me.life).toBe(23);
  });

  it("a fetch land finds a dual by its basic type", () => {
    const t = new Table(board({ battlefield: ["Polluted Delta"], top: ["Watery Grave"] }));
    t.do({ type: "activate", id: t.find("Polluted Delta"), ability: 0 }).resolve();
    expect(t.me.life).toBe(19);
    t.pick(t.find("Watery Grave"));
    expect(t.count("Watery Grave", "battlefield")).toBe(1);
  });

  it("Fabled Passage untaps the land it found, not itself", () => {
    const t = new Table(board({ battlefield: ["Fabled Passage", "Island", "Island", "Island"] }));
    t.do({ type: "activate", id: t.find("Fabled Passage"), ability: 0 }).resolve();
    const plains = t.find("Plains", "library");
    t.pick(plains);
    expect(t.s.cards[plains]).toMatchObject({ zone: "battlefield", tapped: false });
  });

  it("tribal boosts, haste and token makers", () => {
    const t = new Table(board({ battlefield: ["Krenko, Mob Boss", "Goblin Chieftain"] }));
    const krenko = t.find("Krenko, Mob Boss");
    expect(chars(t.s, t.s.cards[krenko]!)).toMatchObject({ power: 4, toughness: 4 });
    t.do({ type: "activate", id: krenko, ability: 0 }).resolve();
    expect(t.count("Goblin", "battlefield")).toBe(2);
    expect(chars(t.s, t.s.cards[t.find("Goblin")]!).keywords).toContain("haste");
  });

  it("Anointed Procession doubles tokens", () => {
    const t = new Table(board({ hand: ["Raise the Alarm"], battlefield: ["Plains", "Plains", "Anointed Procession"] }));
    t.cast("Raise the Alarm").resolve();
    expect(t.count("Soldier", "battlefield")).toBe(4);
  });

  it("planeswalkers: one ability per turn at sorcery speed", () => {
    const t = new Table(board({ battlefield: ["Liliana of the Veil"], hand: ["Island"] }));
    const lili = t.find("Liliana of the Veil");
    expect(t.s.cards[lili]!.counters["loyalty"]).toBe(3);
    const plus = playOptions(t.s, lili)[0]!;
    t.do({ type: "activate", id: lili, ability: plus.ability! });
    expect(t.s.cards[lili]!.counters["loyalty"]).toBe(4);
    expect(playOptions(t.s, lili).every((o) => o.reason)).toBe(true);
  });

  it("a chosen creature type applies to the boost", () => {
    const t = new Table(board({ hand: ["Vanquisher's Banner"], battlefield: ["Llanowar Elves", "Grizzly Bears", ...Array<string>(5).fill("Forest")] }));
    t.cast("Vanquisher's Banner").resolve();
    expect(t.s.pending?.kind).toBe("creatureType");
    t.do({ type: "answer", answer: { name: "Elf" } });
    expect(chars(t.s, t.s.cards[t.find("Llanowar Elves")]!).power).toBe(2);
    expect(chars(t.s, t.s.cards[t.find("Grizzly Bears")]!).power).toBe(2);
  });

  it("equipment attaches and Greaves give shroud", () => {
    const t = new Table(board({ battlefield: ["Lightning Greaves", "Grizzly Bears"] }));
    const bears = t.find("Grizzly Bears");
    const equip = playOptions(t.s, t.find("Lightning Greaves")).find((o) => o.kind === "activate")!;
    t.do({ type: "activate", id: equip.id, ability: equip.ability! }).targets(bears).resolve();
    expect(chars(t.s, t.s.cards[bears]!).keywords).toEqual(expect.arrayContaining(["haste", "shroud"]));
  });

  it("Gray Merchant drains for devotion", () => {
    const t = new Table(board({ hand: ["Gray Merchant of Asphodel"], opponents: 2, battlefield: Array<string>(5).fill("Swamp") }));
    t.cast("Gray Merchant of Asphodel").resolve().resolve();
    expect(t.s.players.map((p) => p.life)).toEqual([24, 18, 18]);
  });
});

describe("tokens", () => {
  const goblins = (t: Table) => t.s.battlefield.map((id) => t.s.cards[id]!).filter((c) => c.isToken);

  it("Ovika makes hasty Goblins equal to the spell's mana value", () => {
    const t = new Table(board({ hand: ["Divination", "Grizzly Bears"], battlefield: ["Ovika, Enigma Goliath", "Island", "Island", "Island", "Forest", "Forest"] }));
    t.cast("Divination");
    expect(t.s.pending).toBeNull();
    expect(t.s.stack.map((i) => i.name)).toEqual(["Divination"]);
    expect(goblins(t)).toHaveLength(3);
    expect(goblins(t).every((c) => chars(t.s, c).keywords.includes("haste") && chars(t.s, c).power === 1)).toBe(true);
    expect(t.s.cards[t.find("Ovika, Enigma Goliath")]!.mods).toHaveLength(0);
    t.resolve().cast("Grizzly Bears").resolve();
    expect(goblins(t)).toHaveLength(3);
  });

  it("with auto-resolve off, Ovika's trigger waits on the stack", () => {
    const t = new Table(board({ hand: ["Divination"], battlefield: ["Ovika, Enigma Goliath", "Island", "Island", "Island"] }));
    t.do({ type: "autoResolve", on: false }).cast("Divination");
    expect(t.s.stack.map((i) => i.kind)).toEqual(["spell", "triggered"]);
    expect(goblins(t)).toHaveLength(0);
    t.resolve();
    expect(goblins(t)).toHaveLength(3);
  });

  it("X counts towards the mana value while the spell is on the stack", () => {
    const t = new Table(board({ hand: ["Blaze"], battlefield: ["Ovika, Enigma Goliath", "Mountain", "Mountain", "Mountain", "Mountain"] }));
    t.cast("Blaze", { x: 3 }).targets("p1").resolve();
    expect(goblins(t)).toHaveLength(4);
  });

  it("makes X/X tokens the right size", () => {
    const t = new Table(board({ hand: ["Divination"], battlefield: ["Shark Typhoon", "Island", "Island", "Island"] }));
    t.cast("Divination").resolve();
    expect(goblins(t)).toHaveLength(1);
    expect(chars(t.s, goblins(t)[0]!)).toMatchObject({ power: 3, toughness: 3, name: "Shark" });
  });

  it("'it' after making a token is the token", () => {
    const t = new Table(board({ hand: ["Divination"], battlefield: ["Deekah, Fractal Theorist", "Island", "Island", "Island"] }));
    t.cast("Divination").resolve();
    expect(goblins(t)[0]!.counters["+1/+1"]).toBe(3);
  });

  it("enters triggers know the X that was paid", () => {
    const t = new Table(board({ hand: ["The Meathook Massacre"], battlefield: ["Swamp", "Swamp", "Swamp", "Swamp"] }));
    const bears = t.enemy("Grizzly Bears");
    t.cast("The Meathook Massacre", { x: 2 }).resolve().resolve();
    expect(t.s.cards[bears]?.zone).not.toBe("battlefield");
  });

  it("looks back at counters on something that died", () => {
    const t = new Table(board({ battlefield: ["Grakmaw, Skyclave Ravager"] }));
    const id = t.find("Grakmaw, Skyclave Ravager");
    t.do({ type: "counter", id, kind: "+1/+1", delta: 2 });
    const n = t.s.cards[id]!.counters["+1/+1"]!;
    t.do({ type: "move", ids: [id], to: "graveyard" }, true);
    if (t.s.pending?.kind === "commander") t.yes(false);
    t.resolve();
    expect(chars(t.s, goblins(t)[0]!).power).toBe(n);
  });
});

describe("enter and counter triggers", () => {
  const counters = (t: Table, id: string) => t.s.cards[id]!.counters["+1/+1"] ?? 0;

  it("Giada gives each other Angel a counter for each Angel already there", () => {
    const t = new Table(board({ hand: ["Serra Angel", "Grizzly Bears"], battlefield: ["Giada, Font of Hope", "Serra Angel", ...Array<string>(7).fill("Plains")] }));
    const before = new Set(t.s.battlefield);
    t.cast("Serra Angel").resolve();
    const angel = t.s.battlefield.find((id) => !before.has(id))!;
    expect(counters(t, angel)).toBe(2);
    expect(counters(t, t.find("Giada, Font of Hope"))).toBe(0);
    t.do({ type: "move", ids: [t.find("Grizzly Bears")], to: "battlefield" }, true);
    expect(counters(t, t.find("Grizzly Bears"))).toBe(0);
  });

  it("Lyra puts counters on Angels when you gain life, and Exemplar draws once a turn", () => {
    const t = new Table(board({ battlefield: ["Lyra, Archangel of Dawn", "Exemplar of Light"] }));
    const hand = t.me.zones.hand.length;
    t.do({ type: "life", player: "p0", delta: 2 });
    expect(counters(t, t.find("Lyra, Archangel of Dawn"))).toBe(1);
    expect(counters(t, t.find("Exemplar of Light"))).toBe(2);
    expect(t.me.zones.hand).toHaveLength(hand + 1);
    t.do({ type: "life", player: "p0", delta: 2 });
    expect(t.me.zones.hand).toHaveLength(hand + 1);
  });

  it("Angelic Sleuth investigates only for permanents that had counters", () => {
    const t = new Table(board({ battlefield: ["Angelic Sleuth", "Grizzly Bears", "Serra Angel"] }));
    t.do({ type: "move", ids: [t.find("Grizzly Bears")], to: "graveyard" }, true);
    expect(t.count("Clue", "battlefield")).toBe(0);
    t.do({ type: "counter", id: t.find("Serra Angel"), kind: "+1/+1", delta: 1 });
    t.do({ type: "move", ids: [t.find("Serra Angel")], to: "graveyard" }, true);
    expect(t.count("Clue", "battlefield")).toBe(1);
  });

  it("Felidar Sovereign wins at 40 life", () => {
    const t = new Table(board({ battlefield: ["Felidar Sovereign"] }));
    t.do({ type: "life", player: "p0", delta: 20 }).do({ type: "nextTurn" });
    expect(t.s.result).toMatch(/win/i);
  });
});

describe("turns and combat", () => {
  it("walks through a turn, draws, and untaps", () => {
    const t = new Table(board({ battlefield: ["Forest"] }));
    t.do({ type: "tapForMana", id: t.find("Forest"), ability: 0 });
    t.do({ type: "nextTurn" });
    expect(t.s).toMatchObject({ turn: 4, step: "main1" });
    expect(t.me.zones.hand).toHaveLength(1);
    expect(t.s.cards[t.find("Forest")]!.tapped).toBe(false);
  });

  it("discards down to seven", () => {
    const t = new Table(board({ hand: Array<string>(9).fill("Island") }));
    t.to("end").resolve();
    expect(t.s.pending).toMatchObject({ kind: "handSize", min: 2 });
    t.pick(...t.me.zones.hand.slice(0, 2));
    t.do({ type: "nextTurn" });
    expect(t.s.turn).toBe(4);
  });

  it("new creatures can't attack, vigilance stays untapped", () => {
    const t = new Table(board({ hand: ["Grizzly Bears"], battlefield: ["Forest", "Forest", "Serra Angel"] }));
    t.cast("Grizzly Bears").resolve().to("attackers");
    expect(() => t.do({ type: "declareAttackers", attacks: { [t.find("Grizzly Bears")]: "p1" } })).toThrow(/summoning sickness/i);
    t.do({ type: "declareAttackers", attacks: { [t.find("Serra Angel")]: "p1" } });
    expect(t.s.cards[t.find("Serra Angel")]!.tapped).toBe(false);
    t.to("main2");
    expect(t.opp.life).toBe(16);
  });

  it("first strike kills before damage is dealt back", () => {
    const t = new Table(board({ battlefield: ["White Knight"] }));
    const foe = t.enemy("Grizzly Bears");
    t.to("attackers").do({ type: "declareAttackers", attacks: { [t.find("White Knight")]: "p1" } }).to("blockers");
    t.do({ type: "declareBlockers", blocks: { [foe]: t.find("White Knight") } }).to("main2");
    expect(t.s.cards[foe]!.zone).toBe("graveyard");
    expect(t.count("White Knight", "battlefield")).toBe(1);
    expect(t.opp.life).toBe(20);
  });

  it("trample with deathtouch needs only one damage per blocker", () => {
    const t = new Table(board({ battlefield: ["Colossal Dreadmaw"] }));
    const maw = t.find("Colossal Dreadmaw");
    const a = t.enemy("Giant Spider");
    const b = t.enemy("Giant Spider");
    t.do({ type: "modify", id: maw, power: 0, toughness: 0, keywords: ["deathtouch"], untilEndOfTurn: true }, true);
    t.to("attackers").do({ type: "declareAttackers", attacks: { [maw]: "p1" } }).to("blockers");
    t.do({ type: "declareBlockers", blocks: { [a]: maw, [b]: maw } }).to("main2");
    expect(t.opp.life).toBe(16);
    expect([a, b].map((x) => t.s.cards[x]!.zone)).toEqual(["graveyard", "graveyard"]);
  });

  it("flyers can't be blocked by ground creatures, and lifelink gains", () => {
    const t = new Table(board({ battlefield: ["Vampire Nighthawk"] }));
    const foe = t.enemy("Grizzly Bears");
    const bat = t.find("Vampire Nighthawk");
    t.to("attackers").do({ type: "declareAttackers", attacks: { [bat]: "p1" } }).to("blockers");
    expect(() => t.do({ type: "declareBlockers", blocks: { [foe]: bat } })).toThrow(/flying/i);
    t.to("main2");
    expect([t.me.life, t.opp.life]).toEqual([22, 18]);
  });
});

describe("commander", () => {
  it("taxes each cast and offers the command zone", () => {
    const t = new Table(board({ commander: "Isamaru, Hound of Konda", hand: ["Swords to Plowshares"], battlefield: Array<string>(6).fill("Plains") }));
    const dog = t.find("Isamaru, Hound of Konda");
    t.do({ type: "cast", id: dog }).resolve();
    t.cast("Swords to Plowshares").targets(dog).resolve();
    expect(t.me.life).toBe(42);
    expect(t.s.pending?.kind).toBe("commander");
    t.yes();
    expect(t.s.cards[dog]!.zone).toBe("command");
    expect(playOptions(t.s, dog)[0]!.cost).toBe("{2}{W}");
    t.do({ type: "cast", id: dog }).resolve();
    expect(playOptions(t.s, dog).filter((o) => o.kind === "cast")).toHaveLength(0);
  });

  it("21 commander damage removes a player", () => {
    const t = new Table(board({ commander: "Isamaru, Hound of Konda", opponents: 2, battlefield: ["Isamaru, Hound of Konda"] }));
    const dog = t.find("Isamaru, Hound of Konda");
    t.do({ type: "modify", id: dog, power: 19, toughness: 0, untilEndOfTurn: true }, true);
    t.to("attackers").do({ type: "declareAttackers", attacks: { [dog]: "p1" } }).to("main2");
    expect(t.opp).toMatchObject({ lost: true, life: 19 });
    expect(t.s.phase).toBe("playing");
  });

  it("Fierce Guardianship is free only with a commander out", () => {
    const t = new Table(board({ commander: "Isamaru, Hound of Konda", hand: ["Fierce Guardianship", "Sol Ring"], battlefield: ["Plains", "Plains"] }));
    expect(playOptions(t.s, t.find("Fierce Guardianship")).some((o) => o.free)).toBe(false);
    t.do({ type: "cast", id: t.find("Isamaru, Hound of Konda") }).resolve();
    t.cast("Sol Ring");
    const free = playOptions(t.s, t.find("Fierce Guardianship")).find((o) => o.free)!;
    expect(free.reason).toBeNull();
    t.cast("Fierce Guardianship", { free: true }).targets(t.s.stack[0]!.id).resolve();
    expect(t.count("Sol Ring", "graveyard")).toBe(1);
  });
});

describe("experience counters", () => {
  const xp = (t: Table) => t.me.counters["experience"] ?? 0;

  it("Meren counts your other creatures dying, however they die", () => {
    const t = new Table(board({ battlefield: ["Meren of Clan Nel Toth", "Sakura-Tribe Elder", "Grizzly Bears", "Swamp", "Swamp", "Swamp"], hand: ["Murder"] }));
    t.do({ type: "activate", id: t.find("Sakura-Tribe Elder"), ability: 0 });
    expect(xp(t)).toBe(1);
    expect(t.s.pending).toBeNull(); // nothing to do by hand
    t.resolve().pick(t.find("Plains", "library"));
    t.cast("Murder").targets(t.find("Grizzly Bears")).resolve();
    expect(xp(t)).toBe(2);
    const enemy = t.enemy("Grizzly Bears");
    t.do({ type: "counter", id: enemy, kind: "-1/-1", delta: 2 });
    expect(t.s.cards[enemy]!.zone).toBe("graveyard");
    expect(xp(t)).toBe(2);
  });

  it("Meren's end step compares mana value with experience", () => {
    const at = (n: number) => {
      const t = new Table(board({ battlefield: ["Meren of Clan Nel Toth"], graveyard: ["Grizzly Bears"] }));
      if (n) t.do({ type: "playerCounter", player: "p0", kind: "experience", delta: n });
      for (let i = 0; i < 12 && !t.s.pending; i++) t.resolve();
      expect(t.s.step).toBe("end");
      return t.targets(t.find("Grizzly Bears")).s.cards[t.find("Grizzly Bears")]!.zone;
    };
    expect([at(0), at(1), at(2), at(3)]).toEqual(["hand", "hand", "battlefield", "battlefield"]);
  });
});

describe("Auras and cards that remember other cards", () => {
  const swamps = ["Swamp", "Swamp", "Swamp", "Swamp"];

  it("Animate Dead brings back Sakura-Tribe Elder, stays on it, and goes when it is sacrificed", () => {
    const t = new Table(board({ hand: ["Animate Dead"], battlefield: swamps, graveyard: ["Sakura-Tribe Elder"] }));
    const elder = t.find("Sakura-Tribe Elder");
    const aura = t.find("Animate Dead");
    t.cast("Animate Dead").targets(elder).resolve();
    expect(t.s.pending).toBeNull();
    expect(t.s.cards[elder]).toMatchObject({ zone: "battlefield", controller: "p0" });
    expect(t.s.cards[aura]).toMatchObject({ zone: "battlefield", attachedTo: elder });
    expect(chars(t.s, t.s.cards[elder]!).power).toBe(0);
    t.do({ type: "activate", id: elder, ability: 0 });
    expect(t.s.cards[elder]!.zone).toBe("graveyard");
    expect(t.s.cards[aura]!.zone).toBe("graveyard");
    checkConsistent(t.s);
  });

  it("the creature is sacrificed when the Aura leaves, also one taken from an opponent", () => {
    for (const name of ["Animate Dead", "Dance of the Dead", "Necromancy"]) {
      const t = new Table(board({ hand: [name], battlefield: swamps }));
      t.do({ type: "addCard", def: def("Serra Angel"), zone: "graveyard", player: "p1" });
      const angel = t.find("Serra Angel");
      const aura = t.find(name);
      t.cast(name);
      // Necromancy targets when it enters, the Auras when they are cast.
      if (name === "Necromancy") t.resolve().targets(angel);
      else t.targets(angel).resolve();
      expect([name, t.s.cards[angel]!.controller, t.s.cards[angel]!.tapped, t.s.cards[aura]!.attachedTo]).toEqual([name, "p0", name === "Dance of the Dead", angel]);
      t.do({ type: "move", ids: [aura], to: "graveyard" }, true);
      expect([name, t.s.cards[angel]!.zone]).toEqual([name, "graveyard"]);
      expect(t.opp.zones.graveyard).toContain(angel);
    }
  });

  it("Necromancy goes to the graveyard when its creature does", () => {
    const t = new Table(board({ hand: ["Necromancy"], battlefield: swamps, graveyard: ["Grizzly Bears"] }));
    t.cast("Necromancy").resolve().targets(t.find("Grizzly Bears"));
    t.do({ type: "move", ids: [t.find("Grizzly Bears")], to: "exile" }, true);
    expect(t.count("Necromancy", "graveyard")).toBe(1);
  });

  it("Dance of the Dead keeps the creature tapped", () => {
    const t = new Table(board({ hand: ["Dance of the Dead"], battlefield: swamps, graveyard: ["Grizzly Bears"] }));
    t.cast("Dance of the Dead").targets(t.find("Grizzly Bears")).resolve().do({ type: "nextTurn" });
    expect(t.s.cards[t.find("Grizzly Bears")]!.tapped).toBe(true);
    expect(t.s.cards[t.find("Swamp")]!.tapped).toBe(false);
  });

  it("Curses attach to a player and stay", () => {
    const t = new Table(board({ hand: ["Curse of Verbosity"], battlefield: ["Island", "Island", "Island"] }));
    t.cast("Curse of Verbosity").targets("p1").resolve();
    expect(t.s.cards[t.find("Curse of Verbosity")]).toMatchObject({ zone: "battlefield", attachedTo: "p1" });
  });

  it("an Aura that enters without being cast asks what it enchants", () => {
    const t = new Table(board({ battlefield: ["Grizzly Bears"], graveyard: ["Rancor", "Animate Dead", "Serra Angel"] }));
    t.do({ type: "move", ids: [t.find("Rancor")], to: "battlefield" }, true);
    expect(t.s.pending).toMatchObject({ kind: "host", from: [t.find("Grizzly Bears")] });
    t.pick(t.find("Grizzly Bears"));
    expect(chars(t.s, t.s.cards[t.find("Grizzly Bears")]!).power).toBe(4);
    t.do({ type: "move", ids: [t.find("Animate Dead")], to: "battlefield" }, true).pick(t.find("Serra Angel"));
    expect(t.s.cards[t.find("Serra Angel")]!.zone).toBe("battlefield");
  });

  it("an Aura with nothing to enchant goes to the graveyard, one the app can't read stays", () => {
    const t = new Table(board({ hand: ["Rancor", "Animate Library"] }));
    t.do({ type: "move", ids: [t.find("Rancor")], to: "battlefield" }, true);
    expect(t.count("Rancor", "hand")).toBe(1); // its own trigger returns it from the graveyard
    t.do({ type: "move", ids: [t.find("Animate Library")], to: "battlefield" }, true);
    expect(t.count("Animate Library", "battlefield")).toBe(1);
  });

  it("Auras placed in Tabletop mode survive the switch to Rules", () => {
    const t = new Table(board({ mode: "tabletop", hand: ["Animate Dead", "Grizzly Bears"] }));
    const [aura, bears] = [t.find("Animate Dead"), t.find("Grizzly Bears")];
    t.do({ type: "move", ids: [aura, bears], to: "battlefield" }).do({ type: "setMode", mode: "rules" });
    expect(t.s.cards[aura]!.zone).toBe("battlefield");
    t.do({ type: "attach", id: aura, to: bears }, true).do({ type: "move", ids: [aura], to: "graveyard" }, true);
    expect(t.s.cards[bears]!.zone).toBe("graveyard");
  });

  it("exile until it leaves, in both wordings", () => {
    for (const name of ["Banishing Light", "Oblivion Ring"]) {
      const t = new Table(board({ hand: [name], battlefield: ["Plains", "Plains", "Plains"] }));
      const bears = t.enemy("Grizzly Bears");
      t.cast(name).resolve().targets(bears);
      expect([name, t.s.cards[bears]!.zone]).toEqual([name, "exile"]);
      t.do({ type: "move", ids: [t.find(name)], to: "graveyard" }, true);
      expect([name, t.s.cards[bears]!.zone, t.s.cards[bears]!.controller]).toEqual([name, "battlefield", "p1"]);
      checkConsistent(t.s);
    }
  });

  it("a card that moved on in the meantime is not brought back", () => {
    const t = new Table(board({ hand: ["Banishing Light"], battlefield: ["Plains", "Plains", "Plains"] }));
    const bears = t.enemy("Grizzly Bears");
    t.cast("Banishing Light").resolve().targets(bears);
    t.do({ type: "move", ids: [bears], to: "graveyard" }, true).do({ type: "move", ids: [bears], to: "exile" }, true);
    t.do({ type: "move", ids: [t.find("Banishing Light")], to: "graveyard" }, true);
    expect(t.s.cards[bears]!.zone).toBe("exile");
  });

  it("Diabolic Servitude returns to hand when its creature dies", () => {
    const t = new Table(board({ hand: ["Diabolic Servitude"], battlefield: swamps, graveyard: ["Grizzly Bears"] }));
    const bears = t.find("Grizzly Bears");
    t.cast("Diabolic Servitude").resolve().targets(bears);
    t.do({ type: "counter", id: bears, kind: "-1/-1", delta: 2 });
    expect(t.s.cards[bears]!.zone).toBe("exile");
    expect(t.count("Diabolic Servitude", "hand")).toBe(1);
  });

  it("Animate Dead and Worldgorger Dragon loop", () => {
    const t = new Table(board({ hand: ["Animate Dead"], battlefield: ["Swamp", "Swamp"], graveyard: ["Worldgorger Dragon"] }));
    const dragon = t.find("Worldgorger Dragon");
    t.cast("Animate Dead").targets(dragon).resolve();
    for (let i = 0; i < 3; i++) {
      expect(t.s.pending).toMatchObject({ kind: "host", from: [dragon] });
      expect(t.s.cards[t.find("Swamp")]!.zone).toBe("battlefield");
      checkConsistent(t.s);
      t.pick(dragon);
    }
  });
});

describe("triggers with several conditions, and graveyards", () => {
  it("Syr Konrad sees deaths, mill, discard and cards leaving your graveyard, once each", () => {
    const t = new Table(board({ battlefield: ["Syr Konrad, the Grim", "Grizzly Bears", "Swamp", "Swamp"], hand: ["Serra Angel"], top: ["Llanowar Elves", "Murder"] }));
    const hits = () => t.opp.life;
    let life = hits();
    const lost = () => { const n = life - hits(); life = hits(); return n; };
    t.do({ type: "move", ids: [t.find("Grizzly Bears")], to: "graveyard" }, true);
    expect(lost()).toBe(1); // dying is not also "from anywhere other than the battlefield"
    t.do({ type: "move", ids: [t.find("Serra Angel")], to: "graveyard" }, true);
    expect(lost()).toBe(1);
    t.do({ type: "move", ids: [t.find("Grizzly Bears")], to: "hand" }, true);
    expect(lost()).toBe(1);
    t.do({ type: "activate", id: t.find("Syr Konrad, the Grim"), ability: 0 }).resolve();
    expect(t.s.cards[t.find("Llanowar Elves")]!.zone).toBe("graveyard");
    expect(lost()).toBe(1);
    t.do({ type: "move", ids: [t.find("Murder")], to: "graveyard" }, true);
    expect(lost()).toBe(0); // not a creature card
    t.do({ type: "createToken", def: { ...def("Grizzly Bears"), id: "custom:bear" } });
    t.do({ type: "move", ids: [t.s.battlefield.at(-1)!], to: "graveyard" }, true);
    expect(lost()).toBe(1); // a token dies, but is not a card
    t.do({ type: "move", ids: [t.find("Syr Konrad, the Grim")], to: "graveyard" }, true);
    expect(lost()).toBe(0); // "another creature"
  });

  it("enters or is put into a graveyard", () => {
    const t = new Table(board({ hand: ["Ichor Wellspring"], battlefield: ["Swamp", "Swamp"] }));
    t.cast("Ichor Wellspring").resolve();
    expect(t.me.zones.hand).toHaveLength(1);
    t.do({ type: "move", ids: [t.find("Ichor Wellspring")], to: "graveyard" }, true);
    expect(t.me.zones.hand).toHaveLength(2);
  });

  it("'one or more' cards leaving together trigger once", () => {
    const t = new Table(board({ battlefield: ["Tormod, the Desecrator"], graveyard: ["Murder", "Grizzly Bears"] }));
    t.do({ type: "move", ids: [t.find("Murder"), t.find("Grizzly Bears")], to: "exile" }, true);
    expect(t.count("Zombie", "battlefield")).toBe(1);
  });

  it("Narcomoeba comes in when it is milled, not when it is discarded", () => {
    const t = new Table(board({ top: ["Narcomoeba"], hand: ["Narcomoeba"] }));
    t.do({ type: "move", ids: [t.me.zones.hand[0]!], to: "graveyard" }, true);
    expect(t.s.pending).toBeNull();
    t.do({ type: "move", ids: [t.me.zones.library[0]!], to: "graveyard" }, true).yes();
    expect(t.count("Narcomoeba", "battlefield")).toBe(1);
  });

  it("'those cards' after two targets means both", () => {
    const t = new Table(board({ hand: ["Ghostly Flicker"], battlefield: ["Island", "Island", "Island", "Solemn Simulacrum", "Grizzly Bears"] }));
    const [a, b] = [t.find("Solemn Simulacrum"), t.find("Grizzly Bears")];
    t.cast("Ghostly Flicker").targets(a, b).resolve();
    expect([t.s.cards[a]!.zone, t.s.cards[b]!.zone]).toEqual(["battlefield", "battlefield"]);
    checkConsistent(t.s);
  });
});

describe("creatures whose size has to be worked out", () => {
  const size = (t: Table, name: string) => {
    const look = chars(t.s, t.s.cards[t.find(name)]!);
    return [look.power, look.toughness];
  };
  const forests = (n: number) => Array<string>(n).fill("Forest");

  it("Multani counts lands you control and land cards in your graveyard", () => {
    const t = new Table(board({ hand: ["Multani, Yavimaya's Avatar"], battlefield: forests(6), graveyard: ["Island", "Swamp", "Murder"] }));
    t.cast("Multani, Yavimaya's Avatar").resolve();
    expect(t.count("Multani, Yavimaya's Avatar", "battlefield")).toBe(1);
    expect(t.s.pending).toBeNull();
    expect(size(t, "Multani, Yavimaya's Avatar")).toEqual([8, 8]);
    t.do({ type: "move", ids: [t.find("Forest", "battlefield"), t.find("Murder")], to: "exile" }, true);
    expect(size(t, "Multani, Yavimaya's Avatar")).toEqual([7, 7]);
  });

  it("a size it does know can still be 0", () => {
    const t = new Table(board({ hand: ["Multani, Yavimaya's Avatar"] }));
    t.do({ type: "move", ids: [t.find("Multani, Yavimaya's Avatar")], to: "battlefield" }, true);
    expect(t.count("Multani, Yavimaya's Avatar", "graveyard")).toBe(1);
  });

  it("power and toughness equal to something, in every zone", () => {
    const t = new Table(board({ battlefield: ["Tarmogoyf", "Lumra, Bellow of the Woods", ...forests(3)], graveyard: ["Murder", "Grizzly Bears", "Island"] }));
    expect(size(t, "Tarmogoyf")).toEqual([3, 4]);
    expect(size(t, "Lumra, Bellow of the Woods")).toEqual([3, 3]);
    t.do({ type: "counter", id: t.find("Tarmogoyf"), kind: "+1/+1", delta: 1 });
    expect(size(t, "Tarmogoyf")).toEqual([4, 5]);
  });

  it("enters with a worked out number of counters, not counting itself", () => {
    const t = new Table(board({ hand: ["Golgari Raiders", "Arcbound Worker", "Stag Beetle", "Marath, Will of the Wild"], battlefield: ["Grizzly Bears", ...forests(3)], graveyard: ["Serra Angel", "Llanowar Elves"] }));
    const enter = (n: string) => t.do({ type: "move", ids: [t.find(n)], to: "battlefield" }, true);
    enter("Golgari Raiders");
    expect(size(t, "Golgari Raiders")).toEqual([2, 2]);
    enter("Arcbound Worker");
    expect(size(t, "Arcbound Worker")).toEqual([1, 1]);
    enter("Stag Beetle");
    expect(size(t, "Stag Beetle")).toEqual([3, 3]);
  });

  it("counts the mana spent to cast it, and nothing when it wasn't cast", () => {
    const t = new Table(board({ commander: "Marath, Will of the Wild", battlefield: ["Forest", "Mountain", "Plains"] }));
    t.do({ type: "cast", id: t.find("Marath, Will of the Wild") }).resolve();
    expect(size(t, "Marath, Will of the Wild")).toEqual([3, 3]);
  });

  it("kicked or not", () => {
    for (const kicked of [true, false]) {
      const t = new Table(board({ hand: ["Ardent Soldier"], battlefield: Array<string>(4).fill("Plains") }));
      t.cast("Ardent Soldier", { kicked }).resolve();
      expect(size(t, "Ardent Soldier")).toEqual(kicked ? [2, 3] : [1, 2]);
    }
  });

  it("asks instead of killing a creature whose size it can't work out", () => {
    const t = new Table(board({ hand: ["Clone"], battlefield: [...Array<string>(4).fill("Island"), "Grizzly Bears"] }));
    t.cast("Clone").resolve();
    expect(t.s.pending).toMatchObject({ kind: "manual", title: "Clone" });
    t.do({ type: "answer", answer: {} });
    const clone = t.find("Clone");
    expect(t.s.cards[clone]!.zone).toBe("battlefield");
    // Once it has a size, the usual rules apply.
    t.do({ type: "counter", id: clone, kind: "+1/+1", delta: 2 }).do({ type: "counter", id: clone, kind: "-1/-1", delta: 2 });
    expect(t.s.cards[clone]!.zone).toBe("graveyard");
  });

  it("a 0/0 token made by hand waits for its counters", () => {
    const t = new Table(board());
    t.do({ type: "createToken", def: { ...def("Clone"), id: "custom:germ", name: "Germ", faces: [{ ...def("Clone").faces[0]!, name: "Germ", oracleText: "" }] } });
    const germ = t.find("Germ");
    t.do({ type: "counter", id: germ, kind: "+1/+1", delta: 1 }).do({ type: "counter", id: germ, kind: "+1/+1", delta: -1 });
    expect(t.s.cards[germ]?.zone).toBeUndefined();
  });

  it("'each other creature' on an Aura leaves out the enchanted creature", () => {
    const t = new Table(board({ battlefield: ["Grizzly Bears", "Serra Angel"], graveyard: ["Bravado"] }));
    t.do({ type: "move", ids: [t.find("Bravado")], to: "battlefield" }, true).pick(t.find("Grizzly Bears"));
    expect(size(t, "Grizzly Bears")).toEqual([3, 3]);
  });
});

it("a land that gives you poison does so when tapped for mana", () => {
  const t = new Table(board({ battlefield: ["Noxious Bayou"] }));
  t.do({ type: "tapForMana", id: t.find("Noxious Bayou"), ability: 0 });
  expect(t.s.pool.B).toBe(1);
  expect(t.me.counters["poison"]).toBe(1);
});

describe("combos and manual cards", () => {
  it("Demonic Consultation + Thassa's Oracle wins", () => {
    const t = new Table(board({ hand: ["Thassa's Oracle", "Demonic Consultation"], battlefield: ["Island", "Island", "Swamp"], filler: 60 }));
    // The combo answers Oracle's trigger, so it has to wait on the stack.
    t.do({ type: "autoResolve", on: false });
    t.cast("Thassa's Oracle").resolve();
    expect(t.s.stack).toHaveLength(1);
    t.cast("Demonic Consultation").resolve();
    t.do({ type: "answer", answer: { name: "Black Lotus" } });
    expect(t.me.zones.library).toHaveLength(0);
    t.resolve();
    expect(t.s.result).toMatch(/win/i);
  });

  it("a card it can't automate waits for you and unlocks table actions", () => {
    const t = new Table(board({ hand: ["Teferi's Protection", "Island"], battlefield: ["Plains", "Plains", "Plains"] }));
    expect(() => t.do({ type: "draw" })).toThrow(/Rules mode/);
    t.cast("Teferi's Protection").resolve();
    expect(t.s.pending?.kind).toBe("manual");
    t.do({ type: "draw" });
    expect(t.me.zones.hand).toHaveLength(2);
    t.do({ type: "answer", answer: {} });
    expect(t.s.pending).toBeNull();
    expect(t.count("Teferi's Protection", "graveyard")).toBe(1);
    expect(() => t.do({ type: "draw" })).toThrow();
  });

  it("saved scripts override the parser", () => {
    const s = board({ hand: ["Teferi's Protection"], battlefield: ["Plains", "Plains", "Plains"] });
    const t = new Table({
      ...s,
      scripts: { [`${def("Teferi's Protection").id}:0`]: { source: "saved", keywords: [], activated: [], triggered: [], statics: [], noted: [], manual: [], spell: { targets: [], effects: [{ op: "gainLife", who: "you", n: 5 }] } } },
    });
    t.cast("Teferi's Protection").resolve();
    expect(t.me.life).toBe(25);
  });

  it("switching to Tabletop clears half-finished rules work", () => {
    const t = new Table(board({ hand: ["Lightning Bolt"], battlefield: ["Mountain"] }));
    t.cast("Lightning Bolt");
    expect(t.s.pending?.kind).toBe("targets");
    t.do({ type: "setMode", mode: "tabletop" });
    expect(t.s.pending).toBeNull();
    t.do({ type: "resolveCard", id: t.find("Lightning Bolt") });
    expect(t.count("Lightning Bolt", "graveyard")).toBe(1);
  });
});
