// Every HTTP route. Routes validate and delegate; the logic lives in the modules they call.

import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { actionSchema, automation, compileFace, manualParts, RuleError, scenarioSchema } from "@mdl/engine";
import type { ActionInput } from "@mdl/engine";
import { ChatService, MODELS } from "./claude/agent.ts";
import type { ChatEvent } from "./claude/agent.ts";
import { ProposalStore } from "./claude/proposals.ts";
import { CardStore } from "./cards.ts";
import type { CardInfo } from "./cards.ts";
import { ComboFinder } from "./combos.ts";
import { ROOT, UserError } from "./db.ts";
import { deckCardSchema, deckChangeSchema, DeckStore, FORMATS } from "./decks.ts";
import type { Deck } from "./decks.ts";
import { GameStore, setupSchema, StaleError } from "./games.ts";
import { importList } from "./importer.ts";
import { ScenarioStore } from "./scenarios.ts";
import { searchCards } from "./search.ts";

export interface App {
  server: FastifyInstance;
  cards: CardStore;
  decks: DeckStore;
  games: GameStore;
  scenarios: ScenarioStore;
  proposals: ProposalStore;
}

const name = z.string().trim().min(1, "Give it a name.").max(100);

export async function buildApp(db: DatabaseSync): Promise<App> {
  const cards = new CardStore(db);
  const decks = new DeckStore(db, cards);
  const games = new GameStore(db, cards, decks);
  const scenarios = new ScenarioStore(db, decks, games);
  const combos = new ComboFinder(db, cards);
  const proposals = new ProposalStore(db, cards, decks, games, scenarios);
  const chat = new ChatService(db, { cards, decks, games, scenarios, proposals, combos });

  const app = Fastify({ bodyLimit: 8 * 1024 * 1024, logger: false });

  // Only this computer's own pages may talk to the server. The Host check stops other websites reaching it by DNS tricks,
  // and the Origin check stops them posting to it directly.
  app.addHook("onRequest", async (req, reply) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const origin = req.headers.origin;
    const local = (h: string) => h === "127.0.0.1" || h === "localhost";
    let allowed = local(host);
    if (allowed && origin) {
      try {
        allowed = local(new URL(origin).hostname);
      } catch {
        allowed = false;
      }
    }
    if (!allowed) return reply.code(403).send({ error: "This server only accepts requests from this computer." });
  });

  app.setErrorHandler((e, _req, reply) => {
    if (e instanceof StaleError) return reply.code(409).send({ error: e.message, game: e.view });
    if (e instanceof UserError) return reply.code(e.status).send({ error: e.message });
    if (e instanceof RuleError) return reply.code(422).send({ error: e.message });
    if (e instanceof z.ZodError) return reply.code(400).send({ error: e.issues[0]?.message ?? "That request wasn't valid.", detail: z.prettifyError(e) });
    const status = (e as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (e as Error).message });
    console.error(e);
    return reply.code(500).send({ error: "Something went wrong in the app. Details are in the server window." });
  });

  // ---------------------------------------------------------------- cards

  const brief = (c: CardInfo) => ({ ...c, automation: automation(c.def) });

  app.get("/api/status", async () => ({ cards: cards.getStatus(), claude: chat.settings() }));
  app.post("/api/cards/update", async () => {
    cards.startImport();
    return cards.getStatus();
  });
  app.get("/api/cards/search", async (req) => {
    const q = z.object({
      q: z.string().max(500).default(""), limit: z.coerce.number().int().min(1).max(200).default(60), offset: z.coerce.number().int().min(0).default(0),
      order: z.enum(["edhrec", "name", "cmc", "usd"]).default("edhrec"), tokens: z.enum(["0", "1"]).default("0"),
    }).parse(req.query);
    const r = searchCards(db, q.q, { limit: q.limit, offset: q.offset, order: q.order, tokens: q.tokens === "1" });
    return { total: r.total, cards: r.cards.map(brief) };
  });
  app.get("/api/cards/named", async (req) => {
    const { name: n } = z.object({ name: z.string().max(300) }).parse(req.query);
    const c = cards.byName(n);
    if (!c) throw new UserError("No card has that name.", 404);
    return brief(c);
  });
  /** A printed token that looks like one made up by a card's text. */
  app.get("/api/cards/token-image", async (req) => {
    const t = z.object({ name: z.string().max(100), power: z.string().max(5), toughness: z.string().max(5), colors: z.string().max(5) }).parse(req.query);
    return { imageId: cards.tokenImage(t.name, t.power, t.toughness, t.colors) };
  });
  app.get("/api/cards/:id", async (req) => {
    const { id } = req.params as { id: string };
    const c = cards.get(id);
    if (!c) throw new UserError("That card isn't in the card data.", 404);
    const saved = games.scripts();
    const scripts = c.def.faces.map((_, i) => saved[`${id}:${i}`] ?? compileFace(c.def, i));
    return { ...c, rulings: cards.rulings(id), automation: { ...automation(c.def), manual: scripts.flatMap(manualParts) }, savedScript: c.def.faces.some((_, i) => saved[`${id}:${i}`]) };
  });
  app.get("/api/cards/:id/prints", async (req) => cards.printings((req.params as { id: string }).id));
  app.delete("/api/cards/:id/script", async (req) => {
    const { id } = req.params as { id: string };
    for (const key of Object.keys(games.scripts())) if (key.slice(0, key.lastIndexOf(":")) === id) games.removeScript(key);
    return { ok: true };
  });
  app.get("/img/:size/:side/:id", async (req, reply) => {
    const p = req.params as { size: string; side: string; id: string };
    const file = await cards.image(p.id, p.size, p.side);
    return reply.header("Cache-Control", "public, max-age=31536000, immutable").type("image/jpeg").send(createReadStream(file));
  });

  // ---------------------------------------------------------------- decks

  const full = (d: Deck) => ({
    ...d, info: Object.fromEntries([...cards.getMany(d.cards.map((c) => c.id))].map(([k, v]) => [k, brief(v)])), stats: decks.stats(d), issues: decks.validate(d),
    roles: Object.fromEntries([...cards.getMany(d.cards.map((c) => c.id))].map(([k, v]) => [k, decks.roles(v)])),
  });

  app.get("/api/decks", async () => {
    const all = decks.all();
    const infos = cards.getMany(all.flatMap((d) => d.cards.filter((c) => c.board === "commander").map((c) => c.id)));
    return all.map((d) => {
      const commanders = d.cards.filter((c) => c.board === "commander").map((c) => ({ card: c, info: infos.get(c.id) })).filter((x) => x.info);
      return {
        id: d.id, name: d.name, format: d.format, commanderKey: d.commanderKey, updated: d.updated, rev: d.rev, notes: d.notes,
        count: d.cards.filter((c) => c.board === "main" || c.board === "commander").reduce((n, c) => n + c.qty, 0),
        commanders: commanders.map((x) => ({ id: x.card.id, name: x.info!.def.name, imageId: x.card.print ?? x.info!.def.imageId, identity: x.info!.def.colorIdentity })),
        errors: decks.validate(d).filter((i) => i.severity === "error").length,
      };
    });
  });
  app.post("/api/decks/parse", async (req) => {
    const { text } = z.object({ text: z.string().min(1, "Paste a deck list first.").max(400000) }).parse(req.body);
    if (!cards.getStatus().cards) throw new UserError("Download the card data first, so the names can be recognised.");
    const r = importList(cards, text);
    return { ...r, info: Object.fromEntries([...cards.getMany(r.cards.map((c) => c.id))].map(([k, v]) => [k, brief(v)])) };
  });
  const deckInput = z.object({ name, format: z.enum(FORMATS), cards: z.array(deckCardSchema).max(2000), notes: z.string().max(5000).optional() });
  app.post("/api/decks", async (req) => {
    const b = deckInput.parse(req.body);
    return full(decks.create({ name: b.name, format: b.format, cards: b.cards, ...(b.notes ? { notes: b.notes } : {}) }));
  });
  app.get("/api/decks/compare", async (req) => {
    const q = z.object({ a: z.string(), b: z.string() }).parse(req.query);
    const c = decks.compare(q.a, q.b);
    return { ...c, info: Object.fromEntries([...cards.getMany([...c.onlyA, ...c.onlyB].map((x) => x.id))].map(([k, v]) => [k, brief(v)])) };
  });
  app.get("/api/decks/:id", async (req) => full(decks.get((req.params as { id: string }).id)));
  app.put("/api/decks/:id/cards", async (req) => {
    const b = z.object({ rev: z.number().int(), cards: z.array(deckCardSchema).max(2000) }).parse(req.body);
    return full(decks.save((req.params as { id: string }).id, b.rev, b.cards));
  });
  app.post("/api/decks/:id/changes", async (req) => {
    const b = z.object({ rev: z.number().int(), changes: z.array(deckChangeSchema).min(1).max(500) }).parse(req.body);
    return full(decks.applyChanges((req.params as { id: string }).id, b.rev, b.changes));
  });
  app.patch("/api/decks/:id", async (req) => {
    const b = z.object({ name: name.optional(), notes: z.string().max(5000).optional(), format: z.enum(FORMATS).optional() }).parse(req.body);
    return full(decks.rename((req.params as { id: string }).id, { ...(b.name ? { name: b.name } : {}), ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.format ? { format: b.format } : {}) }));
  });
  app.post("/api/decks/:id/duplicate", async (req) => full(decks.duplicate((req.params as { id: string }).id, z.object({ name }).parse(req.body).name)));
  app.delete("/api/decks/:id", async (req) => {
    games.flush();
    decks.remove((req.params as { id: string }).id);
    return { ok: true };
  });
  app.get("/api/decks/:id/revisions", async (req) => decks.revisions((req.params as { id: string }).id));
  app.post("/api/decks/:id/restore", async (req) => full(decks.restore((req.params as { id: string }).id, z.object({ rev: z.number().int() }).parse(req.body).rev)));
  app.get("/api/decks/:id/combos", async (req) => combos.find(decks.get((req.params as { id: string }).id)));

  // ---------------------------------------------------------------- scenarios

  const scenarioInput = z.object({ name, notes: z.string().max(2000).default(""), scenario: scenarioSchema });
  app.get("/api/decks/:id/scenarios", async (req) => scenarios.list((req.params as { id: string }).id));
  app.post("/api/decks/:id/scenarios", async (req) => scenarios.save(null, { deckId: (req.params as { id: string }).id, ...scenarioInput.parse(req.body) }));
  app.put("/api/decks/:id/scenarios/:sid", async (req) => {
    const p = req.params as { id: string; sid: string };
    return scenarios.save(p.sid, { deckId: p.id, ...scenarioInput.parse(req.body) });
  });
  app.delete("/api/scenarios/:id", async (req) => {
    scenarios.remove((req.params as { id: string }).id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- games

  app.get("/api/games", async () => games.list());
  app.post("/api/games", async (req) => games.create(setupSchema.parse(req.body)));
  app.get("/api/games/:id", async (req) => games.get((req.params as { id: string }).id));
  app.delete("/api/games/:id", async (req) => {
    games.remove((req.params as { id: string }).id);
    return { ok: true };
  });
  app.post("/api/games/:id/act", async (req) => {
    const b = z.object({ rev: z.number().int(), actions: z.array(actionSchema).min(1).max(100), force: z.boolean().default(false) }).parse(req.body);
    return games.act((req.params as { id: string }).id, b.rev, b.actions as ActionInput[], b.force);
  });
  app.post("/api/games/:id/undo", async (req) => {
    const b = z.object({ rev: z.number().int(), steps: z.number().int().min(1).max(200).default(1) }).parse(req.body);
    return games.undo((req.params as { id: string }).id, b.rev, b.steps);
  });
  app.post("/api/games/:id/redo", async (req) => games.redo((req.params as { id: string }).id, z.object({ rev: z.number().int() }).parse(req.body).rev));
  app.post("/api/games/:id/swap", async (req) => {
    const b = z.object({ rev: z.number().int(), cardId: z.string(), oracleId: z.string(), saveToDeck: z.boolean() }).parse(req.body);
    return games.swap((req.params as { id: string }).id, b.rev, b.cardId, b.oracleId, b.saveToDeck);
  });

  // ---------------------------------------------------------------- Claude

  app.get("/api/chats", async () => chat.list());
  app.get("/api/chats/:id", async (req) => chat.get((req.params as { id: string }).id));
  app.delete("/api/chats/:id", async (req) => {
    chat.remove((req.params as { id: string }).id);
    return { ok: true };
  });
  app.post("/api/chats/:id/stop", async (req) => {
    chat.stop((req.params as { id: string }).id);
    return { ok: true };
  });
  /** Streams one reply as newline-separated JSON events. Closing the connection stops Claude. */
  app.post("/api/chat", async (req, reply) => {
    const b = z.object({
      chatId: z.string().nullable(), message: z.string().trim().min(1).max(20000), deckId: z.string().nullable(), gameId: z.string().nullable(), revealLibrary: z.boolean().default(false),
    }).parse(req.body);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const emit = (e: ChatEvent) => {
      if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(e) + "\n");
    };
    try {
      await chat.send(b, emit, gone.signal);
    } catch (e) {
      emit({ type: "error", message: e instanceof UserError ? e.message : "Something went wrong in the app." });
      if (!(e instanceof UserError)) console.error(e);
    }
    res.end();
  });
  app.post("/api/proposals/:id/apply", async (req) => proposals.apply((req.params as { id: string }).id));
  app.post("/api/proposals/:id/reject", async (req) => proposals.reject((req.params as { id: string }).id));
  app.put("/api/settings", async (req) => {
    const b = z.object({ model: z.enum(MODELS).optional(), apiKey: z.string().trim().min(10, "That doesn't look like an API key.").max(300).nullable().optional() }).parse(req.body);
    chat.saveSettings({ ...(b.model ? { model: b.model } : {}), ...(b.apiKey !== undefined ? { apiKey: b.apiKey } : {}) });
    return chat.settings();
  });

  // ---------------------------------------------------------------- the built web app

  const dist = join(ROOT, "apps", "web", "dist");
  if (existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist });
    app.setNotFoundHandler((req, reply) => (req.method === "GET" && !/^\/(api|img)\//.test(req.url) ? reply.sendFile("index.html") : reply.code(404).send({ error: "Not found" })));
  }

  return { server: app, cards, decks, games, scenarios, proposals };
}
