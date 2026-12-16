// Validation for card scripts proposed by Claude or saved to disk. Scripts are data: there is nothing here to execute.

import { z } from "zod";
import type { Amount, Effect, FaceScript, Filter, Ref } from "../types.ts";
import { TRIGGER_EVENTS } from "../types.ts";

const color = z.enum(["W", "U", "B", "R", "G"]);
const mana = z.enum(["W", "U", "B", "R", "G", "C"]);
const word = z.string().min(1).max(60);
const words = z.array(word).max(12);
const text = z.string().max(2000);

export const filterSchema: z.ZodType<Filter> = z.lazy(() =>
  z.strictObject({
    types: words.optional(), notTypes: words.optional(), subtypes: words.optional(), notSubtypes: words.optional(), supertypes: words.optional(), notSupertypes: words.optional(),
    colors: z.array(color).optional(), notColors: z.array(color).optional(), colorless: z.boolean().optional(),
    controller: z.enum(["you", "opponent"]).optional(), other: z.boolean().optional(), token: z.boolean().optional(), tapped: z.boolean().optional(),
    attacking: z.boolean().optional(), cmcMax: z.number().optional(), cmcMin: z.number().optional(), powerMax: z.number().optional(), powerMin: z.number().optional(),
    toughnessMax: z.number().optional(), keyword: word.optional(), notKeyword: word.optional(), name: z.string().max(200).optional(), chosenType: z.boolean().optional(), commander: z.boolean().optional(), anyOf: z.array(filterSchema).max(6).optional(),
  }),
) as z.ZodType<Filter>;

const ref: z.ZodType<Ref> = z.union([
  z.enum(["self", "event", "attached", "chosen", "linked"]), z.strictObject({ target: z.number().int().min(0).max(9) }), z.strictObject({ all: filterSchema }),
]);

const amount: z.ZodType<Amount> = z.lazy(() => z.union([
  z.strictObject({ sum: z.array(amount).min(1).max(6), times: z.number().optional() }), z.strictObject({ colorsAmong: filterSchema }), z.strictObject({ domain: z.literal(true) }),
  z.strictObject({ cardTypes: z.enum(["graveyard", "graveyards", "opponentGraveyards"]) }), z.strictObject({ life: z.literal(true) }), z.strictObject({ attachments: filterSchema }), z.strictObject({ manaSpent: z.literal(true) }),
  z.number().int().min(-99).max(999), z.literal("X"),
  z.strictObject({ count: filterSchema, zone: z.enum(["battlefield", "graveyard", "graveyards", "opponentGraveyards", "hand"]), times: z.number().optional() }),
  z.strictObject({ stat: z.enum(["power", "toughness", "cmc"]), of: ref }), z.strictObject({ counters: word, of: ref }), z.strictObject({ devotion: color }), z.strictObject({ playerCounters: word }),
  z.strictObject({ greatest: z.enum(["power", "toughness", "cmc"]), among: filterSchema }),
])) as z.ZodType<Amount>;

const who = z.union([z.enum(["you", "opponents", "each"]), z.strictObject({ target: z.number().int().min(0).max(9) }), z.strictObject({ controllerOf: ref })]);

const token = z.strictObject({
  name: z.string().min(1).max(80), power: z.number().int().optional(), toughness: z.number().int().optional(), colors: z.array(color),
  types: z.string().min(1).max(120), keywords: words, text: text.optional(),
});

const condition = z.union([
  z.strictObject({ devotionAtLeastLibrary: color }), z.strictObject({ librarySizeMax: z.number() }), z.strictObject({ handSizeMax: z.number() }),
  z.strictObject({ count: filterSchema, zone: z.enum(["battlefield", "graveyard"]), min: z.number() }), z.strictObject({ lifeMin: z.number() }), z.strictObject({ kicked: z.literal(true) }),
  z.strictObject({ opponentMore: filterSchema }), z.strictObject({ eventHadCounters: z.literal(true) }), z.strictObject({ amount, atMost: amount }),
]);

const pick = z.strictObject({ filter: filterSchema, n: z.number().int().min(1) }).optional();
const cost = z.strictObject({
  mana: z.string().max(80), tap: z.boolean().optional(), untap: z.boolean().optional(), sacSelf: z.boolean().optional(), exileSelf: z.boolean().optional(), discardSelf: z.boolean().optional(),
  life: z.number().int().optional(), loyalty: z.union([z.number().int(), z.literal("-X")]).optional(), discard: z.number().int().optional(), sacrifice: pick, tapOthers: pick,
  removeCounters: z.strictObject({ kind: word, n: z.number().int().min(1) }).optional(), manual: text.optional(),
});

const op = <T extends string, S extends z.ZodRawShape>(name: T, shape: S) => z.strictObject({ op: z.literal(name), ...shape });

export const effectSchema: z.ZodType<Effect> = z.lazy(() =>
  z.union([
    op("draw", { who, n: amount }), op("mill", { who, n: amount }), op("gainLife", { who, n: amount }), op("loseLife", { who, n: amount }), op("exileTop", { who, n: amount }),
    op("discard", { who, n: amount, random: z.boolean().optional(), hand: z.boolean().optional() }),
    op("scry", { n: amount }), op("surveil", { n: amount }), op("reorderTop", { n: amount }), op("putBack", { n: amount }),
    op("damage", { to: z.union([ref, z.enum(["opponents", "you", "each"])]), n: amount }),
    op("destroy", { what: ref }), op("exile", { what: ref, until: z.boolean().optional(), link: z.boolean().optional() }), op("bounce", { what: ref }), op("sacrifice", { what: ref, byController: z.boolean().optional() }), op("tap", { what: ref }), op("untap", { what: ref }),
    op("putOnLibrary", { what: ref, position: z.enum(["top", "bottom"]) }),
    op("sacrificeChoice", { filter: filterSchema, n: amount }),
    op("search", { filter: filterSchema, n: amount, to: z.enum(["hand", "battlefield", "top", "graveyard", "exile"]), tapped: z.boolean().optional() }),
    op("addMana", { options: z.array(z.array(mana).max(20)).min(1).max(20), n: amount.optional(), identity: z.boolean().optional() }),
    op("token", { n: amount, token, size: amount.optional(), tapped: z.boolean().optional(), who: who.optional() }),
    op("counter", { what: ref, kind: word, n: amount }),
    op("playerCounter", { who, kind: word, n: amount }),
    op("pump", { what: ref, power: amount, toughness: amount, keywords: words, negative: z.boolean().optional() }),
    op("counterSpell", { target: z.number().int().min(0) }), op("attach", { target: z.number().int().min(0) }),
    op("returnToBattlefield", { what: ref, tapped: z.boolean().optional(), owner: z.boolean().optional(), attach: z.boolean().optional(), link: z.boolean().optional() }),
    op("nameCard", {}), op("revealUntilNamed", { rest: z.enum(["exile", "graveyard"]) }),
    op("lookTop", { n: amount, take: z.number().int().min(1), filter: filterSchema.optional(), to: z.enum(["hand", "battlefield", "top"]), rest: z.enum(["bottom", "graveyard"]), optional: z.boolean().optional() }),
    op("exileGraveyard", { who }), op("extraLand", { n: z.number().int().min(1) }), op("drain", { n: amount }),
    op("choose", { title: text, filter: filterSchema, zone: z.enum(["battlefield", "hand", "graveyard"]), n: amount, upTo: z.boolean().optional(), then: z.array(effectSchema).max(20) }),
    op("mayCost", { text, cost, effects: z.array(effectSchema).max(20) }),
    op("fight", { a: ref, b: ref }),
    op("shuffle", {}), op("proliferate", {}), op("extraTurn", {}), op("cascade", {}), op("storm", {}), op("win", {}), op("lose", { who }),
    op("if", {
      cond: condition,
      then: z.array(effectSchema).max(20), else: z.array(effectSchema).max(20).optional(),
    }),
    op("may", { text, effects: z.array(effectSchema).max(20) }),
    op("manual", { text }),
  ]),
) as z.ZodType<Effect>;

const targetSpec = z.strictObject({ text: z.string().max(200), kind: z.enum(["permanent", "player", "opponent", "any", "spell", "graveyard"]), filter: filterSchema.optional(), optional: z.boolean().optional() });
const targets = z.array(targetSpec).max(10);
const effects = z.array(effectSchema).max(30);
const modes = z.strictObject({ min: z.number().int().min(0), max: z.number().int().min(1), options: z.array(z.strictObject({ text, targets, effects })).min(1).max(8) }).optional();


export const faceScriptSchema = z.strictObject({
  source: z.enum(["parsed", "builtin", "saved"]).default("saved"),
  keywords: words.default([]),
  spell: z.strictObject({ targets, effects, modes }).optional(),
  activated: z.array(z.strictObject({
    text, cost, targets, effects, modes, isMana: z.boolean().optional(), sorcery: z.boolean().optional(), oncePerTurn: z.boolean().optional(), condition: condition.optional(), zone: z.enum(["battlefield", "hand", "graveyard"]),
  })).max(12).default([]),
  triggered: z.array(z.strictObject({
    text, event: z.enum(TRIGGER_EVENTS), subject: z.enum(["self", "attached", "linked", "selfOr", "match", "any"]), filter: filterSchema.optional(), chapters: z.array(z.number().int()).optional(), from: z.enum(["library", "notBattlefield"]).optional(), owner: z.enum(["you", "opponent"]).optional(), alt: z.boolean().optional(), batch: z.boolean().optional(),
    optional: z.boolean().optional(), oncePerTurn: z.boolean().optional(), targets, effects, modes,
  })).max(12).default([]),
  statics: z.array(z.union([
    z.strictObject({ kind: z.literal("pump"), affects: z.union([z.enum(["attached", "self"]), filterSchema]), power: amount, toughness: amount, keywords: words, text }),
    z.strictObject({ kind: z.literal("setPT"), power: amount.optional(), toughness: amount.optional(), text }),
    z.strictObject({ kind: z.literal("costReduction"), filter: filterSchema, n: z.number(), text }),
    z.strictObject({ kind: z.literal("selfReduction"), per: filterSchema, zone: z.enum(["battlefield", "graveyard", "graveyards", "opponentGraveyards"]), n: z.number(), text }),
    z.strictObject({ kind: z.literal("extraLand"), n: z.number(), text }), z.strictObject({ kind: z.literal("noMaxHand"), text }), z.strictObject({ kind: z.literal("noUntap"), affects: z.literal("attached").optional(), text }), z.strictObject({ kind: z.literal("doubleTokens"), text }),
    z.strictObject({ kind: z.literal("othersEnterWith"), affects: filterSchema, counter: word, n: amount, text }),
  ])).max(12).default([]),
  entersTapped: z.union([
    z.literal("always"), z.strictObject({ unlessCount: filterSchema, min: z.number().optional(), max: z.number().optional() }),
    z.strictObject({ unlessOpponents: z.number() }), z.strictObject({ unlessLife: z.number() }), z.strictObject({ unlessHand: filterSchema }),
  ]).optional(),
  entersCounters: z.array(z.strictObject({ kind: word, n: amount, kicked: z.boolean().optional() })).optional(),
  flashback: z.string().max(60).optional(), kicker: z.string().max(60).optional(), enchant: targetSpec.optional(), additionalCost: cost.optional(), chooseType: z.boolean().optional(), freeWithCommander: z.boolean().optional(),
  noted: z.array(text).default([]),
  manual: z.array(text).default([]),
});

export const parseScript = (input: unknown): FaceScript => {
  const s = faceScriptSchema.parse(input) as FaceScript;
  const check = (targetCount: number, list: Effect[]) => {
    for (const m of JSON.stringify(list).matchAll(/"target":(\d+)/g)) {
      if (Number(m[1]) >= targetCount) throw new Error(`An effect refers to target ${m[1]}, but only ${targetCount} target(s) are defined.`);
    }
  };
  for (const a of [...(s.spell ? [s.spell] : []), ...s.activated, ...s.triggered]) {
    check(a.targets.length, a.effects);
    for (const o of a.modes?.options ?? []) check(o.targets.length, o.effects);
  }
  return s;
};
