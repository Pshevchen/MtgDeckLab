/** Seeded random numbers (mulberry32). The state is one integer kept in the game, so shuffles can be replayed. */
export function makeRng(holder: { rng: number }) {
  const random = () => {
    const s = (holder.rng + 0x6d2b79f5) | 0;
    holder.rng = s;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(random() * n);
  const shuffle = <T>(items: T[]): T[] => {
    for (let i = items.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [items[i], items[j]] = [items[j]!, items[i]!];
    }
    return items;
  };
  return { random, int, shuffle };
}
