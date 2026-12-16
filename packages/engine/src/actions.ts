// Every change to a game is one of these actions. The same schema validates clicks in the UI and proposals from Claude.

import { z } from "zod";

const id = z.string().min(1).max(60);
const ids = z.array(id).max(400);
const zone = z.enum(["library", "hand", "battlefield", "graveyard", "exile", "command", "stack"]);
const playerId = z.string().regex(/^p\d$/);
const delta = z.number().int().min(-100000).max(100000);
const color = z.enum(["W", "U", "B", "R", "G", "C"]);

export const cardDefSchema = z.object({
  id: z.string().min(1).max(400),
  name: z.string().min(1).max(200),
  layout: z.string().max(40),
  faces: z.array(z.object({
    name: z.string().max(200),
    manaCost: z.string().max(100),
    typeLine: z.string().max(200),
    oracleText: z.string().max(4000),
    power: z.string().max(10).optional(),
    toughness: z.string().max(10).optional(),
    loyalty: z.string().max(10).optional(),
    colors: z.array(z.enum(["W", "U", "B", "R", "G"])),
  })).min(1).max(6),
  cmc: z.number(),
  colors: z.array(z.enum(["W", "U", "B", "R", "G"])),
  colorIdentity: z.array(z.enum(["W", "U", "B", "R", "G"])),
  keywords: z.array(z.string()),
  producedMana: z.array(z.string()),
  imageId: z.string().max(60),
  twoSided: z.boolean(),
  isToken: z.boolean().optional(),
});

const answerSchema = z.object({
  ids: ids.optional(),
  yes: z.boolean().optional(),
  options: z.array(z.number().int().min(0)).optional(),
  name: z.string().max(200).optional(),
  top: ids.optional(),
  bottom: ids.optional(),
  graveyard: ids.optional(),
  targets: z.array(id.nullable()).optional(),
});

export const actionSchema = z.discriminatedUnion("type", [
  // ---- opening hand
  z.object({ type: z.literal("mulligan") }),
  z.object({ type: z.literal("keep"), bottom: ids.default([]) }),

  // ---- rules play
  z.object({ type: z.literal("playLand"), id, face: z.number().int().default(0), payLife: z.boolean().default(false) }),
  z.object({ type: z.literal("cast"), id, face: z.number().int().default(0), x: z.number().int().min(0).default(0), kicked: z.boolean().default(false), free: z.boolean().default(false), costIds: ids.default([]) }),
  z.object({ type: z.literal("activate"), id, ability: z.number().int().min(0), x: z.number().int().min(0).default(0), costIds: ids.default([]) }),
  z.object({ type: z.literal("tapForMana"), id, ability: z.number().int().min(0), option: z.number().int().min(0).default(0), costIds: ids.default([]) }),
  z.object({ type: z.literal("pass") }).describe("Resolve the top of the stack, or move to the next step when the stack is empty."),
  z.object({ type: z.literal("answer"), answer: answerSchema }).describe("Answer the pending choice."),
  z.object({ type: z.literal("declareAttackers"), attacks: z.record(id, id) }),
  z.object({ type: z.literal("declareBlockers"), blocks: z.record(id, id) }),
  z.object({ type: z.literal("nextTurn") }),

  // ---- table actions (always available in tabletop mode)
  z.object({ type: z.literal("draw"), n: z.number().int().min(1).max(200).default(1) }),
  z.object({
    type: z.literal("move"), ids: ids.min(1), to: zone, player: playerId.optional(), position: z.union([z.literal("top"), z.literal("bottom"), z.number().int().min(0)]).optional(),
    tapped: z.boolean().optional(), faceDown: z.boolean().optional(), face: z.number().int().min(0).max(5).optional(),
  }),
  z.object({ type: z.literal("tap"), ids, tapped: z.boolean() }),
  z.object({ type: z.literal("untapAll") }),
  z.object({ type: z.literal("shuffle") }),
  z.object({ type: z.literal("arrange"), top: ids.default([]), bottom: ids.default([]), graveyard: ids.default([]) }).describe("Put cards you looked at back on the library."),
  z.object({ type: z.literal("attach"), id, to: id.nullable() }),
  z.object({ type: z.literal("flip"), id, face: z.number().int().min(0).max(5) }),
  z.object({ type: z.literal("faceDown"), id, faceDown: z.boolean() }),
  z.object({ type: z.literal("control"), id, player: playerId }),
  z.object({ type: z.literal("mana"), color, delta }),
  z.object({ type: z.literal("emptyMana") }),
  z.object({ type: z.literal("resolveCard"), id }).describe("Tabletop: finish a spell on the stack."),
  z.object({ type: z.literal("modify"), id, power: delta, toughness: delta, keywords: z.array(z.string().max(40)).default([]), untilEndOfTurn: z.boolean() }),
  z.object({ type: z.literal("clearModifiers"), id }),

  // ---- bookkeeping (allowed in both modes)
  z.object({ type: z.literal("life"), player: playerId, delta }),
  z.object({ type: z.literal("playerCounter"), player: playerId, kind: z.string().min(1).max(40), delta }),
  z.object({ type: z.literal("commanderDamage"), player: playerId, commander: id, delta }),
  z.object({ type: z.literal("counter"), id, kind: z.string().min(1).max(40), delta }),
  z.object({ type: z.literal("note"), id, text: z.string().max(200) }),
  z.object({ type: z.literal("createToken"), def: cardDefSchema, n: z.number().int().min(1).max(100).default(1), player: playerId.default("p0"), tapped: z.boolean().default(false) }),
  z.object({ type: z.literal("copy"), id, n: z.number().int().min(1).max(100).default(1) }),
  z.object({ type: z.literal("addCard"), def: cardDefSchema, zone, player: playerId.default("p0") }),
  z.object({ type: z.literal("removeCard"), id }),
  z.object({ type: z.literal("replaceCard"), id, def: cardDefSchema }),
  z.object({ type: z.literal("roll"), sides: z.number().int().min(2).max(1000) }),
  z.object({ type: z.literal("reorder"), id, before: id.nullable() }),
  z.object({ type: z.literal("setMode"), mode: z.enum(["rules", "tabletop"]) }),
  z.object({ type: z.literal("autoResolve"), on: z.boolean() }).describe("Whether triggered abilities resolve by themselves."),
  z.object({ type: z.literal("renamePlayer"), player: playerId, name: z.string().min(1).max(40) }),
]);

export type Action = z.infer<typeof actionSchema>;
export type ActionInput = z.input<typeof actionSchema>;
export type ActionType = Action["type"];

/** Table actions that rules mode blocks unless you choose "Do it anyway" or are resolving a card by hand. */
export const TABLE_ACTIONS: ActionType[] = [
  "draw", "move", "tap", "untapAll", "shuffle", "arrange", "attach", "flip", "faceDown", "control", "mana", "emptyMana", "resolveCard", "modify", "clearModifiers",
];
