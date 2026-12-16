import { enableMapSet, produce, setAutoFreeze } from "immer";
import { actionSchema, TABLE_ACTIONS } from "./actions.ts";
import type { Action, ActionInput } from "./actions.ts";
import { emptyPool } from "./mana.ts";
import { makeRng } from "./rng.ts";
import { chars, isPermanentCard, nameOf, player, scriptOf, typesOf, you } from "./rules/chars.ts";
import { changeLife, createTokens, draw, log, makeCard, moveCard, shuffleLibrary, countersPut } from "./rules/core.ts";
import { activate, cast, playLand, tapForMana } from "./rules/play.ts";
import { answer, arrange, endGame, resolveTop, settle } from "./rules/resolve.ts";
import { advance, beginTurn, declareAttackers, declareBlockers, nextTurn, releaseRules, tabletopNextTurn } from "./rules/turn.ts";
import type { Card, GameState } from "./types.ts";
import { RuleError, YOU } from "./types.ts";

enableMapSet();
setAutoFreeze(true);

export interface ApplyOptions {
  /** "Do it anyway": skip the rules check in rules mode. */
  force?: boolean;
}

/** The only way a game changes. Returns a new state; the old one is untouched, which is what makes undo possible. */
export function applyAction(state: GameState, input: ActionInput, o: ApplyOptions = {}): GameState {
  const action = actionSchema.parse(input);
  return produce(state, (s) => {
    run(s as GameState, action, o.force ?? false);
    settle(s as GameState);
  });
}

const need = (s: GameState, id: string): Card => {
  const c = s.cards[id];
  if (!c) throw new RuleError("That card is no longer in the game.");
  return c;
};

function run(s: GameState, a: Action, force: boolean) {
  const rules = s.mode === "rules";
  const byHand = s.pending?.kind === "manual";
  if (rules && !force && !byHand && TABLE_ACTIONS.includes(a.type)) {
    throw new RuleError("In Rules mode the game does this for you. You can still do it by hand.");
  }
  if (s.phase === "mulligan" && ["pass", "nextTurn", "playLand", "cast", "activate", "draw"].includes(a.type)) {
    throw new RuleError("Keep or mulligan your opening hand first.");
  }
  if (s.phase === "over" && rules && !force && ["pass", "nextTurn", "playLand", "cast", "activate", "declareAttackers", "answer"].includes(a.type)) {
    throw new RuleError("The game is over. Undo, or start a new one.");
  }

  switch (a.type) {
    case "mulligan": {
      if (s.phase !== "mulligan") throw new RuleError("The opening hand was already kept.");
      const me = you(s);
      const size = me.zones.hand.length;
      for (const id of [...me.zones.hand]) moveCard(s, id, "library", { position: "bottom" });
      shuffleLibrary(s);
      draw(s, Math.max(7, size));
      s.mulligans++;
      log(s, `Mulligan ${s.mulligans}.`);
      return;
    }
    case "keep": {
      if (s.phase !== "mulligan") throw new RuleError("The opening hand was already kept.");
      // Multiplayer: the first mulligan is free.
      const owed = Math.max(0, s.mulligans - (s.players.length > 2 ? 1 : 0));
      const bottom = [...new Set(a.bottom)];
      if (bottom.some((id) => !you(s).zones.hand.includes(id))) throw new RuleError("Choose cards from your hand.");
      if (!force && bottom.length !== owed) throw new RuleError(`Put ${owed} card${owed === 1 ? "" : "s"} on the bottom.`);
      for (const id of bottom) moveCard(s, id, "library", { position: "bottom" });
      log(s, `Kept ${you(s).zones.hand.length} cards.`);
      s.phase = "playing";
      if (s.turn > 0) return; // a scenario that starts later in the game
      if (rules) {
        beginTurn(s);
        advance(s);
      } else {
        beginTurn(s);
        if (s.drawOnFirstTurn) draw(s, 1);
        s.step = "main1";
      }
      return;
    }

    case "playLand":
      return playLand(s, a.id, a.face, a.payLife, force);
    case "cast":
      return cast(s, a, force);
    case "activate":
      return activate(s, a, force);
    case "tapForMana":
      return tapForMana(s, a.id, a.ability, a.option, a.costIds, force);
    case "pass":
      if (!rules) return tabletopNextTurn(s);
      if (s.pending) throw new RuleError("Finish the current choice first.");
      return s.stack.length ? resolveTop(s) : advance(s);
    case "answer":
      return answer(s, a.answer);
    case "declareAttackers":
      return declareAttackers(s, a.attacks, force);
    case "declareBlockers":
      return declareBlockers(s, a.blocks, force);
    case "nextTurn":
      return rules ? nextTurn(s) : tabletopNextTurn(s);

    case "draw": {
      const got = draw(s, a.n);
      if (!rules) s.drewFromEmpty = false;
      log(s, `Drew ${got.length} card${got.length === 1 ? "" : "s"}.`);
      return;
    }
    case "move": {
      const names = a.ids.map((id) => nameOf(s, need(s, id).id));
      if (a.player && a.to !== "battlefield" && a.to !== "stack") {
        for (const id of a.ids) if (s.cards[id]!.owner !== a.player && !s.cards[id]!.isToken) throw new RuleError("Cards go to their owner's zones.");
      }
      const order = a.position === "top" || (a.to === "library" && a.position === undefined) ? [...a.ids].reverse() : a.ids;
      for (const id of order) {
        const c = s.cards[id]!;
        if (a.to === "stack" && !s.stack.some((i) => i.cardId === id)) {
          moveCard(s, id, "stack", a.face !== undefined ? { face: a.face } : {});
          pushLoose(s, c);
          continue;
        }
        if (c.zone === "stack") s.stack = s.stack.filter((i) => i.cardId !== id);
        moveCard(s, id, a.to, {
          ...(a.position !== undefined ? { position: a.position } : {}), ...(a.tapped !== undefined ? { tapped: a.tapped } : {}),
          ...(a.faceDown !== undefined ? { faceDown: a.faceDown } : {}), ...(a.face !== undefined ? { face: a.face } : {}),
          ...(a.to === "battlefield" ? { controller: a.player ?? c.controller } : {}),
        });
      }
      const shown = a.faceDown ? "a face-down card" : names.length > 4 ? `${names.length} cards` : names.join(", ");
      log(s, `Moved ${shown} to ${a.to}.`);
      return;
    }
    case "tap":
      for (const id of a.ids) need(s, id).tapped = a.tapped;
      return;
    case "untapAll":
      for (const id of s.battlefield) if (s.cards[id]!.controller === YOU) s.cards[id]!.tapped = false;
      return log(s, "Untapped everything.");
    case "shuffle":
      shuffleLibrary(s);
      return log(s, "Shuffled the library.");
    case "arrange": {
      const all = [...a.top, ...a.bottom, ...a.graveyard];
      if (new Set(all).size !== all.length || all.some((id) => need(s, id).zone !== "library")) throw new RuleError("Those cards are not in your library.");
      arrange(s, a);
      return log(s, `Rearranged ${all.length} cards: ${a.top.length} top, ${a.bottom.length} bottom, ${a.graveyard.length} graveyard.`);
    }
    case "attach": {
      const c = need(s, a.id);
      if (a.to === a.id) throw new RuleError("A card can't be attached to itself.");
      const onPlayer = s.players.some((p) => p.id === a.to);
      if (a.to && !onPlayer && need(s, a.to).zone !== "battlefield") throw new RuleError("Attach to something on the battlefield.");
      c.attachedTo = a.to;
      if (a.to) {
        delete c.loose;
        delete c.askHost;
        // Animate Dead put in place by hand still takes its creature with it when it leaves.
        if (!onPlayer && scriptOf(s, c).triggered.some((t) => t.effects.some((e) => e.op === "returnToBattlefield" && e.attach))) {
          c.linked = [a.to];
          if (!typesOf(s, c).subtypes.includes("aura")) c.aura = true;
        }
      }
      return log(s, a.to ? `Attached ${nameOf(s, a.id)} to ${nameOf(s, a.to)}.` : `Detached ${nameOf(s, a.id)}.`);
    }
    case "flip": {
      const c = need(s, a.id);
      if (!s.defs[c.def]!.faces[a.face]) throw new RuleError("That card has no such face.");
      c.face = a.face;
      return log(s, `Turned to ${nameOf(s, a.id)}.`);
    }
    case "faceDown":
      need(s, a.id).faceDown = a.faceDown;
      return;
    case "control": {
      const c = need(s, a.id);
      c.controller = player(s, a.player).id;
      c.sick = true;
      return log(s, `${player(s, a.player).name} controls ${nameOf(s, a.id)}.`);
    }
    case "mana":
      s.pool[a.color] = Math.max(0, s.pool[a.color] + a.delta);
      return;
    case "emptyMana":
      s.pool = emptyPool();
      return;
    case "resolveCard": {
      const c = need(s, a.id);
      if (c.zone !== "stack") throw new RuleError("That card is not on the stack.");
      s.stack = s.stack.filter((i) => i.cardId !== a.id);
      const name = nameOf(s, a.id);
      const permanent = isPermanentCard(s, c);
      moveCard(s, a.id, permanent ? "battlefield" : "graveyard");
      return log(s, `${name} resolves.`);
    }
    case "modify":
      need(s, a.id).mods.push({ power: a.power, toughness: a.toughness, keywords: a.keywords.map((k) => k.toLowerCase()), untilEndOfTurn: a.untilEndOfTurn });
      return;
    case "clearModifiers":
      need(s, a.id).mods = [];
      return;

    case "life": {
      const p = player(s, a.player);
      changeLife(s, a.player, a.delta);
      return log(s, `${p.name}: ${a.delta > 0 ? "+" : ""}${a.delta} life (${p.life}).`);
    }
    case "playerCounter": {
      const p = player(s, a.player);
      p.counters[a.kind] = Math.max(0, (p.counters[a.kind] ?? 0) + a.delta);
      if (!p.counters[a.kind]) delete p.counters[a.kind];
      return;
    }
    case "commanderDamage": {
      const p = player(s, a.player);
      const before = p.commanderDamage[a.commander] ?? 0;
      const after = Math.max(0, before + a.delta);
      p.commanderDamage[a.commander] = after;
      p.life -= after - before;
      return;
    }
    case "counter": {
      const c = need(s, a.id);
      c.counters[a.kind] = Math.max(0, (c.counters[a.kind] ?? 0) + a.delta);
      if (!c.counters[a.kind]) delete c.counters[a.kind];
      if (a.delta > 0) countersPut(s, c, a.kind);
      return log(s, `${nameOf(s, a.id)}: ${c.counters[a.kind] ?? 0} ${a.kind}.`);
    }
    case "note":
      need(s, a.id).note = a.text;
      return;
    case "createToken":
      // A 0/0 made by hand (Germ, Army) waits for its counters or Equipment instead of dying at once.
      for (const id of createTokens(s, { ...a.def, isToken: true }, a.n, player(s, a.player).id, a.tapped)) {
        const t = s.cards[id];
        if (t && chars(s, t).toughness === 0) t.unsized = true;
      }
      return;
    case "copy": {
      const c = need(s, a.id);
      for (let i = 0; i < a.n; i++) {
        const t = makeCard(s, c.def, c.controller, "exile", { isToken: true, face: c.face });
        moveCard(s, t.id, "battlefield", { controller: c.controller, face: c.face });
      }
      return log(s, `Created ${a.n} token cop${a.n === 1 ? "y" : "ies"} of ${nameOf(s, a.id)}.`);
    }
    case "addCard": {
      s.defs[a.def.id] ??= a.def;
      const owner = player(s, a.player).id;
      if (a.zone === "stack") throw new RuleError("Add it to another zone.");
      // Created outside the game, then moved, so it enters like any other card.
      const c = makeCard(s, a.def.id, owner, "stack");
      moveCard(s, c.id, a.zone, { controller: owner });
      return log(s, `Added ${a.def.name} to ${player(s, owner).name}'s ${a.zone}.`);
    }
    case "removeCard": {
      const name = nameOf(s, need(s, a.id).id);
      dropCard(s, a.id);
      return log(s, `Removed ${name} from the game.`);
    }
    case "replaceCard": {
      const c = need(s, a.id);
      const before = nameOf(s, a.id);
      s.defs[a.def.id] ??= a.def;
      c.def = a.def.id;
      c.face = 0;
      c.faceDown = false;
      c.usedAbilities = [];
      if (c.zone === "stack") {
        s.stack = s.stack.filter((i) => i.cardId !== a.id);
        moveCard(s, a.id, "hand");
      }
      return log(s, `Swapped ${before} for ${a.def.name} in ${c.zone}.`);
    }
    case "roll":
      return log(s, `Rolled ${makeRng(s).int(a.sides) + 1} on a d${a.sides}.`);
    case "reorder": {
      const c = need(s, a.id);
      const list = c.zone === "battlefield" ? s.battlefield : c.zone === "stack" ? null : player(s, c.owner).zones[c.zone];
      if (!list || a.before === a.id) return;
      list.splice(list.indexOf(a.id), 1);
      const at = a.before ? list.indexOf(a.before) : -1;
      list.splice(at < 0 ? list.length : at, 0, a.id);
      return;
    }
    case "setMode":
      if (s.mode === a.mode) return;
      if (a.mode === "tabletop") releaseRules(s);
      s.mode = a.mode;
      // Auras left unattached in Tabletop mode stay where you put them.
      if (a.mode === "rules") {
        for (const id of s.battlefield) {
          const c = s.cards[id]!;
          delete c.askHost;
          if (!c.attachedTo && (c.aura || typesOf(s, c).subtypes.includes("aura"))) c.loose = true;
        }
      }
      if (s.phase === "over") {
        s.phase = "playing";
        s.result = null;
        for (const p of s.players) p.lost = false;
      }
      return log(s, a.mode === "rules" ? "Rules mode: the game checks every play." : "Tabletop mode: nothing is enforced.");
    case "renamePlayer":
      player(s, a.player).name = a.name;
      return;
    case "autoResolve":
      s.autoResolve = a.on;
      return log(s, a.on ? "Triggered abilities resolve by themselves." : "Triggered abilities wait on the stack until you resolve them.");
  }
}

function dropCard(s: GameState, id: string) {
  const c = s.cards[id]!;
  for (const p of s.players) for (const z of Object.values(p.zones)) if (z.includes(id)) z.splice(z.indexOf(id), 1);
  if (s.battlefield.includes(id)) s.battlefield.splice(s.battlefield.indexOf(id), 1);
  s.stack = s.stack.filter((i) => i.cardId !== id);
  for (const o of Object.values(s.cards)) if (o.attachedTo === id) o.attachedTo = null;
  delete s.cards[c.id];
}

/** A spell put on the stack by hand, with no automation attached. */
function pushLoose(s: GameState, c: Card) {
  const f = s.defs[c.def]!.faces[c.face]!;
  s.stack.push({
    id: `s${s.nextId++}`, kind: "spell", cardId: c.id, def: c.def, face: c.face, name: f.name, text: f.oracleText, controller: YOU, targetSpecs: [], targets: [],
    effects: isPermanentCard(s, c) ? [] : [{ op: "manual", text: f.oracleText }], x: 0, kicked: false, eventCard: null,
  });
}

export { endGame };
