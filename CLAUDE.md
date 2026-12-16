# CLAUDE.md

Local MTG deck builder and solo playtester. npm workspaces, TypeScript everywhere. See README.md for features and commands.

## Commands

```powershell
npm run typecheck
npm test                                           # vitest: packages/engine, apps/server
npx vitest run packages/engine/test/rules.test.ts -t "commander"
npm run build; npm run e2e                         # Playwright with installed Edge; tests the built app, so build first
scripts\dev.ps1 -Dev                               # server :8100 + Vite :5180
```

The server runs `.ts` directly with Node's type stripping: imports need `.ts` extensions and only erasable syntax works (no enums or parameter properties).

## Layout

- `packages/engine` — pure game logic, no I/O. Shared by server and browser.
  - `apply.ts` is the only way a game changes: `applyAction(state, action, {force})` returns a new immer state. Undo depends on this.
  - `actions.ts` — zod schema for every action. UI clicks and Claude proposals go through the same schema.
  - `rules/core.ts` (moves, events → triggers), `resolve.ts` (effect interpreter, state-based actions, `settle` loop, answering choices), `play.ts` (options, costs, payment), `turn.ts` (steps, combat), `chars.ts` (derived characteristics).
  - Choices: an effect that needs input sets `s.pending` and returns "wait"; when answered, the **same effect runs again** with `r.answer`. So an effect must not change anything before it asks.
  - `cards/parser.ts` turns oracle text into a `FaceScript` (plain data). `builtin.ts` holds hand-written overrides. `schema.ts` validates saved and proposed scripts; keep it in step with `types.ts`.
  - `scenario.ts` — game setup and staged openings.
- `apps/server` — Fastify on 127.0.0.1, `node:sqlite`. `app.ts` has all routes; logic is in sibling modules. `UserError` messages are shown to the user.
  - `claude/agent.ts` runs the Agent SDK with built-in tools off; `claude/tools.ts` are its only tools; `claude/proposals.ts` applies accepted suggestions.
- `apps/web` — React. The open game lives in the zustand store so the table and Claude panel share it; all changes go through `features/table/useGame.ts`.

## Rules to keep

- "X" in a parsed effect is only filled in for spells, activated abilities, and a card's own cast/enters triggers. Anything else must say what X is or be `manual`.
- After a `token` effect, "it"/"they" means the new tokens (`chosen`), not the source.
- `settle` resolves triggered abilities on its own unless `state.autoResolve === false`. Engine tests that need to answer a trigger turn it off first.
- Anything that adds +1/+1 counters to a permanent must call `countersPut`, so "whenever +1/+1 counters are put on" triggers fire.
- `card.attachedTo` can be a permanent, a player (Curses) or a graveyard card (Animate Dead before its trigger). Use `onPermanent` when only the first will do. An Aura that enters without being cast gets `askHost`; one whose "enchant" line isn't understood gets `loose`, so it isn't put into the graveyard.
- "The exiled card" and "that creature" across two abilities use the `"linked"` ref. `linkUp` in the parser only allows it when exactly one ability can have made the link. `holds` is for "until ~ leaves the battlefield". Both are forgotten when the card changes zones.
- Amounts that don't depend on targets are worked out in one place, `evalAmount` (chars.ts). Add new kinds there, in `Amount`, the zod schema and `countOf`/`parseAmount`. Static abilities may only use `isSteady` ones.
- A 0/0 or `*` creature whose size isn't understood gets `unsized` and a by-hand prompt; it must never die from a size the app doesn't know.
- A trigger with several conditions becomes one entry per condition, marked `alt` so one event can't trigger it twice. `dies` is battlefield to graveyard; `toGraveyard` fires for every zone, dying included, and is narrowed by `from` and `owner`.
- When fixing a card, look in `data/mdl.sqlite` for everything that works the same way and fix the mechanic, not the card.
- **The parser never guesses.** A sentence is fully understood or the ability becomes `manual`. After changing it, read a sample of real cards' output, not just the coverage number.
- **Claude's tools never write to decks, games, scenarios or scripts.** They create proposals; only `ProposalStore.apply`, from the user's click, changes things, and it rejects stale revisions. A server test enforces this.
- Decks and games carry a `rev`; writes send the revision they were based on.
- Library order is hidden from Claude unless the user ticks the box (`describeGame(state, reveal)`).
- Rules mode blocks `TABLE_ACTIONS` unless forced or a manual card is resolving. Tabletop mode never fires triggers or state-based actions.
- React effects must not return a DOM call's result: newer browsers return Promises from scroll methods and React treats that as a cleanup.
- Scryfall: send the generic User-Agent in `cards.ts`, space out API calls, cache pictures.
