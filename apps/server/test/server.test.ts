import { beforeEach, describe, expect, it } from "vitest";
import type { CardDef } from "@mdl/engine";
import fixtures from "../../../packages/engine/test/cards.json" with { type: "json" };
import { buildApp } from "../src/app.ts";
import type { App } from "../src/app.ts";
import type { ScryfallCard } from "../src/cards.ts";
import { ComboFinder } from "../src/combos.ts";
import { makeTools } from "../src/claude/tools.ts";
import type { Proposal } from "../src/claude/proposals.ts";
import { openDb } from "../src/db.ts";
import type { Deck, DeckCard, DeckIssue } from "../src/decks.ts";
import { parseList } from "../src/importer.ts";
import { searchCards } from "../src/search.ts";

const DEFS = fixtures as unknown as Record<string, CardDef>;
const id = (n: string) => DEFS[n]!.id;

const toScryfall = (d: CardDef): ScryfallCard => {
  const faces = d.faces.map((f) => ({
    name: f.name, mana_cost: f.manaCost, type_line: f.typeLine, oracle_text: f.oracleText, colors: f.colors, ...(f.power ? { power: f.power } : {}), ...(f.toughness ? { toughness: f.toughness } : {}), ...(f.loyalty ? { loyalty: f.loyalty } : {}),
  }));
  return {
    ...faces[0]!, id: d.imageId, oracle_id: d.id, name: d.name, layout: d.layout, cmc: d.cmc, colors: d.colors, color_identity: d.colorIdentity, keywords: d.keywords, produced_mana: d.producedMana,
    ...(faces.length > 1 ? { card_faces: faces } : {}), rarity: "rare", set: "tst", set_name: "Test", collector_number: "1", released_at: "2026-01-01", edhrec_rank: 5,
    legalities: { commander: d.name === "Black Lotus" ? "banned" : "legal", modern: "legal", vintage: d.name === "Black Lotus" ? "restricted" : "legal" }, prices: { usd: "1.00", usd_foil: null },
  };
};

let app: App;
let db: ReturnType<typeof openDb>;

beforeEach(async () => {
  db = openDb(":memory:");
  app = await buildApp(db);
  app.cards.insertCards(Object.values(DEFS).map(toScryfall));
});

/** A legal 100-card Meren deck. */
const merenCards = (): DeckCard[] => {
  const picks = Object.values(DEFS).filter((d) => d.name !== "Meren of Clan Nel Toth" && d.name !== "Black Lotus" && d.colorIdentity.every((c) => "BG".includes(c)) && !/Basic/.test(d.faces[0]!.typeLine)).slice(0, 45);
  return [
    { id: id("Meren of Clan Nel Toth"), qty: 1, board: "commander" }, ...picks.map((d) => ({ id: d.id, qty: 1, board: "main" as const })), { id: id("Swamp"), qty: 50, board: "main" },
    { id: id("Forest"), qty: 49 - picks.length, board: "main" },
  ];
};
const meren = (name = "Meren") => app.decks.create({ name, format: "commander", cards: merenCards() });

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.server.inject({ method, url, ...(payload ? { payload } : {}), headers: { host: "127.0.0.1:8100" } });

describe("deck list formats", () => {
  it("reads Moxfield text", () => {
    const r = parseList("1 Meren of Clan Nel Toth (C15) 49 *F*\n\n1 Sol Ring (C15) 268\n10 Swamp (C15) 333\n\nSIDEBOARD:\n1 Opt (DAR) 60");
    expect(r.map((x) => [x.qty, x.name, x.board])).toEqual([[1, "Meren of Clan Nel Toth", "main"], [1, "Sol Ring", "main"], [10, "Swamp", "main"], [1, "Opt", "side"]]);
  });
  it("reads Arena and section headers", () => {
    const r = parseList("About\nName My deck\n\nCommander\n1 Meren of Clan Nel Toth (C15) 49\n\nDeck\n4 Opt (XLN) 65\n\nSideboard\n2 Murder");
    expect(r.map((x) => [x.name, x.board])).toEqual([["Meren of Clan Nel Toth", "commander"], ["Opt", "main"], ["Murder", "side"]]);
  });
  it("reads Archidekt categories", () => {
    const r = parseList("1x Meren of Clan Nel Toth (c15) 49 [Commander{top}]\n1x Sol Ring (c15) 1 [Ramp]\n1x Opt (dar) 60 [Maybeboard{noDeck}{noPrice},Draw]");
    expect(r.map((x) => [x.board, x.category])).toEqual([["commander", undefined], ["main", "Ramp"], ["maybe", undefined]]);
  });
  it("finds a commander that sits alone at either end", () => {
    const boards = (t: string) => parseList(t).map((x) => x.board);
    expect(boards("1 Meren of Clan Nel Toth\n\n1 Sol Ring\n98 Swamp")).toEqual(["commander", "main", "main"]);
    expect(boards("1 Sol Ring\n98 Swamp\n\n1 Meren of Clan Nel Toth")).toEqual(["main", "main", "commander"]);
    expect(boards("1 Opt\n\n1 Ponder\n\n50 Island")).toEqual(["main", "main", "main"]);
  });
  it("reads MTGO text and .dek", () => {
    expect(parseList("4 Opt\n20 Island\n\n2 Murder").map((x) => x.board)).toEqual(["main", "main", "side"]);
    const dek = '<?xml version="1.0"?><Deck><Cards CatID="1" Quantity="4" Sideboard="false" Name="Opt" /><Cards CatID="2" Quantity="1" Sideboard="true" Name="Thassa&apos;s Oracle" /></Deck>';
    expect(parseList(dek).map((x) => [x.qty, x.name, x.board])).toEqual([[4, "Opt", "main"], [1, "Thassa's Oracle", "side"]]);
  });
  it("reads CSV with quoted names", () => {
    const r = parseList('Quantity,Name,Set Code,Board\n2,"Krenko, Mob Boss",DDT,mainboard\n1,Opt,XLN,sideboard');
    expect(r.map((x) => [x.qty, x.name, x.board])).toEqual([[2, "Krenko, Mob Boss", "main"], [1, "Opt", "side"]]);
  });
  it("resolves accents, split names and single faces, and suggests fixes for typos", async () => {
    const r = await call("POST", "/api/decks/parse", { text: "1 Lorien Revealed\n1 Fire/Ice\n1 Bala Ged Recovery\n1 Sol Rign" });
    const b = r.json();
    expect(b.cards).toHaveLength(3);
    expect(b.unknown[0]).toMatchObject({ line: "Sol Rign", suggestions: expect.arrayContaining(["Sol Ring"]) });
  });
});

describe("decks", () => {
  const errors = (cards: DeckCard[]) => {
    const d = app.decks.create({ name: "x", format: "commander", cards });
    return app.decks.validate(d).filter((i: DeckIssue) => i.severity === "error").map((i) => i.text);
  };

  it("accepts a legal Commander deck and explains illegal ones", () => {
    expect(errors(merenCards())).toEqual([]);
    const swap = (remove: number, add: DeckCard[]) => merenCards().map((c) => (c.id === id("Swamp") ? { ...c, qty: c.qty - remove } : c)).concat(add);
    expect(errors(swap(1, [{ id: id("Counterspell"), qty: 1, board: "main" }]))).toEqual(["Outside the commander's colour identity"]);
    expect(errors(swap(1, [{ id: id("Black Lotus"), qty: 1, board: "main" }]))).toEqual(["Banned in commander"]);
    expect(errors(swap(0, [{ id: id("Sol Ring"), qty: 1, board: "main" }]))).toHaveLength(2);
    // Cards whose own text allows more copies.
    expect(errors(swap(20, [{ id: id("Relentless Rats"), qty: 20, board: "main" }]))).toEqual([]);
  });

  it("knows which commanders can be paired", () => {
    const pair = (a: string, b: string) => errors([{ id: id(a), qty: 1, board: "commander" }, { id: id(b), qty: 1, board: "commander" }]).some((t) => /paired/.test(t));
    expect(pair("Tymna the Weaver", "Thrasios, Triton Hero")).toBe(false);
    expect(pair("Tymna the Weaver", "Meren of Clan Nel Toth")).toBe(true);
  });

  it("groups variants by commander, compares them and restores revisions", () => {
    const a = meren();
    const b = app.decks.duplicate(a.id, "Meren budget");
    expect(app.decks.variants(a.commanderKey)).toHaveLength(2);
    const b2 = app.decks.applyChanges(b.id, b.rev, [{ id: id("Swamp"), board: "main", delta: -1 }, { id: id("Forest"), board: "main", delta: 1 }]);
    const cmp = app.decks.compare(a.id, b.id);
    expect([cmp.onlyA, cmp.onlyB]).toMatchObject([[{ id: id("Swamp"), delta: 1 }], [{ id: id("Forest"), delta: 1 }]]);
    expect(() => app.decks.save(b.id, b.rev, [])).toThrow(/changed somewhere else/);
    const back = app.decks.restore(b.id, 1);
    expect(back.rev).toBe(b2.rev + 1);
    expect(app.decks.compare(a.id, b.id).onlyA).toEqual([]);
  });
});

describe("search", () => {
  const names = (q: string) => searchCards(db, q).cards.map((c) => c.def.name);
  it("understands the common syntax", () => {
    expect(names("t:creature c:g mv=1")).toEqual(expect.arrayContaining(["Llanowar Elves", "Elvish Mystic"]));
    expect(names("id<=u t:instant")).toEqual(expect.arrayContaining(["Opt", "Counterspell"]));
    expect(names("id<=u t:instant")).not.toContain("Murder");
    expect(names("(opt or ponder) -t:instant")).toEqual(["Ponder"]);
    expect(names("is:commander c=b").sort()).toEqual(["Syr Konrad, the Grim", "Tormod, the Desecrator"]);
    expect(names("is:commander id=bg").sort()).toEqual(["Grakmaw, Skyclave Ravager", "Meren of Clan Nel Toth"]);
  });
  it("explains mistakes and is safe with odd input", () => {
    expect(() => names("foo:bar")).toThrow(/isn't supported/);
    expect(() => names("(opt")).toThrow(/bracket/);
    expect(names("'; DROP TABLE cards; --")).toEqual([]);
    expect(names("%")).toEqual([]);
    expect(names("opt")).toContain("Opt");
  });
});

describe("games", () => {
  it("plays, undoes, and survives a restart", async () => {
    const deck = meren();
    const g = (await call("POST", "/api/games", { deckId: deck.id, mode: "tabletop", opponents: 3, seed: 7 })).json();
    const kept = (await call("POST", `/api/games/${g.id}/act`, { rev: g.rev, actions: [{ type: "keep" }] })).json();
    const drawn = (await call("POST", `/api/games/${g.id}/act`, { rev: kept.rev, actions: [{ type: "draw", n: 2 }] })).json();
    expect(drawn.state.players[0].zones.hand).toHaveLength(10);
    app.games.flush();
    const again = await buildApp(db);
    const loaded = again.games.get(g.id);
    expect(loaded.state).toEqual(drawn.state);
    expect(again.games.undo(g.id, loaded.rev).state).toEqual(kept.state);
  });

  it("refuses stale actions and returns the latest position", async () => {
    const g = app.games.create({ deckId: meren().id, mode: "tabletop", opponents: 1, seed: 1 });
    app.games.act(g.id, g.rev, [{ type: "keep" }]);
    const r = await call("POST", `/api/games/${g.id}/act`, { rev: g.rev, actions: [{ type: "draw" }] });
    expect(r.statusCode).toBe(409);
    expect(r.json().game.state.phase).toBe("playing");
  });

  it("applies several actions all together or not at all", () => {
    const g = app.games.create({ deckId: meren().id, mode: "rules", opponents: 1, seed: 1 });
    expect(() => app.games.act(g.id, g.rev, [{ type: "keep" }, { type: "draw" }])).toThrow(/Step 2/);
    expect(app.games.get(g.id)).toMatchObject({ rev: g.rev, state: { phase: "mulligan" } });
  });

  it("swaps a card for this game only, or in the deck too", () => {
    const deck = meren();
    const g = app.games.create({ deckId: deck.id, mode: "tabletop", opponents: 1, seed: 1, scenario: { hand: [id("Sol Ring")] } as never });
    const ring = g.state.players[0]!.zones.hand.find((c) => g.state.cards[c]!.def === id("Sol Ring"))!;
    const one = app.games.swap(g.id, g.rev, ring, id("Skullclamp"), false);
    expect(one.view.state.cards[ring]!.def).toBe(id("Skullclamp"));
    expect(app.decks.get(deck.id).rev).toBe(1);
    const back = app.games.undo(g.id, one.view.rev);
    const both = app.games.swap(g.id, back.rev, ring, id("Forest"), true);
    const saved = app.decks.get(deck.id);
    expect(both.deck!.rev).toBe(2);
    expect(saved.cards.some((c) => c.id === id("Sol Ring"))).toBe(false);
    expect(() => app.games.swap(g.id, both.view.rev, g.state.players[0]!.zones.command[0]!, "nope", true)).toThrow();
  });
});

describe("Claude's tools", () => {
  const setup = (over: { gameId?: string; deckId?: string; revealLibrary?: boolean } = {}) => {
    const seen: Proposal[] = [];
    const tools = makeTools(
      { cards: app.cards, decks: app.decks, games: app.games, scenarios: app.scenarios, proposals: app.proposals, combos: new ComboFinder(db, app.cards) },
      { chatId: "chat", deckId: over.deckId ?? null, gameId: over.gameId ?? null, revealLibrary: over.revealLibrary ?? false, onProposal: (p) => seen.push(p) },
    );
    const run = async (name: string, args: object = {}) => {
      const t = tools.find((x) => x.name === name)!;
      const r = (await t.handler(args as never, {})) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content[0]!.text, error: !!r.isError };
    };
    return { run, seen, tools };
  };

  const snapshot = () => JSON.stringify(["decks", "deck_revisions", "scenarios", "games", "card_scripts"].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));

  it("never change anything until the user applies a proposal", async () => {
    const deck = meren();
    const g = app.games.create({ deckId: deck.id, mode: "tabletop", opponents: 1, seed: 1 });
    const { run, seen, tools } = setup({ deckId: deck.id, gameId: g.id });
    const before = snapshot();
    const results = [
      await run("get_game_state"), await run("get_deck"), await run("list_decks"), await run("compare_decks", { deck_a: deck.id, deck_b: deck.id }), await run("search_cards", { query: "t:elf" }),
      await run("get_card", { names: ["Sol Ring"] }), await run("list_scenarios"), await run("get_card_script", { name: "Skullclamp" }),
      await run("propose_deck_changes", { title: "t", reason: "r", cuts: [{ name: "Swamp" }], adds: [{ name: "Forest" }] }),
      await run("propose_new_deck", { name: "n", commanders: ["Meren of Clan Nel Toth"], cards: merenCards().slice(1).map((c) => ({ name: app.cards.get(c.id)!.def.name, qty: c.qty })), notes: "", reason: "" }),
      await run("propose_game_actions", { title: "t", reason: "r", actions: [{ type: "keep" }], steps: ["Keep"] }),
      await run("propose_scenario", { name: "s", notes: "", reason: "", hand: ["Sol Ring"] }),
      await run("propose_card_script", { name: "Skullclamp", script: { spell: { targets: [], effects: [] } }, summary: "", reason: "" }),
    ];
    expect(results.filter((r) => r.error)).toEqual([]);
    expect(seen).toHaveLength(5);
    expect(snapshot()).toBe(before);
    expect(app.games.get(g.id).rev).toBe(g.rev);
    expect(tools.map((t) => t.name).filter((n) => !/^(get|list|compare|search|find|propose)_/.test(n))).toEqual([]);
    // Rejected ones stay without effect; applied ones work once.
    app.proposals.reject(seen[0]!.id);
    expect(() => app.proposals.apply(seen[0]!.id)).toThrow(/already/);
    expect(app.proposals.apply(seen[2]!.id).game!.state.phase).toBe("playing");
    expect(() => app.proposals.apply(seen[2]!.id)).toThrow(/already/);
  });

  it("refuse stale proposals", async () => {
    const deck = meren();
    const g = app.games.create({ deckId: deck.id, mode: "tabletop", opponents: 1, seed: 1 });
    const { run, seen } = setup({ deckId: deck.id, gameId: g.id });
    await run("propose_deck_changes", { title: "t", reason: "r", cuts: [{ name: "Swamp" }], adds: [{ name: "Forest" }] });
    await run("propose_game_actions", { title: "t", reason: "r", actions: [{ type: "keep" }], steps: ["Keep"] });
    app.decks.applyChanges(deck.id, 1, [{ id: id("Swamp"), board: "main", delta: -1 }]);
    app.games.act(g.id, g.rev, [{ type: "mulligan" }]);
    expect(() => app.proposals.apply(seen[0]!.id)).toThrow(/deck changed/);
    expect(() => app.proposals.apply(seen[1]!.id)).toThrow(/game moved on/);
  });

  it("send illegal decks, unknown names and impossible moves back to Claude", async () => {
    const deck = meren();
    const g = app.games.create({ deckId: deck.id, mode: "rules", opponents: 1, seed: 1 });
    const { run, seen } = setup({ deckId: deck.id, gameId: g.id });
    expect((await run("propose_new_deck", { name: "n", commanders: ["Meren of Clan Nel Toth"], cards: [{ name: "Counterspell" }], notes: "", reason: "" })).text).toMatch(/needs exactly 100[\s\S]*identity/);
    expect((await run("propose_deck_changes", { title: "t", reason: "", cuts: [{ name: "Sol Rign" }], adds: [] })).text).toMatch(/did you mean Sol Ring/);
    expect((await run("propose_game_actions", { title: "t", reason: "", actions: [{ type: "draw", n: 3 }], steps: [] })).error).toBe(true);
    expect((await run("propose_scenario", { name: "s", notes: "", reason: "", hand: ["Counterspell"] })).text).toMatch(/more copies/);
    expect(seen).toEqual([]);
  });

  it("automation takes effect in a game in progress once applied", async () => {
    const deck = meren();
    const g = app.games.create({ deckId: deck.id, mode: "rules", opponents: 1, seed: 1 });
    const { run, seen } = setup({ deckId: deck.id, gameId: g.id });
    const r = await run("propose_card_script", { name: "Meren of Clan Nel Toth", summary: "", reason: "", script: { triggered: [{ text: "End step", event: "end", subject: "any", targets: [], effects: [{ op: "draw", who: "you", n: 1 }] }] } });
    expect(r.error).toBe(false);
    const key = `${id("Meren of Clan Nel Toth")}:0`;
    expect(app.games.get(g.id).state.scripts[key]).toBeUndefined();
    app.proposals.apply(seen[0]!.id);
    expect(app.games.get(g.id).state.scripts[key]!.triggered).toHaveLength(1);
    expect(app.games.create({ deckId: deck.id, mode: "rules", opponents: 1, seed: 1 }).state.scripts[key]).toBeDefined();
    app.games.removeScript(key);
    expect(app.games.get(g.id).state.scripts[key]).toBeUndefined();
    expect((await run("propose_card_script", { name: "Sol Ring", summary: "", reason: "", script: { spell: { targets: [], effects: [{ op: "evil" }] } } })).error).toBe(true);
  });

  it("hide the library order unless allowed", async () => {
    const g = app.games.create({ deckId: meren().id, mode: "tabletop", opponents: 1, seed: 3 });
    const lib = g.state.players[0]!.zones.library;
    const hidden = (await setup({ gameId: g.id }).run("get_game_state")).text;
    const shown = (await setup({ gameId: g.id, revealLibrary: true }).run("get_game_state")).text;
    expect(hidden).toMatch(/order is hidden/);
    expect(hidden).not.toContain(`[${lib[0]}]`);
    expect(shown).toContain(`in order from the top: [${lib[0]}]`);
  });
});

describe("local access only", () => {
  it("rejects other sites", async () => {
    const bad = (headers: Record<string, string>) => app.server.inject({ method: "GET", url: "/api/decks", headers });
    expect((await bad({ host: "evil.example" })).statusCode).toBe(403);
    expect((await bad({ host: "127.0.0.1:8100", origin: "https://evil.example" })).statusCode).toBe(403);
    expect((await bad({ host: "127.0.0.1:8100", origin: "null" })).statusCode).toBe(403);
    expect((await bad({ host: "127.0.0.1:8100", origin: "http://localhost:5180" })).statusCode).toBe(200);
  });
  it("never returns the API key", async () => {
    const r = await call("PUT", "/api/settings", { apiKey: "sk-ant-test-1234567890" });
    expect(r.json()).toEqual({ model: "claude-opus-5-5", apiKeySet: true });
    expect((await call("GET", "/api/status")).body).not.toContain("sk-ant");
  });
  it("blocks odd picture addresses", async () => {
    expect((await call("GET", "/img/normal/front/..%2F..%2Fmdl.sqlite")).statusCode).toBe(404);
  });
});

export type { Deck };
