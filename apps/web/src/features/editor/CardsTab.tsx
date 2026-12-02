import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { parseTypeLine } from "@mdl/engine";
import type { CardDef } from "@mdl/engine";
import { Minus, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { CardImage, hoverProps, ManaText, useDebounced } from "../../components/cards.tsx";
import { Dialog, Field, Segmented, useMenu } from "../../components/ui.tsx";
import type { MenuItem } from "../../components/ui.tsx";
import { api, imageUrl } from "../../lib/api.ts";
import type { Board, CardInfo, Deck, DeckCard } from "../../lib/api.ts";
import { errorText, recall, remember, viewCard } from "../../lib/store.ts";
import type { DeckApi } from "./useDeck.ts";

type GroupBy = "type" | "role" | "cmc" | "category";
const TYPE_ORDER = ["Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Artifact", "Enchantment", "Land", "Other"];
const BOARD_NAMES: Record<Board, string> = { commander: "Commander", main: "Main deck", side: "Sideboard", maybe: "Maybeboard" };

const typeOf = (c: CardInfo) => {
  const t = parseTypeLine(c.def.faces[0]!.typeLine).types;
  // Lands first so that artifact lands count as lands, then the type players sort by.
  return ["land", "creature", "planeswalker", "battle", "instant", "sorcery", "artifact", "enchantment"].find((x) => t.includes(x))?.replace(/^./, (x) => x.toUpperCase()) ?? "Other";
};

export function CardsTab({ deck, d }: { deck: Deck; d: DeckApi }) {
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(250px,320px)_minmax(0,1fr)] @5xl:grid-cols-[320px_minmax(0,1fr)_270px]">
      <SearchPane deck={deck} d={d} />
      <div className="min-h-0 overflow-y-auto p-5">
        <List deck={deck} d={d} />
        <div className="mt-8 @5xl:hidden"><Stats deck={deck} /></div>
      </div>
      <aside className="hidden min-h-0 overflow-y-auto border-l border-line p-4 @5xl:block"><Stats deck={deck} /></aside>
    </div>
  );
}

// ---------------------------------------------------------------- finding cards

const ROLES: [string, string][] = [["Ramp", "otag:ramp"], ["Draw", "otag:card-advantage"], ["Removal", "otag:removal"], ["Board wipes", "otag:sweeper"], ["Tutors", "otag:tutor"], ["Counters", "otag:counterspell"], ["Recursion", "otag:recursion"], ["Lands", "t:land -t:basic"]];

function SearchPane({ deck, d }: { deck: Deck; d: DeckApi }) {
  const [text, setText] = useState("");
  const [order, setOrder] = useState("edhrec");
  const [help, setHelp] = useState(false);
  const [onlyLegal, setOnlyLegal] = useState(true);
  const menu = useMenu();
  const commanders = deck.cards.filter((c) => c.board === "commander");
  const identity = commanders.length ? [...new Set(commanders.flatMap((c) => deck.info[c.id]?.def.colorIdentity ?? []))].join("").toLowerCase() || "c" : null;
  const limits = [onlyLegal && deck.format !== "casual" ? `f:${deck.format}` : "", onlyLegal && identity && deck.format === "commander" ? `id<=${identity}` : ""].filter(Boolean).join(" ");
  const term = useDebounced(text.trim(), 250);
  const needCommander = deck.format === "commander" && !commanders.length;
  const query = term ? `(${term}) ${limits}` : needCommander ? "is:commander" : limits || "-t:basic";
  const q = useInfiniteQuery({
    queryKey: ["search", query, order], initialPageParam: 0, queryFn: ({ pageParam }) => api.search(query, { limit: 40, offset: pageParam, order }),
    getNextPageParam: (last, pages) => (pages.length * 40 < last.total ? pages.length * 40 : undefined), placeholderData: (p) => p,
  });
  const inDeck = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of deck.cards) if (c.board !== "maybe") m.set(c.id, (m.get(c.id) ?? 0) + c.qty);
    return m;
  }, [deck.cards]);
  const add = (c: CardInfo, board: Board) => void d.change([{ id: c.def.id, board, delta: 1 }]);
  const isCommander = (c: CardInfo) => /Legendary/.test(c.def.faces[0]!.typeLine) || /can be your commander/i.test(c.def.faces[0]!.oracleText);
  const results = q.data?.pages.flatMap((p) => p.cards) ?? [];

  return (
    <section className="flex min-h-0 flex-col border-r border-line" aria-label="Find cards">
      <div className="space-y-2 p-4 pb-2">
        <div className="relative">
          <Search size={16} className="absolute top-2.5 left-2.5 text-muted" aria-hidden />
          <input className="input pl-8" aria-label="Search cards" placeholder="Name, or t:creature o:sacrifice" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-1">
          {ROLES.map(([label, term]) => <button key={label} className="btn btn-sm" aria-pressed={text === term} onClick={() => setText(text === term ? "" : term)}>{label}</button>)}
        </div>
        <div className="flex items-center justify-between gap-2 text-sm">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={onlyLegal} onChange={(e) => setOnlyLegal(e.target.checked)} /> Only cards that fit</label>
          <select className="rounded border border-line bg-room px-1 py-0.5" aria-label="Sort results" value={order} onChange={(e) => setOrder(e.target.value)}>
            <option value="edhrec">Most played</option><option value="name">Name</option><option value="cmc">Mana value</option><option value="usd">Price</option>
          </select>
        </div>
        <p className="text-sm text-muted">
          {q.isError ? <span className="text-bad">{errorText(q.error)}</span> : needCommander && !term ? "Pick a commander to start." : `${(q.data?.pages[0]?.total ?? 0).toLocaleString()} cards.`}{" "}
          <button className="cursor-pointer underline" onClick={() => setHelp(true)}>Search help</button>
        </p>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto pb-4">
        {results.map((c) => {
          const n = inDeck.get(c.def.id) ?? 0;
          const asCommander = needCommander && isCommander(c);
          return (
            <li key={c.def.id} className="flex items-center gap-2 px-4 py-1 hover:bg-raised" {...hoverProps(c.def)}
              onContextMenu={(e) => { e.preventDefault(); menu.open(e, (["main", "commander", "side", "maybe"] as Board[]).map((b) => ({ label: `Add to ${BOARD_NAMES[b].toLowerCase()}`, run: () => add(c, b) }))); }}>
              <button className="min-w-0 flex-1 cursor-pointer text-left" onClick={() => viewCard(c.def)}>
                <span className="block truncate">{c.def.name}</span>
                <span className="block truncate text-sm text-muted">{c.typeLine}</span>
              </button>
              <span className="flex-none text-right text-sm">
                <ManaText text={c.def.faces[0]!.manaCost} />
                {c.usd !== null && <span className="block text-muted">${c.usd.toFixed(2)}</span>}
              </span>
              <button className={`btn btn-sm btn-icon ${n ? "border-gold" : ""}`} aria-label={asCommander ? `Set ${c.def.name} as commander` : `Add ${c.def.name}${n ? ` (${n} in deck)` : ""}`} title={asCommander ? "Set as commander" : "Add to deck"} onClick={() => add(c, asCommander ? "commander" : "main")}>
                {n || <Plus size={15} />}
              </button>
            </li>
          );
        })}
        {q.hasNextPage && <li className="p-3 text-center"><button className="btn btn-sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Show more</button></li>}
        {!q.isPending && !q.isError && !results.length && <li className="px-4 py-2 text-muted">No cards match. Try fewer words{onlyLegal ? ", or untick \"Only cards that fit\"" : ""}.</li>}
      </ul>
      {menu.element}
      {help && (
        <Dialog title="Search help" onClose={() => setHelp(false)}>
          <p className="mb-3">Type part of a name, or combine these, as on Scryfall:</p>
          <table className="w-full">
            <tbody>
              {[["t:goblin", "Type line contains goblin"], ['o:"draw a card"', "Rules text contains the phrase"], ["kw:flying", "Has the keyword"], ["c:ug", "Is blue and green (perhaps more)"], ["id<=bg", "Fits a black-green commander"], ["mv<=2", "Mana value 2 or less. Also pow, tou, usd"], ["otag:ramp", "Does a job: ramp, removal, sweeper, tutor, recursion, counterspell"],
                ["is:commander", "Can be a commander. Also is:gamechanger, is:mdfc"], ["f:modern", "Legal in a format"], ["-t:legendary", "Not legendary"], ["t:elf or t:druid", "Either one. Use brackets to group"]].map(([a, b]) => <tr key={a} className="border-t border-line"><td className="py-1 pr-4 font-medium whitespace-nowrap">{a}</td><td>{b}</td></tr>)}
            </tbody>
          </table>
        </Dialog>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the deck list

function List({ deck, d }: { deck: Deck; d: DeckApi }) {
  const [by, setBy] = useState<GroupBy>(recall("groupBy", "type") as GroupBy);
  const [view, setView] = useState<"list" | "pictures">(recall("deckView", "list") as "list" | "pictures");
  const menu = useMenu();
  const [prints, setPrints] = useState<DeckCard | null>(null);
  const [category, setCategory] = useState<DeckCard | null>(null);

  const groups = useMemo(() => {
    const out: { title: string; cards: DeckCard[] }[] = [];
    const sort = (l: DeckCard[]) => [...l].sort((a, b) => deck.info[a.id]!.def.cmc - deck.info[b.id]!.def.cmc || deck.info[a.id]!.def.name.localeCompare(deck.info[b.id]!.def.name));
    const known = deck.cards.filter((c) => deck.info[c.id]);
    const of = (b: Board) => known.filter((c) => c.board === b);
    if (of("commander").length) out.push({ title: BOARD_NAMES.commander, cards: sort(of("commander")) });
    const map = new Map<string, DeckCard[]>();
    for (const c of of("main")) {
      const info = deck.info[c.id]!;
      const key = by === "type" ? typeOf(info) : by === "cmc" ? (typeOf(info) === "Land" ? "Lands" : `Mana value ${info.def.cmc}`) : by === "category" ? (c.category ?? "No category") : (deck.roles[c.id]?.[0] ?? "Other");
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    const rank = (k: string) => (by === "type" ? TYPE_ORDER.indexOf(k) : /^(Lands|Other|No category)$/.test(k) ? 999 : 0);
    for (const [title, cards] of [...map].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true }))) out.push({ title, cards: sort(cards) });
    for (const b of ["side", "maybe"] as const) if (of(b).length) out.push({ title: BOARD_NAMES[b], cards: sort(of(b)) });
    return out;
  }, [deck, by]);

  const name = (c: DeckCard) => deck.info[c.id]!.def.name;
  const moveTo = (c: DeckCard, board: Board) => void d.change([{ id: c.id, board: c.board, delta: -1 }, { id: c.id, board, delta: 1 }], `Moved ${name(c)} to ${BOARD_NAMES[board].toLowerCase()}.`);
  const items = (c: DeckCard): MenuItem[] => [
    { label: "View card", run: () => viewCard(deck.info[c.id]!.def) },
    { label: "Add one", run: () => void d.change([{ id: c.id, board: c.board, delta: 1 }]) },
    { label: "Remove one", run: () => void d.change([{ id: c.id, board: c.board, delta: -1 }], `Removed ${name(c)}.`) },
    { label: "Choose picture", run: () => setPrints(c) },
    { label: "Set category", run: () => setCategory(c) },
    { label: "Move to", heading: true },
    ...(["main", "commander", "side", "maybe"] as Board[]).filter((b) => b !== c.board).map((b) => ({ label: BOARD_NAMES[b], run: () => moveTo(c, b) })),
  ];
  const shown = (c: DeckCard): CardDef => {
    const def = deck.info[c.id]!.def;
    return c.print ? { ...def, imageId: c.print } : def;
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="font-bold">{deck.stats.total} cards</span>
        <label className="ml-auto flex items-center gap-2 text-muted">Group by
          <select className="input w-auto text-fg" value={by} onChange={(e) => { setBy(e.target.value as GroupBy); remember("groupBy", e.target.value); }}>
            <option value="type">Type</option><option value="role">Role</option><option value="cmc">Mana value</option><option value="category">Category</option>
          </select>
        </label>
        <Segmented label="View" value={view} onChange={(v) => { setView(v); remember("deckView", v); }} options={[{ value: "list", label: "List" }, { value: "pictures", label: "Pictures" }]} />
      </div>
      {!groups.length && <p className="max-w-md text-muted">This deck is empty. Search on the left and press + to add cards, or ask Claude to draft a list.</p>}
      <div className={view === "list" ? "columns-[270px] gap-6" : "space-y-6"}>
        {groups.map((g) => (
          <section key={g.title} className="mb-5 break-inside-avoid">
            <h3 className="mb-1 border-b border-line pb-0.5 font-bold">{g.title} <span className="font-normal text-muted">{g.cards.reduce((n, c) => n + c.qty, 0)}</span></h3>
            {view === "list" ? (
              <ul>
                {g.cards.map((c) => {
                  const info = deck.info[c.id]!;
                  return (
                    <li key={c.board + c.id} className="group flex items-center gap-2 rounded px-1 hover:bg-raised" onContextMenu={(e) => { e.preventDefault(); menu.open(e, items(c)); }} {...hoverProps(shown(c))}>
                      <span className="w-5 flex-none text-right text-muted">{c.qty}</span>
                      <button className="min-w-0 flex-1 cursor-pointer truncate py-0.5 text-left" onClick={(e) => menu.open(e, items(c))}>
                        {info.def.name}
                        {info.automation.level !== "auto" && <span className="ml-1.5 text-sm text-muted" title="Some of this card is resolved by hand in Rules mode">{info.automation.level === "manual" ? "manual" : "part manual"}</span>}
                      </button>
                      <span className="hidden flex-none group-focus-within:flex group-hover:flex">
                        <button className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove one ${info.def.name}`} onClick={() => void d.change([{ id: c.id, board: c.board, delta: -1 }], `Removed ${info.def.name}.`)}><Minus size={14} /></button>
                        <button className="btn btn-quiet btn-icon btn-sm" aria-label={`Add one ${info.def.name}`} onClick={() => void d.change([{ id: c.id, board: c.board, delta: 1 }])}><Plus size={14} /></button>
                      </span>
                      <span className="flex-none group-hover:hidden"><ManaText text={info.def.faces[0]!.manaCost} /></span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2 pt-1">
                {g.cards.map((c) => (
                  <button key={c.board + c.id} className="card w-full cursor-pointer" aria-label={`${c.qty} ${name(c)}`} onClick={(e) => menu.open(e, items(c))} onContextMenu={(e) => { e.preventDefault(); menu.open(e, items(c)); }}>
                    <CardImage def={shown(c)} />
                    {c.qty > 1 && <span className="badge top-1 left-1">{c.qty}</span>}
                  </button>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
      {menu.element}
      {prints && <Prints card={prints} info={deck.info[prints.id]!} onClose={() => setPrints(null)} onPick={(print) => void d.update((l) => l.map((x) => (x.id === prints.id ? { ...x, print } : x))).then(() => setPrints(null))} />}
      {category && (
        <CategoryDialog
          name={name(category)} start={category.category ?? ""} known={[...new Set(deck.cards.map((c) => c.category).filter((x): x is string => !!x))].sort()} onClose={() => setCategory(null)}
          onSave={(value) => void d.update((l) => l.map((x) => {
            if (x.id !== category.id || x.board !== category.board) return x;
            const { category: _, ...rest } = x;
            return value ? { ...rest, category: value } : rest;
          })).then(() => setCategory(null))}
        />
      )}
    </>
  );
}

function CategoryDialog({ name, start, known, onSave, onClose }: { name: string; start: string; known: string[]; onSave: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(start);
  return (
    <Dialog title={`Category for ${name}`} onClose={onClose} width={420} footer={<button className="btn btn-primary" onClick={() => onSave(v.trim())}>Save</button>}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(v.trim()); }}>
        <Field label="Category" hint="Leave empty for none. Group the list by category to see them."><input className="input" list="categories" autoFocus maxLength={60} value={v} onChange={(e) => setV(e.target.value)} /></Field>
        <datalist id="categories">{known.map((k) => <option key={k} value={k} />)}</datalist>
      </form>
    </Dialog>
  );
}

function Prints({ card, info, onPick, onClose }: { card: DeckCard; info: CardInfo; onPick: (id: string) => void; onClose: () => void }) {
  const q = useQuery({ queryKey: ["prints", card.id], queryFn: () => api.prints(card.id), staleTime: Infinity });
  return (
    <Dialog title={`Pictures of ${info.def.name}`} onClose={onClose} width={900}>
      {q.isError ? <p>{errorText(q.error)}</p> : !q.data ? <p className="text-muted">Loading…</p> : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4">
          {q.data.map((p) => (
            <button key={p.id} className="cursor-pointer text-left" onClick={() => onPick(p.id)}>
              <span className={`card block ${p.id === (card.print ?? info.def.imageId) ? "ring-3 ring-gold" : ""}`}><img src={imageUrl(p.id)} alt="" loading="lazy" /></span>
              <span className="mt-1 block text-sm leading-tight">{p.setName} <span className="text-muted">{p.released.slice(0, 4)}{p.usd ? `, $${p.usd}` : ""}</span></span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- statistics

function Stats({ deck }: { deck: Deck }) {
  const s = deck.stats;
  const top = Math.max(1, ...s.curve);
  const colors = (["W", "U", "B", "R", "G"] as const).filter((c) => s.pips[c] || s.sources[c]);
  const playable = s.automation.auto + s.automation.partial + s.automation.manual;
  return (
    <div className="max-w-md space-y-6">
      <section>
        <h3 className="mb-2 font-bold">Mana curve</h3>
        <div className="flex h-28 items-end gap-1" role="img" aria-label={`Spells by mana value: ${s.curve.map((n, i) => `${i === 7 ? "7 or more" : i}: ${n}`).join(", ")}`}>
          {s.curve.map((n, i) => (
            <div key={i} className="flex h-full flex-1 flex-col items-center justify-end">
              <span className="text-sm">{n || ""}</span>
              <div className="w-full rounded-t-sm bg-teal" style={{ height: `${(n / top) * 70}%` }} />
              <span className="mt-0.5 text-sm text-muted">{i === 7 ? "7+" : i}</span>
            </div>
          ))}
        </div>
        <p className="mt-1 text-muted">Average {s.averageCmc.toFixed(2)} without lands</p>
      </section>
      {colors.length > 0 && (
        <section>
          <h3 className="mb-1 font-bold">Colours</h3>
          <table className="w-full"><thead><tr className="text-left text-muted"><th className="font-medium">Colour</th><th className="text-right font-medium">Symbols</th><th className="text-right font-medium">Sources</th></tr></thead>
            <tbody>{colors.map((c) => <tr key={c} className="border-t border-line"><td className="py-0.5"><ManaText text={`{${c}}`} /></td><td className="text-right">{s.pips[c]}</td><td className="text-right">{s.sources[c]}</td></tr>)}</tbody></table>
        </section>
      )}
      <section>
        <h3 className="mb-1 font-bold">Roles</h3>
        <table className="w-full"><tbody>{Object.entries(s.roles).sort(([, a], [, b]) => b - a).map(([k, n]) => <tr key={k} className="border-t border-line first:border-0"><td className="py-0.5">{k}</td><td className="text-right">{n}</td></tr>)}</tbody></table>
      </section>
      <section>
        <h3 className="mb-1 font-bold">Price</h3>
        <p>About ${s.usd.toFixed(2)}{s.unpriced ? `, with ${s.unpriced} unpriced` : ""}</p>
      </section>
      {playable > 0 && (
        <section>
          <h3 className="mb-1 font-bold">Rules mode</h3>
          <p>{s.automation.auto} of {playable} cards are fully automatic, {s.automation.partial} partly. You resolve the other {s.automation.manual} by hand, or with Claude.</p>
        </section>
      )}
    </div>
  );
}
