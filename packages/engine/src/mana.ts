import { COLORS, MANA_TYPES } from "./types.ts";
import type { ManaType, Pool } from "./types.ts";

/** One coloured (or hybrid / Phyrexian) symbol: any listed way of paying it works. */
export interface Pip {
  colors: ManaType[];
  /** {2/W}: may be paid with this much generic mana instead. */
  generic?: number;
  /** {W/P}: may be paid with 2 life instead. */
  life?: number;
}

export interface ManaCost {
  generic: number;
  pips: Pip[];
  x: number;
}

export const emptyPool = (): Pool => ({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 });
export const poolTotal = (p: Pool) => MANA_TYPES.reduce((n, t) => n + p[t], 0);

export function parseManaCost(cost: string): ManaCost {
  const out: ManaCost = { generic: 0, pips: [], x: 0 };
  for (const m of cost.matchAll(/\{([^}]+)\}/g)) {
    const sym = m[1]!.toUpperCase();
    if (/^\d+$/.test(sym)) out.generic += Number(sym);
    else if (sym === "X") out.x += 1;
    else if (sym === "S") out.generic += 1; // snow mana is treated as generic
    else {
      const pip: Pip = { colors: [] };
      for (const part of sym.split("/")) {
        if (part === "P") pip.life = 2;
        else if (/^\d+$/.test(part)) pip.generic = Number(part);
        else if ((MANA_TYPES as string[]).includes(part)) pip.colors.push(part as ManaType);
      }
      if (pip.colors.length) out.pips.push(pip);
    }
  }
  return out;
}

export function manaValue(cost: string, x = 0): number {
  const c = parseManaCost(cost);
  return c.generic + c.x * x + c.pips.reduce((n, p) => n + (p.generic ?? 1), 0);
}

/** One way of getting mana out of a permanent. A permanent with several options appears several times. */
export interface ManaSource {
  id: string;
  ability: number;
  option: number;
  produces: ManaType[];
  /** Higher = use later (costs life, sacrifices itself, ...). */
  penalty: number;
}

export interface Payment {
  sources: ManaSource[];
  spend: Pool;
  life: number;
}

/**
 * Finds a way to pay `cost` from the pool plus untapped sources, or null.
 * Coloured symbols are assigned first from the least flexible source, so flexible lands stay available.
 */
export function solvePayment(cost: ManaCost, x: number, pool: Pool, sources: ManaSource[], life: number): Payment | null {
  const flexibility = new Map<string, number>();
  for (const s of sources) {
    const colors = new Set(sources.filter((o) => o.id === s.id).flatMap((o) => o.produces));
    flexibility.set(s.id, colors.size);
  }
  const ordered = [...sources].sort(
    (a, b) => a.penalty - b.penalty || flexibility.get(a.id)! - flexibility.get(b.id)! || a.produces.length - b.produces.length,
  );
  const pips = [...cost.pips].sort((a, b) => a.colors.length - b.colors.length);
  const spend = emptyPool();
  const left: Pool = { ...pool };
  const used: ManaSource[] = [];
  const usedIds = new Set<string>();
  let lifePaid = 0;
  let nodes = 0;

  const take = (t: ManaType) => {
    left[t]--;
    spend[t]++;
  };
  const untake = (t: ManaType) => {
    left[t]++;
    spend[t]--;
  };
  const activate = (s: ManaSource) => {
    used.push(s);
    usedIds.add(s.id);
    for (const t of s.produces) left[t]++;
  };
  const deactivate = (s: ManaSource) => {
    used.pop();
    usedIds.delete(s.id);
    for (const t of s.produces) left[t]--;
  };

  function payGeneric(n: number): boolean {
    if (n <= 0) return true;
    if (++nodes > 20000) return false;
    // Spend floating mana first: colourless, then whichever colour there is most of.
    const order: ManaType[] = ["C", ...[...COLORS].sort((a, b) => left[b] - left[a])];
    const t = order.find((m) => left[m] > 0);
    if (t) {
      take(t);
      if (payGeneric(n - 1)) return true;
      untake(t);
      return false;
    }
    // Prefer sources that do not waste mana, then colourless ones, so coloured mana stays available.
    const wastes = (s: ManaSource) => Number(s.produces.length > n);
    const coloured = (s: ManaSource) => Number(flexibility.get(s.id)! > 1 || s.produces.some((m) => m !== "C"));
    const candidates = ordered
      .filter((s) => !usedIds.has(s.id))
      .sort((a, b) => a.penalty - b.penalty || wastes(a) - wastes(b) || coloured(a) - coloured(b) || b.produces.length - a.produces.length);
    const tried = new Set<string>();
    for (const s of candidates) {
      if (tried.has(s.id)) continue;
      tried.add(s.id);
      activate(s);
      if (payGeneric(n)) return true;
      deactivate(s);
    }
    return false;
  }

  function payPips(i: number, generic: number): boolean {
    if (i === pips.length) return payGeneric(generic);
    if (++nodes > 20000) return false;
    const pip = pips[i]!;
    for (const c of pip.colors) {
      if (left[c] > 0) {
        take(c);
        if (payPips(i + 1, generic)) return true;
        untake(c);
      }
    }
    for (const s of ordered) {
      if (usedIds.has(s.id)) continue;
      const c = pip.colors.find((col) => s.produces.includes(col));
      if (!c) continue;
      activate(s);
      take(c);
      if (payPips(i + 1, generic)) return true;
      untake(c);
      deactivate(s);
    }
    if (pip.generic && payPips(i + 1, generic + pip.generic)) return true;
    if (pip.life && life - lifePaid >= pip.life) {
      lifePaid += pip.life;
      if (payPips(i + 1, generic)) return true;
      lifePaid -= pip.life;
    }
    return false;
  }

  return payPips(0, Math.max(0, cost.generic + cost.x * x)) ? { sources: used, spend, life: lifePaid } : null;
}
