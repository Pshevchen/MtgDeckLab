# MtgDeckLab

Build Magic: The Gathering decks and playtest them on your own, with Claude able to see the deck, hand and board.
Runs on your computer as a local web app.

## Start

```powershell
scripts\setup.ps1     # once: installs packages (needs Node 24 or newer)
scripts\dev.ps1       # starts the app and opens http://127.0.0.1:8100
```

The first time, the app offers to download the card data from Scryfall (about 37 MB). Ctrl+C in the window stops the app.

## What you can do

| Area | What it does |
|---|---|
| Decks | Import from Moxfield, Archidekt, Arena or MTGO (paste, .txt, .csv, .dek), or start empty. Search uses Scryfall-style syntax. Legality, curve, colours, roles and price update as you edit. |
| Variants | Decks with the same commander are grouped. Duplicate one as a variant, compare any two, and restore any earlier version from History. |
| Scenarios | Guarantee an opening hand, the order of the next draws, "this card by turn 4", or a whole board. Everything else stays random. |
| Combos | Finds known combos in a deck, and ones it is a card short of, then stages one as a scenario. |
| Rules mode | The game runs turns, priority, the stack, mana, targets, combat, state-based actions and commander rules. Illegal plays are stopped with a reason and a "Do it anyway" button. Triggered abilities resolve by themselves; untick "Resolve triggers automatically" above the stack to respond to your own triggers, as in the Thassa's Oracle combo. |
| Tabletop mode | Nothing is enforced. Drag, tap, draw and make tokens as at a table alone. You can switch modes during a game. |
| Tokens and counters | "Create token" (K) and "Counters" (C over a card) are above the table in both modes. Tokens your cards make are listed first, and counters can go on every matching token at once, or on a player (experience, energy, poison). |
| Mid-game swaps | Right-click a card and choose "Swap for another card", for this game only or in the saved deck too. |
| Claude | Answers questions about the open deck or game, and suggests swaps, moves, scenarios and whole decks. Nothing changes until you press Apply. |

Undo works everywhere in a game (Ctrl+Z), and games are saved as you play.

## How far the rules go

The structure of the game is enforced in code. Card text is different: about half of the 1,000 most played Commander cards are fully automatic,
another quarter partly, and the rest are marked **manual**. A manual card waits when it resolves, with buttons for its tokens, counters, life and draws, so you can apply its text by hand, or ask
Claude to propose the moves. Claude can also propose automation for a card, which is saved for later games once you apply it.

Known limits:

- The parser never guesses. Wording it doesn't fully understand stays manual, including most "instead" effects, copy effects and cards that react to opponents.
- Opponents are dummies. They have life and any permanents you give them, but no hand, library or turns. You choose their blocks.
- Creatures with `*` power or toughness start at 0 and don't die from it. Set their size with right-click → "Change power, toughness or keywords".
- Storm copies keep the original targets, and simultaneous triggers go on the stack in board order.
- Only permanents on the battlefield see events, so abilities that work from the graveyard (Bloodghast, Vivi's Persistence) are manual and don't prompt you.
- Alternative costs such as overload, convoke and delve are done by hand.

## Claude

Uses your existing Claude Code sign-in, so chats count toward your plan's usage limits. You can add an API key in Settings instead.
The sign-in route is for personal use; if you share the app, each person needs their own API key.

Claude gets only this app's tools: no files, shell, web or connectors. By default it can't see the order of your library;
a checkbox in the panel changes that. Everything except chat works without Claude.

## Your data

Everything is in `data/`: decks, games, chats, the card database, cached pictures and the API key if you add one. Back up `data/mdl.sqlite`.
The server only accepts connections from this computer. Going online happens for card data and pictures (Scryfall), combo searches when you
ask (card names are sent to Commander Spellbook), and Claude chats.

## Development

```powershell
scripts\dev.ps1 -Dev    # live reload on http://127.0.0.1:5180
npm run typecheck
npm test                # engine and server tests
npm run build; npm run e2e    # browser tests in Edge, on a copy of the card data
$env:MDL_LIVE=1; npx playwright test e2e/claude.spec.ts    # talks to the real Claude and uses your allowance
```

Card data and images come from Scryfall. Magic: The Gathering is property of Wizards of the Coast; this is an unofficial fan project for personal use.
