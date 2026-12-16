// Hand-written scripts for well-known cards whose wording the parser cannot (and should not) guess.
// Keyed by face name. Only the listed parts are replaced; everything else still comes from the parser.

import type { Effect, FaceScript, Filter, ManaType, TargetSpec } from "../types.ts";

const creature: TargetSpec = { text: "target creature", kind: "permanent", filter: { types: ["creature"] } };
const spell = (effects: Effect[], targets: TargetSpec[] = []): Partial<FaceScript> => ({ spell: { targets, effects }, manual: [] });
const any: ManaType[][] = [["W"], ["U"], ["B"], ["R"], ["G"]];
const basicLand: Filter = { types: ["land"], supertypes: ["basic"] };

export const BUILTIN: Record<string, Partial<FaceScript>> = {
  // Removal where the order of the parts matters.
  "Swords to Plowshares": spell(
    [{ op: "gainLife", who: { controllerOf: { target: 0 } }, n: { stat: "power", of: { target: 0 } } }, { op: "exile", what: { target: 0 } }],
    [creature],
  ),
  // Dummy opponents have no library, so only the exile matters.
  "Path to Exile": spell([{ op: "exile", what: { target: 0 } }], [creature]),

  // Combo staples.
  "Thassa's Oracle": {
    triggered: [{
      text: "When Thassa's Oracle enters, look at the top X cards of your library, where X is your devotion to blue. Put up to one of them on top of your library and the rest on the bottom in a random order. If X is greater than or equal to the number of cards in your library, you win the game.",
      event: "enters", subject: "self", targets: [],
      effects: [
        { op: "if", cond: { devotionAtLeastLibrary: "U" }, then: [{ op: "win" }], else: [{ op: "lookTop", n: { devotion: "U" }, take: 1, to: "top", rest: "bottom", optional: true }] },
      ],
    }],
    manual: [],
  },
  "Demonic Consultation": spell([{ op: "nameCard" }, { op: "exileTop", who: "you", n: 6 }, { op: "revealUntilNamed", rest: "exile" }]),
  "Tainted Pact": spell([{ op: "manual", text: "Exile the top card of your library. You may put that card into your hand unless it has the same name as another card exiled this way. Repeat this process until you put a card into your hand or you exile two cards with the same name." }]),

  // Draw and selection.
  Brainstorm: spell([{ op: "draw", who: "you", n: 3 }, { op: "putBack", n: 2 }]),
  Ponder: spell([{ op: "reorderTop", n: 3 }, { op: "may", text: "Shuffle your library?", effects: [{ op: "shuffle" }] }, { op: "draw", who: "you", n: 1 }]),
  "Sensei's Divining Top": {
    activated: [
      { text: "{1}: Look at the top three cards of your library, then put them back in any order.", cost: { mana: "{1}" }, zone: "battlefield", targets: [], effects: [{ op: "reorderTop", n: 3 }] },
      { text: "{T}: Draw a card, then put Sensei's Divining Top on top of its owner's library.", cost: { mana: "", tap: true }, zone: "battlefield", targets: [], effects: [{ op: "draw", who: "you", n: 1 }, { op: "putOnLibrary", what: "self", position: "top" }] },
    ],
    manual: [],
  },

  // Commanders.
  "Meren of Clan Nel Toth": {
    triggered: [
      { text: "Whenever another creature you control dies, you get an experience counter.", event: "dies", subject: "match", filter: { types: ["creature"], controller: "you", other: true }, targets: [], effects: [{ op: "playerCounter", who: "you", kind: "experience", n: 1 }] },
      {
        text: "At the beginning of your end step, choose target creature card in your graveyard. If that card's mana value is less than or equal to the number of experience counters you have, return it to the battlefield. Otherwise, put it into your hand.",
        event: "end", subject: "any",
        targets: [{ text: "target creature card in your graveyard", kind: "graveyard", filter: { types: ["creature"], controller: "you" } }],
        effects: [{
          op: "if", cond: { amount: { stat: "cmc", of: { target: 0 } }, atMost: { playerCounters: "experience" } },
          then: [{ op: "returnToBattlefield", what: { target: 0 } }], else: [{ op: "bounce", what: { target: 0 } }],
        }],
      },
    ],
    manual: [],
  },

  // Mana. Dummy opponents are assumed to have lands of every colour.
  "Exotic Orchard": {
    activated: [{ text: "{T}: Add one mana of any color that a land an opponent controls could produce. (Dummy opponents: assumed to be any color.)", cost: { mana: "", tap: true }, zone: "battlefield", targets: [], effects: [{ op: "addMana", options: any }], isMana: true }],
    manual: [],
  },
  "Fellwar Stone": {
    activated: [{ text: "{T}: Add one mana of any color that a land an opponent controls could produce. (Dummy opponents: assumed to be any color.)", cost: { mana: "", tap: true }, zone: "battlefield", targets: [], effects: [{ op: "addMana", options: any }], isMana: true }],
    manual: [],
  },
  "Solemn Simulacrum": {
    triggered: [
      { text: "When Solemn Simulacrum enters, you may search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.", event: "enters", subject: "self", targets: [], effects: [{ op: "may", text: "Search for a basic land?", effects: [{ op: "search", filter: basicLand, n: 1, to: "battlefield", tapped: true }] }] },
      { text: "When Solemn Simulacrum dies, you may draw a card.", event: "dies", subject: "self", targets: [], effects: [{ op: "may", text: "Draw a card?", effects: [{ op: "draw", who: "you", n: 1 }] }] },
    ],
    manual: [],
  },
};
