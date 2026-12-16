// Shared vocabulary of the engine. Everything here is plain JSON so a game can be saved, sent and replayed.

export type Color = "W" | "U" | "B" | "R" | "G";
export type ManaType = Color | "C";
export const COLORS: Color[] = ["W", "U", "B", "R", "G"];
export const MANA_TYPES: ManaType[] = ["W", "U", "B", "R", "G", "C"];
export type Pool = Record<ManaType, number>;

// ---------------------------------------------------------------- cards

export interface CardFace {
  name: string;
  manaCost: string;
  typeLine: string;
  oracleText: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  colors: Color[];
}

export interface CardDef {
  /** Scryfall oracle id, or "custom:..." for tokens made up on the fly. */
  id: string;
  name: string;
  layout: string;
  faces: CardFace[];
  cmc: number;
  colors: Color[];
  colorIdentity: Color[];
  keywords: string[];
  producedMana: string[];
  /** Scryfall printing id used for the picture; empty for custom tokens. */
  imageId: string;
  /** True when the back of the physical card is another face (transform, modal DFC). */
  twoSided: boolean;
  isToken?: boolean;
}

// ---------------------------------------------------------------- card scripts (data, never code)

export interface Filter {
  /** Any of these card types. "permanent" matches anything that can be on the battlefield. */
  types?: string[];
  notTypes?: string[];
  subtypes?: string[];
  notSubtypes?: string[];
  supertypes?: string[];
  notSupertypes?: string[];
  colors?: Color[];
  notColors?: Color[];
  colorless?: boolean;
  controller?: "you" | "opponent";
  /** Excludes the source of the ability. */
  other?: boolean;
  token?: boolean;
  tapped?: boolean;
  attacking?: boolean;
  cmcMax?: number;
  cmcMin?: number;
  powerMax?: number;
  powerMin?: number;
  toughnessMax?: number;
  keyword?: string;
  notKeyword?: string;
  name?: string;
  /** Shares the creature type chosen for the source ("of the chosen type"). */
  chosenType?: boolean;
  /** Your commander. */
  commander?: boolean;
  /** At least one of these must also match ("artifact or Goblin"). */
  anyOf?: Filter[];
}

/** Something an effect acts on. Targets refer to choices made when the spell or ability was put on the stack. */
/** "linked": cards this permanent exiled or put onto the battlefield with an effect marked `link`. */
export type Ref = "self" | "event" | "attached" | "chosen" | "linked" | { target: number } | { all: Filter };

/** "graveyard" and "hand" are the controller's own. */
export type CountZone = "battlefield" | "graveyard" | "graveyards" | "opponentGraveyards" | "hand";

export type Amount =
  | number
  | "X"
  | { count: Filter; zone: CountZone; times?: number }
  | { stat: "power" | "toughness" | "cmc"; of: Ref }
  | { counters: string; of: Ref }
  | { greatest: "power" | "toughness" | "cmc"; among: Filter }
  | { devotion: Color }
  /** Counters the ability's controller has, such as experience. */
  | { playerCounters: string }
  /** "... plus ...", "each A and each B", "twice ...". */
  | { sum: Amount[]; times?: number }
  | { colorsAmong: Filter }
  /** Basic land types among lands you control. */
  | { domain: true }
  /** Card types among the cards there (Tarmogoyf). */
  | { cardTypes: "graveyard" | "graveyards" | "opponentGraveyards" }
  | { life: true }
  /** Attached to the source. */
  | { attachments: Filter }
  /** Mana spent to cast the card that is entering. */
  | { manaSpent: true };

export type Who = "you" | "opponents" | "each" | { target: number } | { controllerOf: Ref };

export type Condition =
  | { devotionAtLeastLibrary: Color }
  | { librarySizeMax: number }
  | { handSizeMax: number }
  | { count: Filter; zone: "battlefield" | "graveyard"; min: number }
  | { lifeMin: number }
  | { kicked: true }
  /** "If an opponent controls more lands than you". */
  | { opponentMore: Filter }
  /** "If it had counters on it", for a trigger about a card leaving. */
  | { eventHadCounters: true }
  /** "If that card's mana value is less than or equal to ...". */
  | { amount: Amount; atMost: Amount };

export interface TokenSpec {
  name: string;
  power?: number;
  toughness?: number;
  colors: Color[];
  types: string;
  keywords: string[];
  /** Rules text for predefined tokens such as Treasure. */
  text?: string;
}

export type Effect =
  | { op: "draw"; who: Who; n: Amount }
  | { op: "discard"; who: Who; n: Amount; random?: boolean; hand?: boolean }
  | { op: "mill"; who: Who; n: Amount }
  | { op: "scry"; n: Amount }
  | { op: "surveil"; n: Amount }
  | { op: "gainLife"; who: Who; n: Amount }
  | { op: "loseLife"; who: Who; n: Amount }
  | { op: "damage"; to: Ref | "opponents" | "you" | "each"; n: Amount }
  | { op: "destroy"; what: Ref }
  /** `until`: only until the source leaves the battlefield. `link`: the source remembers the cards as "linked". */
  | { op: "exile"; what: Ref; until?: boolean; link?: boolean }
  | { op: "bounce"; what: Ref }
  | { op: "putOnLibrary"; what: Ref; position: "top" | "bottom" }
  /** You can only sacrifice your own permanents, unless `byController`: "that creature's controller sacrifices it". */
  | { op: "sacrifice"; what: Ref; byController?: boolean }
  | { op: "sacrificeChoice"; filter: Filter; n: Amount }
  | { op: "tap"; what: Ref }
  | { op: "untap"; what: Ref }
  | {
      op: "search";
      filter: Filter;
      n: Amount;
      to: "hand" | "battlefield" | "top" | "graveyard" | "exile";
      tapped?: boolean;
    }
  | { op: "addMana"; options: ManaType[][]; n?: Amount; identity?: boolean }
  /** The new tokens become "chosen". `size` sets power and toughness for X/X tokens. */
  | { op: "token"; n: Amount; token: TokenSpec; size?: Amount; tapped?: boolean; who?: Who }
  | { op: "counter"; what: Ref; kind: string; n: Amount }
  /** "You get an experience counter." */
  | { op: "playerCounter"; who: Who; kind: string; n: Amount }
  | { op: "pump"; what: Ref; power: Amount; toughness: Amount; keywords: string[]; negative?: boolean }
  | { op: "counterSpell"; target: number }
  /** Under your control, or its owner's with `owner`. `attach`: the source becomes an Aura attached to it (Animate Dead). */
  | { op: "returnToBattlefield"; what: Ref; tapped?: boolean; owner?: boolean; attach?: boolean; link?: boolean }
  | { op: "exileTop"; who: Who; n: Amount }
  | { op: "nameCard" }
  | { op: "revealUntilNamed"; rest: "exile" | "graveyard" }
  | {
      op: "lookTop";
      n: Amount;
      take: number;
      filter?: Filter;
      to: "hand" | "battlefield" | "top";
      rest: "bottom" | "graveyard";
      optional?: boolean;
    }
  | { op: "shuffle" }
  | { op: "exileGraveyard"; who: Who }
  /** Pick cards (not targets), then run `then` with them as "chosen". */
  | { op: "choose"; title: string; filter: Filter; zone: "battlefield" | "hand" | "graveyard"; n: Amount; upTo?: boolean; then: Effect[] }
  | { op: "extraLand"; n: number }
  /** Each opponent loses n life and you gain the total. */
  | { op: "drain"; n: Amount }
  /** "You may pay/discard/sacrifice ... If you do, ..." */
  | { op: "mayCost"; text: string; cost: CostSpec; effects: Effect[] }
  | { op: "reorderTop"; n: Amount }
  | { op: "putBack"; n: Amount }
  | { op: "attach"; target: number }
  | { op: "fight"; a: Ref; b: Ref }
  | { op: "proliferate" }
  | { op: "extraTurn" }
  | { op: "cascade" }
  | { op: "storm" }
  | { op: "win" }
  | { op: "lose"; who: Who }
  | { op: "if"; cond: Condition; then: Effect[]; else?: Effect[] }
  | { op: "may"; text: string; effects: Effect[] }
  | { op: "manual"; text: string };

export interface TargetSpec {
  text: string;
  kind: "permanent" | "player" | "opponent" | "any" | "spell" | "graveyard";
  filter?: Filter;
  /** "Up to" targets may be skipped. */
  optional?: boolean;
}

export interface CostSpec {
  mana: string;
  tap?: boolean;
  untap?: boolean;
  sacSelf?: boolean;
  exileSelf?: boolean;
  discardSelf?: boolean;
  life?: number;
  loyalty?: number | "-X";
  discard?: number;
  sacrifice?: { filter: Filter; n: number };
  tapOthers?: { filter: Filter; n: number };
  removeCounters?: { kind: string; n: number };
  /** Part of the cost the parser did not understand; you pay it by hand. */
  manual?: string;
}

export interface Mode {
  text: string;
  targets: TargetSpec[];
  effects: Effect[];
}

export interface ModeChoice {
  min: number;
  max: number;
  options: Mode[];
}

export interface SpellScript {
  targets: TargetSpec[];
  effects: Effect[];
  modes?: ModeChoice;
}

export interface ActivatedAbility {
  text: string;
  cost: CostSpec;
  targets: TargetSpec[];
  effects: Effect[];
  modes?: ModeChoice;
  isMana?: boolean;
  sorcery?: boolean;
  oncePerTurn?: boolean;
  /** "Activate only if ..." */
  condition?: Condition;
  zone: "battlefield" | "hand" | "graveyard";
}

export const TRIGGER_EVENTS = [
  "enters", "dies", "leaves", "attacks", "combatDamagePlayer", "cast", "draw", "gainLife", "sacrifice", "discard",
  "upkeep", "drawStep", "main1", "combat", "end", "chapter", "youAttack", "plusCounters",
  // A card going to a graveyard from any zone (dying included), and one leaving it.
  "toGraveyard", "leavesGraveyard",
] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS)[number];

export interface TriggeredAbility {
  text: string;
  event: TriggerEvent;
  /** "self": only this card. "selfOr": this card or a match of `filter`. "attached": what this is attached to. "linked": a card this remembers. "any": no card condition. */
  subject: "self" | "attached" | "linked" | "selfOr" | "match" | "any";
  filter?: Filter;
  chapters?: number[];
  /** For "toGraveyard": where the card has to come from. */
  from?: "library" | "notBattlefield";
  /** Whose graveyard: "put into your graveyard". */
  owner?: "you" | "opponent";
  /** One of several conditions of the same ability ("A, or B"): one event never triggers it twice. */
  alt?: boolean;
  /** "One or more ...": triggers once however many cards are involved. */
  batch?: boolean;
  optional?: boolean;
  oncePerTurn?: boolean;
  targets: TargetSpec[];
  effects: Effect[];
  modes?: ModeChoice;
}

export type StaticAbility =
  | {
      kind: "pump";
      affects: Filter | "attached" | "self";
      power: Amount;
      toughness: Amount;
      keywords: string[];
      text: string;
    }
  /** "~'s power and toughness are each equal to ...". Works in every zone. */
  | { kind: "setPT"; power?: Amount; toughness?: Amount; text: string }
  | { kind: "costReduction"; filter: Filter; n: number; text: string }
  | { kind: "selfReduction"; per: Filter; zone: Exclude<CountZone, "hand">; n: number; text: string }
  | { kind: "extraLand"; n: number; text: string }
  | { kind: "noMaxHand"; text: string }
  | { kind: "noUntap"; affects?: "attached"; text: string }
  | { kind: "doubleTokens"; text: string }
  /** "Each other Angel you control enters with an additional +1/+1 counter on it for each Angel you already control." */
  | { kind: "othersEnterWith"; affects: Filter; counter: string; n: Amount; text: string };

export type EntersTapped =
  | "always"
  | { unlessCount: Filter; min?: number; max?: number }
  | { unlessOpponents: number }
  | { unlessLife: number }
  | { unlessHand: Filter };

export interface FaceScript {
  source: "parsed" | "builtin" | "saved";
  keywords: string[];
  spell?: SpellScript;
  activated: ActivatedAbility[];
  triggered: TriggeredAbility[];
  statics: StaticAbility[];
  entersTapped?: EntersTapped;
  /** `kicked`: only if it was kicked. */
  entersCounters?: { kind: string; n: Amount; kicked?: boolean }[];
  flashback?: string;
  kicker?: string;
  enchant?: TargetSpec;
  additionalCost?: CostSpec;
  /** "As this enters, choose a creature type." */
  chooseType?: boolean;
  /** "If you control a commander, you may cast this spell without paying its mana cost." */
  freeWithCommander?: boolean;
  /** Lines the app understands but that need no action from it. */
  noted: string[];
  /** Lines the app does not automate: you (or Claude) must apply them. */
  manual: string[];
}

// ---------------------------------------------------------------- game state

export type Zone = "library" | "hand" | "battlefield" | "graveyard" | "exile" | "command" | "stack";
export const PLAYER_ZONES = ["library", "hand", "graveyard", "exile", "command"] as const;
export type PlayerZone = (typeof PLAYER_ZONES)[number];

export interface StatMod {
  power: number;
  toughness: number;
  keywords: string[];
  untilEndOfTurn: boolean;
}

export interface Card {
  id: string;
  def: string;
  owner: string;
  controller: string;
  zone: Zone;
  face: number;
  faceDown: boolean;
  tapped: boolean;
  /** Came under your control since your last untap step. */
  sick: boolean;
  isCommander: boolean;
  isToken: boolean;
  counters: Record<string, number>;
  damage: number;
  deathtouched: boolean;
  mods: StatMod[];
  /** Usually a permanent. Auras can also be on a player, or (Animate Dead) on a card in a graveyard. */
  attachedTo: string | null;
  /** A 0/0 whose real size the app can't work out. It doesn't die until it has been given one. */
  unsized?: boolean;
  /** An Aura that entered without being cast: you still have to choose what it enchants. */
  askHost?: boolean;
  /** An Aura the app can't attach by itself. It stays until you attach it, instead of going to the graveyard. */
  loose?: boolean;
  /** Not printed as an Aura, but became one (Necromancy). */
  aura?: boolean;
  /** Cards this put somewhere and refers back to. Forgotten when they move again. */
  linked?: string[];
  /** Cards exiled until this leaves the battlefield. */
  holds?: string[];
  attacking: string | null;
  blocking: string | null;
  /** Was blocked this combat, even if the blocker is gone. */
  blocked: boolean;
  /** Times cast from the command zone. */
  casts: number;
  usedAbilities: string[];
  note: string;
  /** Exiled by its Adventure: the creature half may be cast from exile. */
  onAdventure?: boolean;
  chosenType?: string;
  askType?: boolean;
  /** Stats when it last left the battlefield, for effects that look back. */
  last?: { power: number; toughness: number; cmc: number; counters?: Record<string, number> };
  /** A commander that just changed zones and may go to the command zone. */
  askCommand?: boolean;
}

export interface Player {
  id: string;
  name: string;
  isDummy: boolean;
  life: number;
  counters: Record<string, number>;
  commanderDamage: Record<string, number>;
  zones: Record<PlayerZone, string[]>;
  lost: boolean;
}

export interface StackItem {
  id: string;
  kind: "spell" | "activated" | "triggered";
  cardId: string;
  def: string;
  face: number;
  name: string;
  text: string;
  controller: string;
  targetSpecs: TargetSpec[];
  targets: (string | null)[];
  effects: Effect[];
  modes?: ModeChoice;
  x: number;
  kicked: boolean;
  /** Mana spent to cast it. */
  spent?: number;
  eventCard: string | null;
  /** What the source was linked to when it left. */
  linked?: string[];
  /** Triggered abilities still waiting for modes or targets. */
  unannounced?: boolean;
  optional?: boolean;
  isCopy?: boolean;
  exileOnResolve?: boolean;
  /** The card that caused a trigger had counters on it at that moment. */
  eventHadCounters?: boolean;
}

export type Pending =
  | { kind: "cards"; title: string; from: string[]; min: number; max: number }
  | { kind: "arrange"; title: string; cards: string[]; allow: ("top" | "bottom" | "graveyard")[] }
  | { kind: "yesno"; title: string }
  | { kind: "option"; title: string; options: string[]; min: number; max: number }
  | { kind: "name"; title: string }
  | { kind: "targets"; title: string; stackId: string; specs: TargetSpec[] }
  | { kind: "modes"; title: string; stackId: string; options: string[]; min: number; max: number }
  | { kind: "manual"; title: string; text: string; cardId: string }
  | { kind: "commander"; title: string; cardId: string }
  | { kind: "creatureType"; title: string; cardId: string }
  | { kind: "host"; title: string; cardId: string; from: string[]; min: number; max: number }
  | { kind: "legend"; title: string; from: string[]; min: number; max: number }
  | { kind: "handSize"; title: string; from: string[]; min: number; max: number };

export interface Answer {
  ids?: string[];
  yes?: boolean;
  options?: number[];
  name?: string;
  top?: string[];
  bottom?: string[];
  graveyard?: string[];
  targets?: (string | null)[];
}

export interface Resolution {
  item: StackItem;
  effects: Effect[];
  chosen: string[];
  named: string | null;
  answer: Answer | null;
}

export const STEPS = [
  "untap", "upkeep", "draw", "main1", "combat", "attackers", "blockers", "damage", "endCombat", "main2", "end", "cleanup",
] as const;
export type Step = (typeof STEPS)[number];
export const STEP_LABELS: Record<Step, string> = {
  untap: "Untap",
  upkeep: "Upkeep",
  draw: "Draw",
  main1: "Main 1",
  combat: "Combat",
  attackers: "Attack",
  blockers: "Block",
  damage: "Damage",
  endCombat: "End combat",
  main2: "Main 2",
  end: "End",
  cleanup: "Cleanup",
};

export interface LogEntry {
  turn: number;
  text: string;
  kind: "info" | "warn" | "turn" | "result";
}

export type GameMode = "rules" | "tabletop";

export interface GameState {
  version: 1;
  format: string;
  mode: GameMode;
  seed: number;
  rng: number;
  nextId: number;
  turn: number;
  step: Step;
  /** "mulligan" until the opening hand is kept. */
  phase: "mulligan" | "playing" | "over";
  mulligans: number;
  drawOnFirstTurn: boolean;
  players: Player[];
  cards: Record<string, Card>;
  battlefield: string[];
  stack: StackItem[];
  defs: Record<string, CardDef>;
  /** Saved card scripts, keyed `${defId}:${face}`. They override the parser. */
  scripts: Record<string, FaceScript>;
  pool: Pool;
  landsPlayed: number;
  spellsCast: number;
  extraTurns: number;
  /** Triggered abilities waiting to be put on the stack. */
  triggers: StackItem[];
  resolution: Resolution | null;
  pending: Pending | null;
  /** Triggered abilities resolve by themselves unless this is false. */
  autoResolve?: boolean;
  drewFromEmpty: boolean;
  result: string | null;
  log: LogEntry[];
}

export const YOU = "p0";

/** An action the rules (or the current position) do not allow. The message is shown to the user. */
export class RuleError extends Error {}
