// Turn structure and combat. Opponents are dummies: they never take turns, so after your cleanup comes your next untap.

import { emptyPool } from "../mana.ts";
import type { Card, GameState } from "../types.ts";
import { RuleError, STEPS, YOU } from "../types.ts";
import { chars, isType, nameOf, scriptOf, typesOf, you } from "./chars.ts";
import { addLore, dealDamage, draw, fire, log, moveCard } from "./core.ts";
import { settle, stateBasedActions } from "./resolve.ts";

const idle = (s: GameState) => !s.pending && !s.stack.length && !s.triggers.length && !s.resolution;

export function beginTurn(s: GameState) {
  s.turn++;
  if (s.extraTurns > 0) {
    s.extraTurns--;
    log(s, `Turn ${s.turn} (extra turn)`, "turn");
  } else log(s, `Turn ${s.turn}`, "turn");
  s.landsPlayed = 0;
  s.spellsCast = 0;
  s.step = "untap";
  s.pool = emptyPool();
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    c.usedAbilities = [];
    if (c.controller !== YOU) continue;
    c.sick = false;
    if (s.mode === "rules" && staysTapped(s, c)) continue;
    c.tapped = false;
  }
}

function staysTapped(s: GameState, c: Card): boolean {
  if (scriptOf(s, c).statics.some((x) => x.kind === "noUntap" && !x.affects)) return true;
  return s.battlefield.some((id) => s.cards[id]!.attachedTo === c.id && scriptOf(s, s.cards[id]!).statics.some((x) => x.kind === "noUntap" && x.affects === "attached"));
}

export function endOfTurnCleanup(s: GameState) {
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    c.damage = 0;
    c.deathtouched = false;
    if (c.mods.some((m) => m.untilEndOfTurn)) c.mods = c.mods.filter((m) => !m.untilEndOfTurn);
  }
}

export function clearCombat(s: GameState) {
  for (const id of s.battlefield) {
    const c = s.cards[id]!;
    c.attacking = null;
    c.blocking = null;
    c.blocked = false;
  }
}

const attackers = (s: GameState) => s.battlefield.map((id) => s.cards[id]!).filter((c) => c.attacking);

/** Moves to the next step, carrying on through steps where nothing happens. */
export function advance(s: GameState) {
  if (s.stack.length) throw new RuleError("Resolve the stack first.");
  if (s.pending) throw new RuleError("Finish the current choice first.");
  for (let guard = 0; guard < 20; guard++) {
    let next = STEPS[(STEPS.indexOf(s.step) + 1) % STEPS.length]!;
    if (s.step === "cleanup") {
      beginTurn(s);
      continue;
    }
    if (next === "blockers" && !attackers(s).length) next = "endCombat";
    s.pool = emptyPool();
    s.step = next;
    switch (next) {
      case "upkeep":
        fire(s, "upkeep");
        break;
      case "draw":
        if (s.turn > 1 || s.drawOnFirstTurn) {
          const got = draw(s, 1);
          if (got.length) log(s, `Drew ${nameOf(s, got[0]!)} for the turn.`);
        }
        fire(s, "drawStep");
        break;
      case "main1":
        for (const id of [...s.battlefield]) {
          const c = s.cards[id]!;
          if (c.controller === YOU && typesOf(s, c).subtypes.includes("saga")) addLore(s, c);
        }
        fire(s, "main1");
        break;
      case "combat":
        fire(s, "combat");
        break;
      case "damage":
        combatDamage(s);
        break;
      case "endCombat":
        clearCombat(s);
        break;
      case "end":
        fire(s, "end");
        break;
      case "cleanup": {
        endOfTurnCleanup(s);
        const hand = you(s).zones.hand;
        const noMax = s.battlefield.some((id) => s.cards[id]!.controller === YOU && scriptOf(s, s.cards[id]!).statics.some((x) => x.kind === "noMaxHand"));
        if (!noMax && hand.length > 7) {
          const n = hand.length - 7;
          s.pending = { kind: "handSize", title: `Discard down to 7 (${n})`, from: [...hand], min: n, max: n };
        }
        break;
      }
    }
    settle(s);
    if (s.phase === "over" || !idle(s)) return;
    if (["main1", "main2", "end", "blockers"].includes(next)) return;
    if (next === "attackers" && canAttackAtAll(s)) return;
  }
}

/** Runs to the next turn's first main phase, stopping early if anything needs you. */
export function nextTurn(s: GameState) {
  const turn = s.turn;
  for (let guard = 0; guard < 30; guard++) {
    advance(s);
    if (s.phase === "over" || !idle(s)) return;
    if (s.turn > turn && s.step === "main1") return;
  }
}

export const attackReason = (s: GameState, c: Card): string | null => {
  if (c.controller !== YOU || c.zone !== "battlefield" || !isType(s, c, "creature")) return "Only your creatures can attack.";
  if (c.tapped) return "It is tapped.";
  const kw = chars(s, c).keywords;
  if (c.sick && !kw.includes("haste")) return "It has summoning sickness.";
  if (kw.includes("defender")) return "It has defender.";
  return null;
};

const canAttackAtAll = (s: GameState) => s.battlefield.some((id) => !attackReason(s, s.cards[id]!));

export function declareAttackers(s: GameState, attacks: Record<string, string>, force: boolean) {
  if (!force) {
    if (s.step !== "attackers") throw new RuleError("Attackers are declared in the declare attackers step.");
    if (attackers(s).length) throw new RuleError("Attackers were already declared.");
    if (s.stack.length || s.pending) throw new RuleError("Finish what is on the stack first.");
  }
  const entries = Object.entries(attacks);
  for (const [id, target] of entries) {
    const c = s.cards[id];
    if (!c) throw new RuleError("That creature is gone.");
    const reason = attackReason(s, c);
    if (reason && !force) throw new RuleError(`${nameOf(s, id)} can't attack: ${reason}`);
    const okTarget = s.players.some((p) => p.id === target && p.id !== YOU && !p.lost) || (s.cards[target]?.controller !== YOU && s.cards[target]?.zone === "battlefield");
    if (!okTarget) throw new RuleError("Choose an opponent to attack.");
  }
  if (!entries.length) return;
  for (const [id, target] of entries) {
    const c = s.cards[id]!;
    c.attacking = target;
    if (!chars(s, c).keywords.includes("vigilance")) c.tapped = true;
  }
  log(s, `Attacking: ${entries.map(([id, t]) => `${nameOf(s, id)} → ${nameOf(s, t)}`).join(", ")}.`);
  for (const [id] of entries) fire(s, "attacks", { card: s.cards[id]! });
  fire(s, "youAttack");
}

/** Blocks are chosen by you on behalf of the dummies: blocker id → attacker id. */
export function declareBlockers(s: GameState, blocks: Record<string, string>, force: boolean) {
  if (s.step !== "blockers" && !force) throw new RuleError("Blockers are declared in the declare blockers step.");
  const perAttacker = new Map<string, number>();
  for (const [b, a] of Object.entries(blocks)) {
    const blocker = s.cards[b];
    const attacker = s.cards[a];
    if (!blocker || !attacker?.attacking) throw new RuleError("That is not a legal block.");
    perAttacker.set(a, (perAttacker.get(a) ?? 0) + 1);
    if (force) continue;
    const ak = chars(s, attacker).keywords;
    const bk = chars(s, blocker).keywords;
    if (!isType(s, blocker, "creature") || blocker.controller === YOU) throw new RuleError("Only opponents' creatures can block.");
    if (blocker.tapped) throw new RuleError(`${nameOf(s, b)} is tapped.`);
    const defender = s.cards[attacker.attacking]?.controller ?? attacker.attacking;
    if (blocker.controller !== defender) throw new RuleError(`${nameOf(s, b)} isn't controlled by the player being attacked.`);
    if (ak.includes("flying") && !bk.includes("flying") && !bk.includes("reach")) throw new RuleError(`${nameOf(s, a)} has flying.`);
    if (ak.includes("unblockable")) throw new RuleError(`${nameOf(s, a)} can't be blocked.`);
  }
  if (!force) {
    for (const [a, n] of perAttacker) if (n < 2 && chars(s, s.cards[a]!).keywords.includes("menace")) throw new RuleError(`${nameOf(s, a)} has menace and needs two blockers.`);
  }
  for (const id of s.battlefield) {
    s.cards[id]!.blocking = null;
    s.cards[id]!.blocked = false;
  }
  for (const [b, a] of Object.entries(blocks)) {
    s.cards[b]!.blocking = a;
    s.cards[a]!.blocked = true;
  }
  if (Object.keys(blocks).length) log(s, `Blocks: ${Object.entries(blocks).map(([b, a]) => `${nameOf(s, b)} blocks ${nameOf(s, a)}`).join(", ")}.`);
}

function combatDamage(s: GameState) {
  const strikesFirst = (c: Card) => chars(s, c).keywords.some((k) => k === "first strike" || k === "double strike");
  const fighters = s.battlefield.filter((id) => s.cards[id]!.attacking || s.cards[id]!.blocking);
  const firstStrikers = new Set(fighters.filter((id) => strikesFirst(s.cards[id]!)));
  if (firstStrikers.size) {
    damagePass(s, (c) => firstStrikers.has(c.id));
    while (stateBasedActions(s) && s.phase === "playing" && !s.pending);
    if (s.phase === "over") return;
  }
  damagePass(s, (c) => !firstStrikers.has(c.id) || chars(s, c).keywords.includes("double strike"));
}

function damagePass(s: GameState, deals: (c: Card) => boolean) {
  // Work everything out first: combat damage is dealt simultaneously.
  const hits: { from: string; to: string; n: number }[] = [];
  for (const a of attackers(s)) {
    const blockers = s.battlefield.filter((id) => s.cards[id]!.blocking === a.id);
    if (deals(a)) {
      const look = chars(s, a);
      let left = Math.max(0, look.power ?? 0);
      const trample = look.keywords.includes("trample");
      if (!a.blocked) hits.push({ from: a.id, to: a.attacking!, n: left });
      else {
        blockers.forEach((b, i) => {
          const c = s.cards[b]!;
          const need = look.keywords.includes("deathtouch") ? Math.min(1, left) : Math.max(0, (chars(s, c).toughness ?? 0) - c.damage);
          const n = i === blockers.length - 1 && !trample ? left : Math.min(left, need);
          hits.push({ from: a.id, to: b, n });
          left -= n;
        });
        if (trample && left > 0) hits.push({ from: a.id, to: a.attacking!, n: left });
      }
    }
    for (const b of blockers) {
      const c = s.cards[b]!;
      if (deals(c)) hits.push({ from: b, to: a.id, n: Math.max(0, chars(s, c).power ?? 0) });
    }
  }
  for (const h of hits) {
    if (!h.n) continue;
    dealDamage(s, h.from, h.to, h.n, true);
    log(s, `${nameOf(s, h.from)} deals ${h.n} to ${nameOf(s, h.to)}.`);
  }
}

// ---------------------------------------------------------------- tabletop turns

/** No rules: untap everything you control, draw, and start the next turn. */
export function tabletopNextTurn(s: GameState) {
  endOfTurnCleanup(s);
  clearCombat(s);
  beginTurn(s);
  const got = draw(s, 1);
  s.drewFromEmpty = false;
  if (got.length) log(s, `Drew ${nameOf(s, got[0]!)}.`);
  s.step = "main1";
}

/** Leaving rules mode: drop anything half-finished so the table is free to use. */
export function releaseRules(s: GameState) {
  const spell = s.resolution?.item;
  s.pending = null;
  s.resolution = null;
  s.triggers = [];
  if (spell?.kind === "spell" && s.cards[spell.cardId]?.zone === "stack" && !spell.isCopy) {
    s.stack.push({ ...spell, unannounced: false });
  }
  s.stack = s.stack.filter((i) => i.kind === "spell" && !i.isCopy);
  for (const i of s.stack) delete i.unannounced;
  for (const c of Object.values(s.cards)) delete c.askCommand;
  s.drewFromEmpty = false;
}

export { moveCard };
