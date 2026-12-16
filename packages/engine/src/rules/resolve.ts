// The interpreter: runs effects one at a time, pausing whenever the player has to choose something,
// and the "settle" loop that applies state-based actions and puts triggers on the stack.

import { matches } from "../cards/filter.ts";
import { makeRng } from "../rng.ts";
import type { Amount, Answer, Card, Condition, Effect, GameState, Pending, Ref, Resolution, StackItem, TargetSpec, Who } from "../types.ts";
import { RuleError, YOU } from "../types.ts";
import {
  chars, commanderIdentity, countMatching, devotion, evalAmount, faceOf, hasUnknownToughness, typesOf, isPermanentCard, isType, matchesCard, nameOf, opponents,
  player, scriptOf, you,
} from "./chars.ts";
import {
  changeLife, countersPut, createTokens, dealDamage, destroy, discardCards, draw, fire, isLegendary, lastChapter, log, moveCard, newId, sacrifice,
  shuffleLibrary, tokenDef,
} from "./core.ts";

import { canPaySimple, paySimple } from "./play.ts";

// ---------------------------------------------------------------- references

function refIds(s: GameState, r: Resolution, ref: Ref): string[] {
  if (ref === "self") return [r.item.cardId];
  if (ref === "event") return r.item.eventCard ? [r.item.eventCard] : [];
  if (ref === "chosen") return r.chosen;
  if (ref === "linked") return [...(r.item.linked ?? s.cards[r.item.cardId]?.linked ?? [])];
  if (ref === "attached") {
    const a = s.cards[r.item.cardId]?.attachedTo;
    return a ? [a] : [];
  }
  if ("target" in ref) {
    const t = r.item.targets[ref.target];
    return t ? [t] : [];
  }
  return s.battlefield.filter((id) => matchesCard(s, ref.all, s.cards[id]!, r.item.controller, r.item.cardId));
}

/** Cards only. A targeted spell is given as its stack entry, so it is mapped to its card. */
const cardIds = (s: GameState, r: Resolution, ref: Ref) =>
  refIds(s, r, ref).map((id) => s.stack.find((i) => i.id === id)?.cardId ?? id).filter((id) => s.cards[id]);

/** Takes a spell off the stack when its card is about to go somewhere else. */
function leaveStack(s: GameState, cardId: string) {
  if (s.cards[cardId]?.zone === "stack") s.stack = s.stack.filter((i) => i.cardId !== cardId || i.kind !== "spell");
}

function whoIds(s: GameState, r: Resolution, who: Who): string[] {
  if (who === "you") return [r.item.controller];
  if (who === "opponents") return opponents(s).map((p) => p.id);
  if (who === "each") return s.players.filter((p) => !p.lost).map((p) => p.id);
  if ("target" in who) {
    const t = r.item.targets[who.target];
    return t && s.players.some((p) => p.id === t) ? [t] : [];
  }
  return [...new Set(cardIds(s, r, who.controllerOf).map((id) => s.cards[id]!.controller))];
}

function amount(s: GameState, r: Resolution, a: Amount): number {
  if (typeof a === "number") return a;
  if (a === "X") return r.item.x;
  if ("sum" in a) return a.sum.reduce<number>((n, x) => n + amount(s, r, x), 0) * (a.times ?? 1);
  if ("greatest" in a) {
    const all = s.battlefield.filter((id) => matchesCard(s, a.among, s.cards[id]!, r.item.controller, r.item.cardId));
    return Math.max(0, ...all.map((id) => chars(s, s.cards[id]!)[a.greatest] ?? 0));
  }
  if (!("of" in a)) return evalAmount(s, a, { you: r.item.controller, source: s.cards[r.item.cardId], x: r.item.x, spent: r.item.spent ?? 0 });
  const c = s.cards[refIds(s, r, a.of)[0] ?? ""];
  if (!c) return 0;
  if ("counters" in a) return (c.zone !== "battlefield" && c.last?.counters ? c.last.counters : c.counters)[a.counters] ?? 0;
  // On the stack, X counts towards a spell's mana value.
  const spell = a.stat === "cmc" && c.zone === "stack" ? s.stack.find((i) => i.kind === "spell" && i.cardId === c.id) : undefined;
  if (spell) return chars(s, c).cmc + spell.x * (faceOf(s, c).manaCost.split("{X}").length - 1);
  if (c.zone !== "battlefield" && c.last) return Math.max(0, c.last[a.stat]);
  return Math.max(0, chars(s, c)[a.stat] ?? 0);
}

function holds(s: GameState, r: Resolution, c: Condition): boolean {
  if ("devotionAtLeastLibrary" in c) return devotion(s, c.devotionAtLeastLibrary) >= you(s).zones.library.length;
  if ("librarySizeMax" in c) return you(s).zones.library.length <= c.librarySizeMax;
  if ("handSizeMax" in c) return you(s).zones.hand.length <= c.handSizeMax;
  if ("lifeMin" in c) return you(s).life >= c.lifeMin;
  if ("kicked" in c) return r.item.kicked;
  if ("eventHadCounters" in c) return !!r.item.eventHadCounters;
  if ("amount" in c) return amount(s, r, c.amount) <= amount(s, r, c.atMost);
  if ("opponentMore" in c) {
    const mine = countMatching(s, { ...c.opponentMore, controller: "you" }, "battlefield", r.item.controller, "");
    return opponents(s).some((p) => countMatching(s, { ...c.opponentMore, controller: "you" }, "battlefield", p.id, "") > mine);
  }
  return countMatching(s, c.count, c.zone, r.item.controller, r.item.cardId) >= c.min;
}

// ---------------------------------------------------------------- effects

type Step = "wait" | Effect[] | void;

function ask(s: GameState, p: Pending): "wait" {
  s.pending = p;
  return "wait";
}

function exec(s: GameState, r: Resolution, e: Effect): Step {
  const a = r.answer;
  const src = r.item.cardId;
  switch (e.op) {
    case "draw":
      for (const p of whoIds(s, r, e.who)) {
        const n = amount(s, r, e.n);
        if (p === YOU) {
          const got = draw(s, n);
          log(s, `Drew ${got.length} card${got.length === 1 ? "" : "s"}.`);
        } else log(s, `${nameOf(s, p)} draws ${n} (dummy: nothing to track).`);
      }
      return;
    case "discard": {
      const who = whoIds(s, r, e.who);
      for (const p of who) if (p !== YOU && !a) log(s, `${nameOf(s, p)} discards (dummy: nothing to track).`);
      if (!who.includes(YOU)) return;
      const hand = you(s).zones.hand;
      if (e.hand) return discardCards(s, [...hand]);
      const n = Math.min(amount(s, r, e.n), hand.length);
      if (!n) return;
      if (e.random) return discardCards(s, makeRng(s).shuffle([...hand]).slice(0, n));
      if (n === hand.length) return discardCards(s, [...hand]);
      if (!a) return ask(s, { kind: "cards", title: `Discard ${n} card${n === 1 ? "" : "s"}`, from: [...hand], min: n, max: n });
      return discardCards(s, a.ids!);
    }
    case "mill":
      for (const p of whoIds(s, r, e.who)) {
        const n = amount(s, r, e.n);
        if (p !== YOU) log(s, `${nameOf(s, p)} mills ${n} (dummy: nothing to track).`);
        else {
          const ids = you(s).zones.library.slice(0, n);
          log(s, `Milled ${ids.map((id) => nameOf(s, id)).join(", ") || "nothing"}.`);
          for (const id of ids) moveCard(s, id, "graveyard");
        }
      }
      return;
    case "exileTop":
      for (const p of whoIds(s, r, e.who)) {
        if (p !== YOU) continue;
        const ids = you(s).zones.library.slice(0, amount(s, r, e.n));
        log(s, `Exiled from the top: ${ids.map((id) => nameOf(s, id)).join(", ") || "nothing"}.`);
        for (const id of ids) moveCard(s, id, "exile");
      }
      return;
    case "scry":
    case "surveil": {
      const cards = a ? [] : you(s).zones.library.slice(0, amount(s, r, e.n));
      if (!a) {
        if (!cards.length) return;
        return ask(s, {
          kind: "arrange", title: `${e.op === "scry" ? "Scry" : "Surveil"} ${cards.length}`, cards, allow: ["top", e.op === "scry" ? "bottom" : "graveyard"],
        });
      }
      return arrange(s, a);
    }
    case "reorderTop": {
      if (a) return arrange(s, a);
      const cards = you(s).zones.library.slice(0, amount(s, r, e.n));
      return cards.length ? ask(s, { kind: "arrange", title: "Put these back in any order", cards, allow: ["top"] }) : undefined;
    }
    case "putBack": {
      const hand = you(s).zones.hand;
      const n = Math.min(amount(s, r, e.n), hand.length);
      if (!n) return;
      if (!a) return ask(s, { kind: "cards", title: `Put ${n} card${n === 1 ? "" : "s"} on top of your library (first picked ends up on top)`, from: [...hand], min: n, max: n });
      for (const id of [...a.ids!].reverse()) moveCard(s, id, "library", { position: "top" });
      return;
    }
    case "gainLife":
    case "loseLife":
      for (const p of whoIds(s, r, e.who)) {
        const n = amount(s, r, e.n);
        changeLife(s, p, e.op === "gainLife" ? n : -n);
        log(s, `${nameOf(s, p)} ${e.op === "gainLife" ? "gain" : "lose"}${p === YOU ? "" : "s"} ${n} life.`);
      }
      return;
    case "damage": {
      const n = amount(s, r, e.n);
      const to =
        e.to === "opponents" ? opponents(s).map((p) => p.id)
          : e.to === "you" ? [r.item.controller]
            : e.to === "each" ? s.players.filter((p) => !p.lost).map((p) => p.id)
              : refIds(s, r, e.to);
      for (const t of to) {
        dealDamage(s, src, t, n);
        log(s, `${r.item.name} deals ${n} damage to ${nameOf(s, t)}.`);
      }
      return;
    }
    case "destroy":
      return destroy(s, cardIds(s, r, e.what));
    case "exile":
    case "bounce": {
      const ids = cardIds(s, r, e.what);
      const until = e.op === "exile" && !!e.until;
      // If the source is already gone, "until it leaves" is over before it starts.
      if (until && s.cards[src]?.zone !== "battlefield") return;
      for (const id of ids) {
        log(s, e.op === "exile" ? `${nameOf(s, id)} is exiled.` : `${nameOf(s, id)} returns to hand.`);
        leaveStack(s, id);
        moveCard(s, id, e.op === "exile" ? "exile" : "hand", { batch: ids });
        const by = s.cards[src];
        if (e.op !== "exile" || id === src || by?.zone !== "battlefield" || s.cards[id]?.zone !== "exile") continue;
        if (until) (by.holds ??= []).push(id);
        if (e.link) (by.linked ??= []).push(id);
      }
      return;
    }
    case "putOnLibrary":
      for (const id of cardIds(s, r, e.what)) {
        log(s, `${nameOf(s, id)} is put on the ${e.position} of its owner's library.`);
        leaveStack(s, id);
        moveCard(s, id, "library", { position: e.position });
      }
      return;
    case "sacrifice":
      return sacrifice(s, cardIds(s, r, e.what).filter((id) => e.byController || s.cards[id]!.controller === r.item.controller));
    case "sacrificeChoice": {
      const from = s.battlefield.filter((id) => matchesCard(s, e.filter, s.cards[id]!, YOU, src));
      const n = Math.min(amount(s, r, e.n), from.length);
      if (!n) return;
      if (n === from.length) return sacrifice(s, from);
      if (!a) return ask(s, { kind: "cards", title: `Sacrifice ${n}`, from, min: n, max: n });
      return sacrifice(s, a.ids!);
    }
    case "tap":
    case "untap":
      for (const id of cardIds(s, r, e.what)) if (s.cards[id]!.zone === "battlefield") s.cards[id]!.tapped = e.op === "tap";
      return;
    case "search": {
      if (!a) {
        const from = you(s).zones.library.filter((id) => matches({ ...e.filter, other: false }, chars(s, s.cards[id]!), YOU));
        const n = Math.min(amount(s, r, e.n), from.length);
        if (!n) {
          log(s, "Search found nothing.");
          return shuffleLibrary(s);
        }
        const dest = { hand: "into your hand", battlefield: "onto the battlefield", top: "on top of your library", graveyard: "into your graveyard", exile: "into exile" }[e.to];
        return ask(s, { kind: "cards", title: `Search your library: put up to ${n} ${dest}`, from, min: 0, max: n });
      }
      const ids = a.ids!;
      r.chosen = ids;
      log(s, ids.length ? `Found ${ids.map((id) => nameOf(s, id)).join(", ")}.` : "Found nothing.");
      if (e.to === "top") {
        shuffleLibrary(s);
        for (const id of ids) moveCard(s, id, "library", { position: "top" });
        return;
      }
      for (const id of ids) moveCard(s, id, e.to, e.to === "battlefield" ? { ...(e.tapped ? { tapped: true } : {}) } : {});
      return shuffleLibrary(s);
    }
    case "lookTop": {
      const top = you(s).zones.library.slice(0, amount(s, r, e.n));
      if (!a) {
        if (!top.length) return;
        const from = e.filter ? top.filter((id) => matches(e.filter!, chars(s, s.cards[id]!), YOU)) : top;
        log(s, `Looked at ${top.length} card${top.length === 1 ? "" : "s"}.`);
        const n = Math.min(e.take, from.length);
        const min = e.optional || e.filter ? 0 : n;
        const seen = top.map((id) => nameOf(s, id)).join(", ");
        return ask(s, { kind: "cards", title: `Top ${top.length}: ${seen}. Take ${min === n ? "" : "up to "}${n}`, from, min, max: n });
      }
      const taken = a.ids!;
      const rest = top.filter((id) => !taken.includes(id));
      makeRng(s).shuffle(rest);
      for (const id of rest) moveCard(s, id, e.rest === "graveyard" ? "graveyard" : "library", { position: "bottom" });
      for (const id of taken) if (e.to !== "top") moveCard(s, id, e.to);
      return;
    }
    case "shuffle":
      shuffleLibrary(s);
      return log(s, "Shuffled.");
    case "exileGraveyard":
      for (const p of whoIds(s, r, e.who)) {
        for (const id of [...player(s, p).zones.graveyard]) moveCard(s, id, "exile");
        log(s, `${nameOf(s, p)}'s graveyard is exiled.`);
      }
      return;
    case "choose": {
      const from = (e.zone === "battlefield" ? s.battlefield : you(s).zones[e.zone]).filter((id) => matchesCard(s, e.filter, s.cards[id]!, YOU, src));
      const n = Math.min(amount(s, r, e.n), from.length);
      if (!n) return;
      if (!a) return ask(s, { kind: "cards", title: `${r.item.name}: ${e.title}`, from: [...from], min: e.upTo ? 0 : n, max: n });
      r.chosen = a.ids!;
      return [...e.then];
    }
    case "extraLand":
      s.landsPlayed -= e.n;
      return log(s, `You may play ${e.n} additional land${e.n === 1 ? "" : "s"} this turn.`);
    case "drain": {
      const n = amount(s, r, e.n);
      const them = opponents(s);
      for (const p of them) changeLife(s, p.id, -n);
      changeLife(s, YOU, n * them.length);
      return log(s, `Each opponent loses ${n} life. You gain ${n * them.length}.`);
    }
    case "mayCost": {
      const able = canPaySimple(s, e.cost, src);
      if (!able) return log(s, `${r.item.name}: can't pay for "${e.text}".`);
      if (!a) return ask(s, { kind: "yesno", title: `${r.item.name}: ${e.text}` });
      if (!a.yes) return;
      paySimple(s, e.cost, src);
      const extra: Effect[] = [];
      if (e.cost.sacrifice) extra.push({ op: "sacrificeChoice", filter: e.cost.sacrifice.filter, n: e.cost.sacrifice.n });
      if (e.cost.discard) extra.push({ op: "discard", who: "you", n: e.cost.discard });
      return [...extra, ...e.effects];
    }
    case "nameCard":
      if (!a) return ask(s, { kind: "name", title: "Name a card" });
      r.named = a.name!;
      return log(s, `Named ${a.name}.`);
    case "revealUntilNamed": {
      const lib = you(s).zones.library;
      const want = (r.named ?? "").toLowerCase();
      const i = lib.findIndex((id) => s.defs[s.cards[id]!.def]!.name.toLowerCase() === want || nameOf(s, id).toLowerCase() === want);
      const out = i < 0 ? [...lib] : lib.slice(0, i);
      const hit = i < 0 ? null : lib[i]!;
      for (const id of out) moveCard(s, id, e.rest);
      if (hit) moveCard(s, hit, "hand");
      return log(s, `${out.length} card${out.length === 1 ? "" : "s"} exiled. ${hit ? `${r.named} goes to your hand.` : `${r.named} was not found.`}`);
    }
    case "addMana": {
      let options = e.options;
      if (e.identity) {
        const id = commanderIdentity(s) as string[];
        options = options.filter((o) => o.every((c) => id.includes(c)));
      }
      if (!options.length) return;
      if (options.length > 1 && !a) {
        return ask(s, { kind: "option", title: "Choose mana to add", options: options.map((o) => o.map((c) => `{${c}}`).join("")), min: 1, max: 1 });
      }
      const pick = options.length > 1 ? options[a!.options![0]!]! : options[0]!;
      const times = e.n === undefined ? 1 : amount(s, r, e.n);
      for (const c of pick) s.pool[c] += times;
      return;
    }
    case "token": {
      const n = amount(s, r, e.n);
      const size = e.size === undefined ? null : amount(s, r, e.size);
      const def = tokenDef(size === null ? e.token : { ...e.token, power: size, toughness: size });
      const made: string[] = [];
      if (n > 0) for (const p of e.who ? whoIds(s, r, e.who) : [r.item.controller]) made.push(...createTokens(s, def, n, p, e.tapped ?? false));
      r.chosen = made;
      return;
    }
    case "counter": {
      const n = amount(s, r, e.n);
      for (const id of cardIds(s, r, e.what)) {
        const c = s.cards[id]!;
        if (c.zone !== "battlefield") continue;
        c.counters[e.kind] = (c.counters[e.kind] ?? 0) + n;
        log(s, `${n} ${e.kind} counter${n === 1 ? "" : "s"} on ${nameOf(s, id)}.`);
        if (n > 0) countersPut(s, c, e.kind);
      }
      return;
    }
    case "playerCounter": {
      const n = amount(s, r, e.n);
      if (n <= 0) return;
      for (const id of whoIds(s, r, e.who)) {
        const { counters } = player(s, id);
        counters[e.kind] = (counters[e.kind] ?? 0) + n;
        log(s, `${nameOf(s, id)} ${id === YOU ? "get" : "gets"} ${n} ${e.kind} counter${n === 1 ? "" : "s"} (${counters[e.kind]} in all).`);
      }
      return;
    }
    case "pump": {
      const sign = e.negative ? -1 : 1;
      const power = amount(s, r, e.power) * sign;
      const toughness = amount(s, r, e.toughness) * sign;
      for (const id of cardIds(s, r, e.what)) {
        const c = s.cards[id]!;
        if (c.zone === "battlefield") c.mods.push({ power, toughness, keywords: [...e.keywords], untilEndOfTurn: true });
      }
      return;
    }
    case "counterSpell": {
      const id = r.item.targets[e.target];
      const i = s.stack.findIndex((x) => x.id === id);
      if (i < 0) return;
      const [item] = s.stack.splice(i, 1);
      r.item.targets[e.target] = item!.cardId; // so "its controller" still works
      log(s, `${item!.name} is countered.`);
      if (item!.kind === "spell" && !item!.isCopy && s.cards[item!.cardId]?.zone === "stack") moveCard(s, item!.cardId, "graveyard");
      return;
    }
    case "returnToBattlefield": {
      const by = s.cards[src]?.zone === "battlefield" ? s.cards[src] : undefined;
      const ids = cardIds(s, r, e.what).filter((id) => s.cards[id]!.zone !== "battlefield");
      if (e.attach) {
        if (!by) return; // "if it's on the battlefield"
        if (!isType(s, by, "enchantment") || !typesOf(s, by).subtypes.includes("aura")) by.aura = true;
        by.attachedTo = null;
      }
      for (const id of ids) {
        log(s, `${nameOf(s, id)} returns to the battlefield.`);
        moveCard(s, id, "battlefield", { controller: e.owner ? s.cards[id]!.owner : r.item.controller, ...(e.tapped ? { tapped: true } : {}) });
        if (by && e.attach) by.attachedTo = id;
        if (by && e.link) (by.linked ??= []).push(id);
      }
      return;
    }
    case "attach": {
      const t = r.item.targets[e.target];
      const c = s.cards[src];
      if (c && t && c.zone === "battlefield" && s.cards[t]?.zone === "battlefield") {
        c.attachedTo = t;
        log(s, `${nameOf(s, src)} is attached to ${nameOf(s, t)}.`);
      }
      return;
    }
    case "fight": {
      const x = s.cards[refIds(s, r, e.a)[0] ?? ""];
      const y = s.cards[refIds(s, r, e.b)[0] ?? ""];
      if (!x || !y || x.zone !== "battlefield" || y.zone !== "battlefield") return;
      const px = Math.max(0, chars(s, x).power ?? 0);
      const py = Math.max(0, chars(s, y).power ?? 0);
      dealDamage(s, x.id, y.id, px);
      dealDamage(s, y.id, x.id, py);
      return log(s, `${nameOf(s, x.id)} fights ${nameOf(s, y.id)}.`);
    }
    case "proliferate": {
      const perms = s.battlefield.filter((id) => Object.values(s.cards[id]!.counters).some((n) => n > 0));
      const players = s.players.filter((p) => Object.values(p.counters).some((n) => n > 0)).map((p) => p.id);
      const from = [...perms, ...players];
      if (!from.length) return;
      if (!a) return ask(s, { kind: "cards", title: "Proliferate: choose any number", from, min: 0, max: from.length });
      for (const id of a.ids!) {
        const counters = s.cards[id]?.counters ?? player(s, id).counters;
        for (const k of Object.keys(counters)) if (counters[k]! > 0) counters[k]!++;
        const c = s.cards[id];
        if (c && (c.counters["+1/+1"] ?? 0) > 0) countersPut(s, c, "+1/+1");
      }
      return;
    }
    case "extraTurn":
      s.extraTurns++;
      return log(s, "You get an extra turn.");
    case "storm": {
      const i = s.stack.findIndex((x) => x.cardId === src && x.kind === "spell" && !x.isCopy);
      const n = Math.min(s.spellsCast - 1, 100);
      if (i < 0 || n <= 0) return;
      const base = s.stack[i]!;
      for (let k = 0; k < n; k++) {
        s.stack.push({ ...base, id: newId(s, "s"), isCopy: true, targets: [...base.targets], effects: [...base.effects], name: `${base.name} (copy)` });
      }
      return log(s, `Storm: ${n} cop${n === 1 ? "y" : "ies"}. Copies keep the original targets.`);
    }
    case "cascade": {
      if (a) {
        const hit = r.chosen[0]!;
        if (a.yes) {
          castForFree(s, hit);
          r.chosen = r.chosen.slice(1);
        }
        const rest = makeRng(s).shuffle(r.chosen.filter((id) => s.cards[id]?.zone === "exile"));
        for (const id of rest) moveCard(s, id, "library", { position: "bottom" });
        return;
      }
      const limit = s.cards[src] ? chars(s, s.cards[src]!).cmc : 0;
      const out: string[] = [];
      let hit: string | null = null;
      while (you(s).zones.library.length && !hit) {
        const id = you(s).zones.library[0]!;
        const look = chars(s, s.cards[id]!);
        moveCard(s, id, "exile");
        if (!look.info.types.includes("land") && look.cmc < limit) hit = id;
        else out.push(id);
      }
      r.chosen = hit ? [hit, ...out] : out;
      if (!hit) {
        for (const id of makeRng(s).shuffle([...out])) moveCard(s, id, "library", { position: "bottom" });
        return log(s, "Cascade found nothing.");
      }
      return ask(s, { kind: "yesno", title: `Cascade: cast ${nameOf(s, hit)} for free?` });
    }
    case "win":
      return endGame(s, "You win the game!");
    case "lose":
      for (const p of whoIds(s, r, e.who)) {
        if (p === YOU) endGame(s, "You lose the game.");
        else player(s, p).lost = true;
      }
      return;
    case "if":
      return holds(s, r, e.cond) ? [...e.then] : [...(e.else ?? [])];
    case "may":
      if (!a) return ask(s, { kind: "yesno", title: `${r.item.name}: ${e.text}` });
      return a.yes ? [...e.effects] : [];
    case "manual":
      if (!a) return ask(s, { kind: "manual", title: r.item.name, text: e.text, cardId: src });
      return;
  }
}

/** Puts looked-at cards back as the player arranged them. */
export function arrange(s: GameState, a: Answer) {
  for (const id of a.graveyard ?? []) moveCard(s, id, "graveyard");
  for (const id of a.bottom ?? []) moveCard(s, id, "library", { position: "bottom" });
  for (const id of [...(a.top ?? [])].reverse()) moveCard(s, id, "library", { position: "top" });
}

function castForFree(s: GameState, id: string) {
  const c = s.cards[id]!;
  moveCard(s, id, "stack");
  s.stack.push(spellItem(s, c, { x: 0, kicked: false }));
  s.spellsCast++;
  log(s, `Cast ${nameOf(s, id)} without paying its mana cost.`);
  fire(s, "cast", { card: c });
}

export function spellItem(s: GameState, c: Card, o: { x: number; kicked: boolean; spent?: number; exileOnResolve?: boolean }): StackItem {
  const script = scriptOf(s, c);
  const face = faceOf(s, c);
  const permanent = isPermanentCard(s, c);
  const specs: TargetSpec[] = permanent ? (script.enchant ? [script.enchant] : []) : (script.spell?.targets ?? []);
  const modes = permanent ? undefined : script.spell?.modes;
  return {
    id: newId(s, "s"), kind: "spell", cardId: c.id, def: c.def, face: c.face, name: face.name, text: face.oracleText, controller: YOU,
    targetSpecs: specs, targets: [], effects: permanent ? [] : [...(script.spell?.effects ?? [])], ...(modes ? { modes } : {}),
    x: o.x, kicked: o.kicked, ...(o.spent ? { spent: o.spent } : {}), eventCard: null, ...(specs.length || modes ? { unannounced: true } : {}),
    ...(o.exileOnResolve ? { exileOnResolve: true } : {}),
  };
}

export function endGame(s: GameState, result: string) {
  if (s.result) return;
  s.result = result;
  s.phase = "over";
  s.pending = null;
  s.resolution = null;
  s.triggers = [];
  log(s, result, "result");
}

// ---------------------------------------------------------------- targets

export function legalTargets(s: GameState, spec: TargetSpec, controller: string, sourceId: string, targeted = true): string[] {
  const out: string[] = [];
  if (spec.kind === "player" || spec.kind === "any") out.push(...s.players.filter((p) => !p.lost).map((p) => p.id));
  if (spec.kind === "opponent") out.push(...opponents(s).map((p) => p.id));
  if (spec.kind === "permanent" || spec.kind === "any") {
    for (const id of s.battlefield) {
      const c = s.cards[id]!;
      const look = chars(s, c);
      if (spec.kind === "any" && !look.info.types.some((t) => ["creature", "planeswalker", "battle"].includes(t))) continue;
      if (spec.filter && (!matches(spec.filter, look, controller) || (spec.filter.other && id === sourceId))) continue;
      if (targeted && (look.keywords.includes("shroud") || (look.keywords.includes("hexproof") && c.controller !== controller))) continue;
      out.push(id);
    }
  }
  if (spec.kind === "spell") {
    for (const item of s.stack) {
      if (item.kind !== "spell" || item.cardId === sourceId) continue;
      const c = s.cards[item.cardId];
      if (c && (!spec.filter || matches(spec.filter, chars(s, c), controller))) out.push(item.id);
    }
  }
  if (spec.kind === "graveyard") {
    const mine = spec.filter?.controller === "you";
    for (const p of s.players) {
      if (mine && p.id !== controller) continue;
      for (const id of p.zones.graveyard) {
        if (id === sourceId && spec.filter?.other) continue;
        if (!spec.filter || matches(spec.filter, chars(s, s.cards[id]!), controller)) out.push(id);
      }
    }
  }
  return out;
}

function shiftTargets<T>(value: T, by: number): T {
  if (!by || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => shiftTargets(v, by)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = k === "target" && typeof v === "number" ? v + by : shiftTargets(v, by);
  // "attach" and "counterSpell" also use a numeric `target`, which the rule above covers.
  return out as T;
}

/** Asks for modes and targets of something just put on the stack. Returns true if it changed anything. */
function announce(s: GameState, item: StackItem): void {
  if (item.modes) {
    s.pending = { kind: "modes", title: item.name, stackId: item.id, options: item.modes.options.map((o) => o.text), min: item.modes.min, max: item.modes.max };
    return;
  }
  if (!item.targetSpecs.length) {
    delete item.unannounced;
    return;
  }
  const impossible = item.targetSpecs.some((t) => !t.optional && !legalTargets(s, t, item.controller, item.cardId).length);
  if (impossible && (item.kind === "triggered" || s.cards[item.cardId]?.zone === "stack")) {
    s.stack.splice(s.stack.indexOf(item), 1);
    log(s, `${item.name}: no legal target${item.kind === "triggered" ? ", so the trigger is removed" : ""}.`, "warn");
    if (item.kind === "spell" && s.cards[item.cardId]?.zone === "stack") moveCard(s, item.cardId, "graveyard");
    return;
  }
  s.pending = { kind: "targets", title: item.name, stackId: item.id, specs: item.targetSpecs };
}

// ---------------------------------------------------------------- resolving

export function resolveTop(s: GameState) {
  const item = s.stack.pop();
  if (!item) throw new RuleError("The stack is empty.");
  if (item.targets.length) {
    const still = item.targets.map((t, i) => (t && legalTargets(s, item.targetSpecs[i]!, item.controller, item.cardId).includes(t) ? t : null));
    if (item.targets.some(Boolean) && !still.some(Boolean)) {
      log(s, `${item.name} has no legal targets left and does nothing.`, "warn");
      finishSpell(s, item, true);
      return;
    }
    item.targets = still;
  }
  log(s, `${item.kind === "spell" ? "Resolving" : "Ability of"} ${item.name}${item.kind === "spell" ? "" : " resolves"}.`);
  s.resolution = { item, effects: [...item.effects], chosen: [], named: null, answer: null };
}

function finishSpell(s: GameState, item: StackItem, fizzled = false) {
  if (item.kind !== "spell" || item.isCopy) return;
  const c = s.cards[item.cardId];
  if (!c || c.zone !== "stack") return;
  if (!fizzled && isPermanentCard(s, c)) {
    const target = item.targetSpecs.length ? item.targets[0] : null;
    moveCard(s, c.id, "battlefield", { controller: item.controller, x: item.x, kicked: item.kicked, spent: item.spent ?? 0, attachTo: target ?? null });
    return;
  }
  const adventure = !fizzled && s.defs[c.def]!.layout === "adventure" && c.face === 1;
  moveCard(s, c.id, item.exileOnResolve || adventure ? "exile" : "graveyard");
  if (adventure) c.onAdventure = true;
}

function runResolution(s: GameState) {
  const r = s.resolution!;
  for (let guard = 0; r.effects.length && guard < 1000; guard++) {
    const e = r.effects[0]!;
    const step = exec(s, r, e);
    if (s.phase === "over") return;
    if (step === "wait") return;
    r.answer = null;
    r.effects.splice(0, 1, ...(Array.isArray(step) ? step : []));
  }
  s.resolution = null;
  finishSpell(s, r.item);
}

// ---------------------------------------------------------------- state-based actions

export function stateBasedActions(s: GameState): boolean {
  const me = you(s);
  for (const p of s.players) {
    if (p.lost) continue;
    const commander = Object.values(p.commanderDamage).some((n) => n >= 21);
    const reason = p.life <= 0 ? "0 life" : (p.counters["poison"] ?? 0) >= 10 ? "10 poison counters" : commander ? "21 commander damage" : null;
    if (!reason) continue;
    p.lost = true;
    if (p.id !== YOU) log(s, `${p.name} loses the game (${reason}).`, "result");
    if (p.id === YOU) {
      endGame(s, `You lose the game (${reason}).`);
      return true;
    }
  }
  if (s.drewFromEmpty) {
    endGame(s, "You lose the game (drew from an empty library).");
    return true;
  }
  if (s.players.length > 1 && !opponents(s).length && !me.lost) {
    endGame(s, "All opponents are out. You win!");
    return true;
  }

  const commander = Object.values(s.cards).find((c) => c.askCommand);
  if (commander) {
    s.pending = { kind: "commander", title: `${nameOf(s, commander.id)} changed zones. Put it into the command zone?`, cardId: commander.id };
    return true;
  }

  const choosing = s.battlefield.find((id) => s.cards[id]!.askType);
  if (choosing) {
    s.pending = { kind: "creatureType", title: `${nameOf(s, choosing)}: choose a creature type`, cardId: choosing };
    return true;
  }

  const unattached = s.battlefield.find((id) => s.cards[id]!.askHost);
  if (unattached) {
    const c = s.cards[unattached]!;
    const enchant = scriptOf(s, c).enchant;
    const from = enchant ? legalTargets(s, enchant, c.controller, unattached, false).filter((id) => id !== unattached) : [];
    if (from.length) s.pending = { kind: "host", title: `${nameOf(s, unattached)} enters: choose what it enchants`, cardId: unattached, from, min: 1, max: 1 };
    else delete c.askHost;
    return true;
  }

  const dying: string[] = [];
  const toGraveyard: string[] = [];
  let changed = false;
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    const look = chars(s, c);
    if (c.unsized && (look.toughness ?? 0) > 0) delete c.unsized;
    const plus = c.counters["+1/+1"] ?? 0;
    const minus = c.counters["-1/-1"] ?? 0;
    if (plus && minus) {
      const n = Math.min(plus, minus);
      c.counters["+1/+1"] = plus - n;
      c.counters["-1/-1"] = minus - n;
      changed = true;
    }
    if (look.info.types.includes("creature") && look.toughness !== null && !hasUnknownToughness(s, c)) {
      if (look.toughness <= 0) toGraveyard.push(id);
      else if ((c.damage >= look.toughness || (c.deathtouched && c.damage > 0)) && !look.keywords.includes("indestructible")) dying.push(id);
    }
    if (look.info.types.includes("planeswalker") && (c.counters["loyalty"] ?? 0) <= 0) toGraveyard.push(id);
    if (look.info.subtypes.includes("aura") || c.aura) {
      const host = c.attachedTo ? s.cards[c.attachedTo] : null;
      const onPlayer = s.players.find((p) => p.id === c.attachedTo);
      const ok = onPlayer ? !onPlayer.lost : host ? host.zone === "battlefield" || (host.zone === "graveyard" && scriptOf(s, c).enchant?.kind === "graveyard") : c.loose;
      if (!ok) toGraveyard.push(id);
    } else if (c.attachedTo && s.cards[c.attachedTo]?.zone !== "battlefield") {
      c.attachedTo = null;
      changed = true;
    } else if (c.attachedTo && look.info.subtypes.includes("equipment") && !isType(s, s.cards[c.attachedTo]!, "creature")) {
      c.attachedTo = null;
      changed = true;
    }
    if (look.info.subtypes.includes("saga")) {
      const last = lastChapter(s, c);
      const busy = s.triggers.some((t) => t.cardId === id) || s.stack.some((t) => t.cardId === id) || s.resolution?.item.cardId === id;
      if (last && (c.counters["lore"] ?? 0) >= last && !busy) toGraveyard.push(id);
    }
  }
  const all = [...new Set([...dying, ...toGraveyard])];
  for (const id of all) {
    if (!s.cards[id]) continue;
    log(s, `${nameOf(s, id)} ${isType(s, s.cards[id]!, "creature") ? "dies" : "goes to the graveyard"}.`);
    moveCard(s, id, "graveyard", { batch: all });
  }
  if (all.length) return true;

  const legends = new Map<string, string[]>();
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    if (!isLegendary(s, c)) continue;
    const key = `${c.controller}:${nameOf(s, id)}`;
    legends.set(key, [...(legends.get(key) ?? []), id]);
  }
  for (const ids of legends.values()) {
    if (ids.length < 2) continue;
    s.pending = { kind: "legend", title: "Legend rule: choose the one to keep", from: ids, min: 1, max: 1 };
    return true;
  }
  return changed;
}

/** Runs everything that happens without a player decision, stopping at the next choice. */
export function settle(s: GameState) {
  if (s.mode !== "rules") return;
  for (let guard = 0; guard < 20000; guard++) {
    if (s.phase !== "playing" || s.pending) return;
    if (s.resolution) {
      runResolution(s);
      continue;
    }
    if (stateBasedActions(s)) continue;
    if (s.triggers.length) {
      for (const t of s.triggers) log(s, `Trigger: ${t.name}.`);
      s.stack.push(...s.triggers);
      s.triggers = [];
      continue;
    }
    const open = s.stack.findLast((i) => i.unannounced);
    if (open) {
      announce(s, open);
      continue;
    }
    // Nobody else can respond, so triggered abilities resolve straight away unless the player wants to stop at each.
    if (s.autoResolve !== false && s.stack.at(-1)?.kind === "triggered") {
      resolveTop(s);
      continue;
    }
    return;
  }
  throw new RuleError("This kept repeating without end, so it was stopped.");
}

// ---------------------------------------------------------------- answering

function checkPick(from: string[], min: number, max: number, ids: string[] | undefined): string[] {
  const list = ids ?? [];
  if (new Set(list).size !== list.length || list.some((id) => !from.includes(id))) throw new RuleError("That is not one of the choices.");
  if (list.length < min || list.length > max) throw new RuleError(min === max ? `Choose exactly ${min}.` : `Choose between ${min} and ${max}.`);
  return list;
}

export function answer(s: GameState, a: Answer) {
  const p = s.pending;
  if (!p) throw new RuleError("Nothing is waiting for a choice.");
  switch (p.kind) {
    case "cards":
      checkPick(p.from, p.min, p.max, a.ids);
      break;
    case "arrange": {
      const all = [...(a.top ?? []), ...(a.bottom ?? []), ...(a.graveyard ?? [])];
      if (all.length !== p.cards.length || new Set(all).size !== all.length || all.some((id) => !p.cards.includes(id))) throw new RuleError("Place every card once.");
      if ((a.bottom?.length && !p.allow.includes("bottom")) || (a.graveyard?.length && !p.allow.includes("graveyard"))) throw new RuleError("Those cards can't go there.");
      break;
    }
    case "yesno":
      if (typeof a.yes !== "boolean") throw new RuleError("Answer yes or no.");
      break;
    case "option": {
      const o = a.options ?? [];
      if (o.length < p.min || o.length > p.max || o.some((i) => !p.options[i])) throw new RuleError("Choose one of the options.");
      break;
    }
    case "name":
      if (!a.name?.trim()) throw new RuleError("Name a card.");
      break;
    case "manual":
      break;
    case "modes": {
      const item = s.stack.find((i) => i.id === p.stackId)!;
      const picks = [...new Set(a.options ?? [])].sort((x, y) => x - y);
      if (picks.length < p.min || picks.length > p.max || picks.some((i) => !p.options[i])) throw new RuleError(`Choose ${p.min === p.max ? p.min : `${p.min} to ${p.max}`}.`);
      const specs: TargetSpec[] = [];
      const effects: Effect[] = [];
      for (const i of picks) {
        const mode = item.modes!.options[i]!;
        effects.push(...shiftTargets(JSON.parse(JSON.stringify(mode.effects)) as Effect[], specs.length));
        specs.push(...mode.targets);
      }
      item.text = picks.map((i) => p.options[i]).join(" ");
      item.targetSpecs = specs;
      item.effects = effects;
      delete item.modes;
      s.pending = null;
      return;
    }
    case "targets": {
      const item = s.stack.find((i) => i.id === p.stackId)!;
      const targets = p.specs.map((spec, i) => {
        const t = a.targets?.[i] ?? null;
        if (!t) {
          if (spec.optional) return null;
          throw new RuleError(`Choose ${spec.text}.`);
        }
        if (!legalTargets(s, spec, item.controller, item.cardId).includes(t)) throw new RuleError(`${nameOf(s, t)} is not a legal ${spec.text}.`);
        return t;
      });
      item.targets = targets;
      delete item.unannounced;
      s.pending = null;
      log(s, `${item.name} targets ${targets.map((t) => nameOf(s, t)).join(", ")}.`);
      return;
    }
    case "commander": {
      const c = s.cards[p.cardId]!;
      delete c.askCommand;
      s.pending = null;
      if (a.yes) {
        moveCard(s, c.id, "command");
        log(s, `${nameOf(s, c.id)} goes to the command zone.`);
      }
      return;
    }
    case "creatureType": {
      const type = a.name?.trim();
      if (!type) throw new RuleError("Choose a creature type.");
      const c = s.cards[p.cardId]!;
      c.chosenType = type;
      delete c.askType;
      s.pending = null;
      log(s, `${nameOf(s, c.id)}: ${type}.`);
      return;
    }
    case "host": {
      const [host] = checkPick(p.from, 1, 1, a.ids);
      const c = s.cards[p.cardId]!;
      c.attachedTo = host!;
      delete c.askHost;
      s.pending = null;
      log(s, `${nameOf(s, c.id)} is attached to ${nameOf(s, host!)}.`);
      return;
    }
    case "legend": {
      const [keep] = checkPick(p.from, 1, 1, a.ids);
      s.pending = null;
      for (const id of p.from) if (id !== keep) moveCard(s, id, "graveyard", { batch: p.from });
      return;
    }
    case "handSize":
      checkPick(p.from, p.min, p.max, a.ids);
      s.pending = null;
      discardCards(s, a.ids!);
      return;
  }
  s.pending = null;
  if (s.resolution) s.resolution.answer = a;
}
