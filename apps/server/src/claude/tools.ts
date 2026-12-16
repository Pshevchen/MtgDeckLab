// The only tools Claude has in the app. Read tools look things up; propose tools store a suggestion for the user to accept.

import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { actionSchema, automation, compileFace, parseScript, scenarioSchema } from "@mdl/engine";
import type { ActionInput, ScenarioInput } from "@mdl/engine";
import type { CardInfo, CardStore } from "../cards.ts";
import type { ComboFinder } from "../combos.ts";
import { UserError } from "../db.ts";
import { applyDeckChanges, FORMATS, validateCards } from "../decks.ts";
import type { Deck, DeckCard, DeckChange, DeckStore } from "../decks.ts";
import type { GameStore } from "../games.ts";
import type { ScenarioStore } from "../scenarios.ts";
import { searchCards } from "../search.ts";
import type { Proposal, ProposalStore } from "./proposals.ts";
import { cardText, describeDeck, describeGame } from "./views.ts";

export interface ToolContext {
  chatId: string;
  deckId: string | null;
  gameId: string | null;
  revealLibrary: boolean;
  onProposal: (p: Proposal) => void;
}

export interface Services {
  cards: CardStore;
  decks: DeckStore;
  games: GameStore;
  scenarios: ScenarioStore;
  proposals: ProposalStore;
  combos: ComboFinder;
}

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (text: string): Result => ({ content: [{ type: "text", text }] });

/** Expected problems become messages Claude can act on; anything else is logged and reported plainly. */
const guard = <A>(fn: (args: A) => Promise<string> | string) => async (args: A): Promise<Result> => {
  try {
    return ok(await fn(args));
  } catch (e) {
    if (e instanceof UserError) return { content: [{ type: "text", text: e.message }], isError: true };
    if (e instanceof z.ZodError) return { content: [{ type: "text", text: `Invalid input:\n${z.prettifyError(e)}` }], isError: true };
    console.error("Claude tool failed", e);
    return { content: [{ type: "text", text: e instanceof Error ? e.message : "The tool failed." }], isError: true };
  }
};

const entry = z.object({ name: z.string(), qty: z.number().int().min(1).max(99).optional().describe("Default 1") });

export function makeTools(sv: Services, ctx: ToolContext) {
  const read = { annotations: { readOnlyHint: true } };

  const deckOf = (id?: string): Deck => {
    const key = id ?? ctx.deckId;
    if (!key) throw new UserError("No deck is open. Ask the user which deck, or call list_decks.");
    return sv.decks.get(key);
  };
  const gameOf = () => {
    if (!ctx.gameId) throw new UserError("No game is open right now.");
    return sv.games.get(ctx.gameId);
  };
  /** Resolves names, reporting every unknown one at once. */
  const resolve = (names: string[]): Map<string, CardInfo> => {
    const out = new Map<string, CardInfo>();
    const bad: string[] = [];
    for (const n of new Set(names)) {
      const c = sv.cards.byName(n);
      if (c && !c.def.isToken) out.set(n, c);
      else bad.push(`"${n}"${sv.cards.suggest(n, 3).length ? ` (did you mean ${sv.cards.suggest(n, 3).join(", ")}?)` : ""}`);
    }
    if (bad.length) throw new UserError(`Unknown cards: ${bad.join("; ")}`);
    return out;
  };
  const propose = (title: string, reason: string, payload: Parameters<ProposalStore["create"]>[3]) => {
    const p = sv.proposals.create(ctx.chatId, title, reason, payload);
    ctx.onProposal(p);
    return p;
  };
  const issuesText = (d: Deck) => {
    const issues = sv.decks.validate(d);
    return issues.length ? issues.map((i) => `${i.severity}: ${i.text}${i.cards ? ` (${i.cards.join(", ")})` : ""}`).join("\n") : "Legal.";
  };

  return [
    tool("get_game_state", "The current game exactly as the user sees it: hand, board, stack, graveyards, life, mana, any pending choice, and what is left in the library. Call this before answering anything about the current position; it may have changed since your last look.", {}, guard(() => {
      const g = gameOf();
      return `Game "${g.name}" (revision ${g.rev})\n${describeGame(g.state, ctx.revealLibrary)}`;
    }), read),

    tool("get_deck", "A saved deck's list, statistics and legality. Defaults to the deck the user has open.", {
      deck_id: z.string().optional(), full_text: z.boolean().optional().describe("Include every card's rules text. Longer; only when you need it."),
    }, guard(({ deck_id, full_text }) => {
      const d = deckOf(deck_id);
      return describeDeck(d, sv.cards.getMany(d.cards.map((c) => c.id)), sv.decks.stats(d), sv.decks.validate(d), full_text ?? false);
    }), read),

    tool("list_decks", "All saved decks with ids and commanders. Decks with the same commander are variants of each other.", {}, guard(() => {
      const all = sv.decks.all();
      const infos = sv.cards.getMany(all.flatMap((d) => d.cards.filter((c) => c.board === "commander").map((c) => c.id)));
      return all.map((d) => `${d.id} | ${d.name} | ${d.format} | ${d.cards.filter((c) => c.board === "commander").map((c) => infos.get(c.id)?.def.name).join(" + ") || "no commander"} | updated ${d.updated.slice(0, 10)}`).join("\n") || "No decks are saved yet.";
    }), read),

    tool("compare_decks", "Differences between two saved decks.", { deck_a: z.string(), deck_b: z.string() }, guard(({ deck_a, deck_b }) => {
      const c = sv.decks.compare(deck_a, deck_b);
      const infos = sv.cards.getMany([...c.onlyA, ...c.onlyB].map((x) => x.id));
      const list = (l: DeckChange[]) => l.map((x) => `${x.delta} ${infos.get(x.id)?.def.name}`).join("; ") || "nothing";
      const st = (s: typeof c.statsA) => `avg mv ${s.averageCmc}, $${s.usd}, curve ${s.curve.join(" ")}, roles ${JSON.stringify(s.roles)}`;
      return `Only in A "${c.a.name}": ${list(c.onlyA)}\nOnly in B "${c.b.name}": ${list(c.onlyB)}\nA: ${st(c.statsA)}\nB: ${st(c.statsB)}`;
    }), read),

    tool("search_cards", "Search all Magic cards with Scryfall-style syntax, most played in Commander first. Examples: `id<=bg t:creature o:sacrifice mv<=3 usd<5`, `otag:ramp id:g mv=2`, `is:commander id=ub`. Supported: name words, t, o, kw, c, id, mv, pow, tou, r, usd, f, otag (e.g. ramp, removal, sweeper, tutor, card-advantage, recursion, sacrifice-outlet, counterspell, protection), produces, is:commander, is:gamechanger, -negation, or, brackets.", {
      query: z.string(), limit: z.number().int().min(1).max(60).optional().describe("Default 20"), order: z.enum(["edhrec", "name", "cmc", "usd"]).optional(),
    }, guard(({ query, limit, order }) => {
      const r = searchCards(sv.cards.db, query, { limit: limit ?? 20, ...(order ? { order } : {}) });
      return `${r.total} match${r.total === 1 ? "" : "es"}${r.total > r.cards.length ? `, showing ${r.cards.length}` : ""}\n${r.cards.map(cardText).join("\n")}`;
    }), read),

    tool("get_card", "Full text, official rulings and automation status of cards, by name.", { names: z.array(z.string()).min(1).max(15) }, guard(({ names }) => {
      const found = resolve(names);
      return [...found.values()].map((c) => {
        const r = sv.cards.rulings(c.def.id);
        const a = automation(c.def);
        return `${cardText(c)}\nAutomation in Rules mode: ${a.level}${a.manual.length ? ` (by hand: ${a.manual.join(" | ").replace(/\n/g, " ")})` : ""}${r.length ? `\nRulings:\n${r.slice(0, 12).map((x) => `- ${x.comment}`).join("\n")}` : ""}`;
      }).join("\n\n");
    }), read),

    tool("find_combos", "Known combos in a deck, and combos it is one card short of, from Commander Spellbook.", { deck_id: z.string().optional() }, guard(async ({ deck_id }) => {
      const r = await sv.combos.find(deckOf(deck_id));
      const line = (c: (typeof r.included)[number]) => `${c.cards.map((x) => x.name).join(" + ")}${c.needs.length ? ` + ${c.needs.join(" + ")}` : ""} → ${c.produces.join(", ")}${c.missing.length ? ` [missing ${c.missing.map((m) => m.name).join(", ")}]` : ""}. Steps: ${c.steps.replace(/\n/g, " ").slice(0, 500)}`;
      return `IN THE DECK (${r.included.length})\n${r.included.slice(0, 15).map(line).join("\n") || "none"}\n\nONE CARD SHORT (most popular first)\n${r.almost.slice(0, 15).map(line).join("\n") || "none"}`;
    }), read),

    tool("list_scenarios", "Saved scenarios (staged hands and boards) for a deck.", { deck_id: z.string().optional() }, guard(({ deck_id }) => {
      const d = deckOf(deck_id);
      return sv.scenarios.list(d.id).map((s) => `${s.name}: ${s.notes}`).join("\n") || "None saved.";
    }), read),

    tool("get_card_script", "How the app currently automates a card in Rules mode, as JSON. Use it as the starting point for propose_card_script.", { name: z.string() }, guard(({ name }) => {
      const c = resolve([name]).get(name)!;
      const saved = sv.games.scripts();
      return c.def.faces.map((f, i) => `Face ${i} ${f.name}:\n${JSON.stringify(saved[`${c.def.id}:${i}`] ?? compileFace(c.def, i))}`).join("\n");
    }), read),

    tool("propose_deck_changes", "Suggest cards to take out and put in. The user sees the change and decides; nothing is changed until they apply it. Put everything for one deck in a single proposal, because applying one makes others for the same deck out of date. For a 100-card Commander deck, cuts and additions must balance.", {
      title: z.string().max(80).describe("Short, e.g. \"More early ramp\""), reason: z.string().max(1000),
      cuts: z.array(entry.extend({ why: z.string().max(200).optional() })), adds: z.array(entry.extend({ why: z.string().max(200).optional() })),
      board: z.enum(["main", "commander", "side", "maybe"]).optional().describe("Default main"), deck_id: z.string().optional(),
    }, guard((a) => {
      const d = deckOf(a.deck_id);
      const found = resolve([...a.cuts, ...a.adds].map((x) => x.name));
      const board = a.board ?? "main";
      const changes = [...a.cuts.map((x) => ({ x, sign: -1 })), ...a.adds.map((x) => ({ x, sign: 1 }))].map(({ x, sign }) => ({
        id: found.get(x.name)!.def.id, name: found.get(x.name)!.def.name, board, delta: sign * (x.qty ?? 1), ...(x.why ? { why: x.why } : {}),
      }));
      if (!changes.length) throw new UserError("There is nothing to change.");
      const after: Deck = { ...d, cards: applyDeckChanges(d.cards, changes, (id) => changes.find((c) => c.id === id)?.name ?? id) };
      propose(a.title, a.reason, { kind: "deckChanges", deckId: d.id, deckName: d.name, rev: d.rev, changes });
      return `Shown to the user as a suggestion for "${d.name}". If applied, the checks would be:\n${issuesText(after)}`;
    })),

    tool("propose_new_deck", "Suggest a complete new deck. It is checked first: if it isn't legal you get the problems back and must fix them, and the user sees nothing yet. To make a variant of an existing deck, use the same commander.", {
      name: z.string().min(1).max(100), format: z.enum(FORMATS).optional().describe("Default commander"), commanders: z.array(z.string()).max(2),
      cards: z.array(entry).min(1).describe("The main deck without the commander. Include all lands; give basics a qty."), notes: z.string().max(2000).describe("Game plan in a few sentences"), reason: z.string().max(500),
      max_price_usd: z.number().optional().describe("Set this when the user gave a budget for the whole deck"),
    }, guard((a) => {
      const found = resolve([...a.commanders, ...a.cards.map((c) => c.name)]);
      const merged = new Map<string, DeckCard & { name: string }>();
      const add = (name: string, qty: number, board: "main" | "commander") => {
        const c = found.get(name)!;
        const key = `${board}:${c.def.id}`;
        const same = merged.get(key);
        if (same) same.qty += qty;
        else merged.set(key, { id: c.def.id, name: c.def.name, qty, board });
      };
      a.commanders.forEach((n) => add(n, 1, "commander"));
      a.cards.forEach((c) => add(c.name, c.qty ?? 1, "main"));
      const cards = [...merged.values()];
      const format = a.format ?? "commander";
      const infos = sv.cards.getMany(cards.map((c) => c.id));
      const errors = validateCards(format, cards, infos).filter((i) => i.severity === "error");
      const usd = Math.round(cards.reduce((n, c) => n + (infos.get(c.id)?.usd ?? 0) * c.qty, 0) * 100) / 100;
      const total = cards.reduce((n, c) => n + c.qty, 0);
      const top = [...cards].sort((x, y) => (infos.get(y.id)?.usd ?? 0) - (infos.get(x.id)?.usd ?? 0)).slice(0, 8).map((c) => `${c.name} $${infos.get(c.id)?.usd ?? "?"}`).join(", ");
      if (a.max_price_usd !== undefined && usd > a.max_price_usd) errors.push({ severity: "error", text: `Costs $${usd}, over the $${a.max_price_usd} budget. Most expensive: ${top}` });
      if (errors.length) throw new UserError(`Not shown to the user yet. ${total} cards, $${usd}. Fix these and call again with the full list:\n${errors.map((e) => `- ${e.text}${e.cards ? `: ${e.cards.join(", ")}` : ""}`).join("\n")}`);
      propose(a.name, a.reason, { kind: "newDeck", name: a.name, format, cards, notes: a.notes, usd });
      return `Legal, ${total} cards, about $${usd}. Shown to the user as a suggestion.`;
    })),

    tool("propose_game_actions", `Suggest moves in the current game, done as one undoable step if the user applies them. The sequence is tested against the current position first and errors come back to you. Use card ids from get_game_state. Actions are objects with a "type". In Rules mode use: playLand{id,payLife?,face?} (payLife true pays life so a land such as Watery Grave enters untapped; default is tapped), cast{id,x?,kicked?,free?,face?,costIds?} (face picks the other half of a split, Adventure or double-faced card; costIds are cards sacrificed or discarded as a cost), activate{id,ability,x?,costIds?}, tapForMana{id,ability,option}, pass (resolve the top of the stack, or next step), answer{answer:{targets|ids|yes|options|name|top|bottom|graveyard}} for a pending choice, declareAttackers{attacks:{cardId:playerId}}, nextTurn. In Tabletop mode, or while a card is being resolved by hand, use: draw{n}, move{ids,to,position?,tapped?}, tap{ids,tapped}, shuffle, attach{id,to}, flip{id,face}, modify{id,power,toughness,keywords,untilEndOfTurn}, mana{color,delta}. Always allowed: life{player,delta}, counter{id,kind,delta}, playerCounter{player,kind,delta}, copy{id,n}. Finish resolving a card by hand with answer{answer:{}}.`, {
      title: z.string().max(80), reason: z.string().max(1000), actions: z.array(z.record(z.string(), z.unknown())).min(1).max(40),
      steps: z.array(z.string().max(200)).describe("One plain-language line per action, for the user"),
      force: z.boolean().optional().describe("Skip rules checks. Only when the user asked to bend the rules, or a card's effect needs table actions."),
    }, guard((a) => {
      const g = gameOf();
      const actions = a.actions.map((x) => actionSchema.parse(x)) as ActionInput[];
      sv.games.run(g.state, actions, a.force ?? false);
      propose(a.title, a.reason, { kind: "gameActions", gameId: g.id, rev: g.rev, actions, steps: a.steps, force: a.force ?? false });
      return "The sequence works from the current position. Shown to the user as a suggestion.";
    })),

    tool("propose_scenario", "Suggest a staged starting position for the open deck, so the user can practise a hand, combo or draw order. Cards not mentioned are shuffled randomly. Every card must be in the deck, in enough copies.", {
      name: z.string().min(1).max(100), notes: z.string().max(1000).describe("What to practise and the line to follow"), reason: z.string().max(500), deck_id: z.string().optional(),
      hand: z.array(z.string()).optional(), hand_size: z.number().int().min(0).max(20).optional().describe("Default 7"),
      top_of_library: z.array(z.string().nullable()).optional().describe("Next draws in order; null for a random card"), by_turn: z.array(z.object({ name: z.string(), turn: z.number().int().min(1) })).optional(),
      battlefield: z.array(z.string()).optional(), graveyard: z.array(z.string()).optional(), exile: z.array(z.string()).optional(),
      start_turn: z.number().int().min(0).max(50).optional().describe("0 (default) starts a normal game with a mulligan decision. Higher starts in main phase 1 of that turn."),
      mana: z.partialRecord(z.enum(["W", "U", "B", "R", "G", "C"]), z.number().int().min(0)).optional(),
    }, guard((a) => {
      const d = deckOf(a.deck_id);
      const all = [...(a.hand ?? []), ...(a.top_of_library ?? []).filter((x): x is string => !!x), ...(a.by_turn ?? []).map((b) => b.name), ...(a.battlefield ?? []), ...(a.graveyard ?? []), ...(a.exile ?? [])];
      if (!all.length) throw new UserError("Stage at least one card.");
      const found = resolve(all);
      const id = (n: string) => found.get(n)!.def.id;
      const scenario: ScenarioInput = scenarioSchema.parse({
        hand: (a.hand ?? []).map(id), handSize: a.hand_size ?? 7, top: (a.top_of_library ?? []).map((n) => (n ? id(n) : null)), byTurn: (a.by_turn ?? []).map((b) => ({ card: id(b.name), turn: b.turn })),
        battlefield: (a.battlefield ?? []).map(id), graveyard: (a.graveyard ?? []).map(id), exile: (a.exile ?? []).map(id), startTurn: a.start_turn ?? 0, mana: a.mana ?? {},
      });
      sv.scenarios.check(d.id, scenario);
      const line = (label: string, list: (string | null)[] | undefined) => (list?.length ? [`${label}: ${list.map((x) => x ?? "(random)").join(", ")}`] : []);
      const summary = [...line("Hand", a.hand), ...line("Next draws", a.top_of_library), ...line("By turn", a.by_turn?.map((b) => `${b.name} by turn ${b.turn}`)), ...line("Battlefield", a.battlefield), ...line("Graveyard", a.graveyard), ...line("Exile", a.exile), ...(a.start_turn ? [`Starts on turn ${a.start_turn}`] : [])];
      propose(a.name, a.reason, { kind: "scenario", deckId: d.id, deckName: d.name, rev: d.rev, name: a.name, notes: a.notes, scenario, summary });
      return "Possible with this deck. Shown to the user as a suggestion.";
    })),

    tool("propose_card_script", `Suggest automation for a card that Rules mode currently leaves to the user. Call get_card_script first and keep the parts that are right. The script is data only:
{"keywords":[],"spell":{"targets":[TARGET],"effects":[EFFECT]},"activated":[{"text","cost":{"mana":"{1}","tap":true,"sacSelf":true,"life":1,"sacrifice":{"filter":FILTER,"n":1}},"zone":"battlefield","targets":[],"effects":[],"sorcery":true}],"triggered":[{"text","event":"enters|dies|leaves|attacks|combatDamagePlayer|cast|draw|gainLife|sacrifice|discard|toGraveyard|leavesGraveyard|upkeep|drawStep|main1|combat|end","subject":"self|attached|selfOr|match|any","filter":FILTER,"targets":[],"effects":[]}],"statics":[{"kind":"pump","affects":FILTER|"self"|"attached","power":1,"toughness":1,"keywords":[],"text"}],"manual":["text still done by hand"]}
TARGET {"text":"target creature","kind":"permanent|player|opponent|any|spell|graveyard","filter":FILTER,"optional":true}. FILTER {"types":["creature"],"subtypes":["elf"],"controller":"you|opponent","other":true,"cmcMax":3,"powerMin":4,...}. AMOUNT is a number, "X", {"count":FILTER,"zone":"battlefield|graveyard|hand"}, {"playerCounters":"experience"} (counters you have) or {"stat":"power|toughness|cmc","of":REF} ("event" is the spell or card that triggered the ability). REF is "self", "event", "attached", "chosen", {"target":0} or {"all":FILTER}. WHO is "you", "opponents", "each" or {"target":0}.
EFFECT examples: {"op":"draw","who":"you","n":2}, {"op":"loseLife","who":"opponents","n":1}, {"op":"search","filter":FILTER,"n":1,"to":"battlefield","tapped":true}, {"op":"token","n":1,"token":{"name":"Goblin","power":1,"toughness":1,"colors":["R"],"types":"Token Creature — Goblin","keywords":["haste"]}} (for an X/X token leave out power and toughness and add "size":AMOUNT; afterwards "chosen" is the new tokens), {"op":"choose","title":"discard","filter":{},"zone":"hand","n":1,"then":[...]}, {"op":"may","text":"Draw a card?","effects":[...]}, {"op":"if","cond":{"count":FILTER,"zone":"battlefield","min":3},"then":[...]}, {"op":"returnToBattlefield","what":{"target":0}}, {"op":"counter","what":"self","kind":"+1/+1","n":1}, {"op":"playerCounter","who":"you","kind":"experience","n":1}, {"op":"exile","what":{"target":0},"until":true} (comes back when this permanent leaves the battlefield), {"op":"manual","text":"what the user must do"}. Also: discard, mill, scry, surveil, gainLife, damage, destroy, exile, bounce, sacrifice, sacrificeChoice, tap, untap, addMana, pump, fight, proliferate, lookTop, exileTop, extraTurn, win.
Only automate what these can express exactly. Use a manual effect for the rest rather than approximating.`, {
      name: z.string(), face: z.number().int().min(0).max(3).optional(), script: z.record(z.string(), z.unknown()), summary: z.string().max(500).describe("In plain words, what will now happen automatically and what is still by hand"), reason: z.string().max(500),
    }, guard((a) => {
      const c = resolve([a.name]).get(a.name)!;
      const face = a.face ?? 0;
      if (!c.def.faces[face]) throw new UserError("That card has no such face.");
      const script = { ...parseScript(a.script), source: "saved" as const };
      propose(`Automate ${c.def.faces[face]!.name}`, a.reason, { kind: "cardScript", key: `${c.def.id}:${face}`, name: c.def.faces[face]!.name, script, summary: a.summary });
      return "The script is valid. Shown to the user as a suggestion.";
    })),
  ];
}

export const TOOL_LABELS: Record<string, string> = {
  get_game_state: "Looking at the game", get_deck: "Reading the deck", list_decks: "Listing decks", compare_decks: "Comparing decks", search_cards: "Searching cards", get_card: "Reading cards",
  find_combos: "Finding combos", list_scenarios: "Listing scenarios", get_card_script: "Checking automation", propose_deck_changes: "Suggesting changes", propose_new_deck: "Building a deck",
  propose_game_actions: "Planning moves", propose_scenario: "Staging a scenario", propose_card_script: "Automating a card",
};

