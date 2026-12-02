import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { CardLink, ManaText } from "../../components/cards.tsx";
import { Failure, Loading } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import type { Comparison, DeckChange, DeckStats } from "../../lib/api.ts";
import { askClaude, errorText, go } from "../../lib/store.ts";

export function Compare({ a, b }: { a: string; b: string }) {
  const q = useQuery({ queryKey: ["compare", a, b], queryFn: () => api.compare(a, b), staleTime: 0 });
  const decks = useQuery({ queryKey: ["decks"], queryFn: api.decks });
  if (q.isError) return <Failure text={errorText(q.error)} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  const c = q.data;
  const roles = [...new Set([...Object.keys(c.statsA.roles), ...Object.keys(c.statsB.roles)])].filter((r) => r !== "Lands").sort();
  const rows: [string, (s: DeckStats) => number, string?][] = [
    ["Cards", (s) => s.total], ["Lands", (s) => s.types["land"] ?? 0], ["Average mana value", (s) => s.averageCmc], ["Price", (s) => s.usd, "$"],
    ...roles.map((r) => [r, (s: DeckStats) => s.roles[r] ?? 0] as [string, (s: DeckStats) => number]),
  ];
  const pick = (value: string, other: string, onChange: (id: string) => void, label: string) => (
    <select className="input text-lg font-bold" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {(decks.data ?? [{ id: c.a.id, name: c.a.name }, { id: c.b.id, name: c.b.name }]).filter((d) => d.id !== other).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
    </select>
  );
  return (
    <div className="mx-auto max-w-5xl p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Compare decks</h1>
        <button className="btn" onClick={() => askClaude(`Compare "${c.a.name}" and "${c.b.name}". Which differences matter most, and when would you pick each?`)}>Ask Claude about this</button>
      </div>
      <div className="mb-6 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        {pick(a, b, (id) => go(`compare/${id}/${b}`), "First deck")}
        <button className="btn btn-icon" aria-label="Swap sides" onClick={() => go(`compare/${b}/${a}`)}><ArrowLeftRight size={16} /></button>
        {pick(b, a, (id) => go(`compare/${a}/${id}`), "Second deck")}
      </div>
      <div className="mb-8 grid gap-6 md:grid-cols-2">
        <Only title={`Only in ${c.a.name}`} list={c.onlyA} c={c} />
        <Only title={`Only in ${c.b.name}`} list={c.onlyB} c={c} />
      </div>
      <table className="w-full max-w-2xl">
        <thead><tr className="text-left text-muted"><th className="py-1 font-medium">Measure</th><th className="text-right font-medium">{c.a.name}</th><th className="text-right font-medium">{c.b.name}</th></tr></thead>
        <tbody>
          {rows.map(([label, get, unit]) => {
            const x = get(c.statsA);
            const y = get(c.statsB);
            const show = (n: number) => (unit ? `${unit}${n.toFixed(2)}` : n);
            return <tr key={label} className="border-t border-line"><td className="py-1">{label}</td><td className={`text-right ${x !== y ? "font-bold" : ""}`}>{show(x)}</td><td className={`text-right ${x !== y ? "font-bold" : ""}`}>{show(y)}</td></tr>;
          })}
        </tbody>
      </table>
      <p className="mt-2 text-sm text-muted">Roles come from community tags, so treat them as approximate.</p>
    </div>
  );
}

function Only({ title, list, c }: { title: string; list: DeckChange[]; c: Comparison }) {
  const total = list.reduce((n, x) => n + x.delta, 0);
  const sorted = [...list].sort((x, y) => (c.info[x.id]?.def.cmc ?? 0) - (c.info[y.id]?.def.cmc ?? 0) || (c.info[x.id]?.def.name ?? "").localeCompare(c.info[y.id]?.def.name ?? ""));
  return (
    <section className="panel p-4">
      <h2 className="mb-2 font-bold">{title} <span className="font-normal text-muted">{total}</span></h2>
      {!list.length && <p className="text-muted">Nothing. Every card is in the other deck too.</p>}
      <ul>
        {sorted.map((x) => {
          const i = c.info[x.id];
          return i && <li key={`${x.board}${x.id}`} className="flex items-center justify-between gap-3 py-0.5"><span>{x.delta} <CardLink def={i.def} /></span><ManaText text={i.def.faces[0]!.manaCost} /></li>;
        })}
      </ul>
    </section>
  );
}
