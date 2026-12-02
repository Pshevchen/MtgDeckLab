import { useQuery, useQueryClient } from "@tanstack/react-query";
import { scenarioSchema } from "@mdl/engine";
import type { ManaType, Scenario } from "@mdl/engine";
import { ArrowDown, ArrowUp, Play, Plus, X } from "lucide-react";
import { useState } from "react";
import { CardLink, CardPicker, Mana, ManaText } from "../../components/cards.tsx";
import { Confirm, Dialog, Failure, Field } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import type { CardInfo, Combo, Deck, SavedScenario } from "../../lib/api.ts";
import { errorText, showError, toast } from "../../lib/store.ts";
import { StartGame } from "../table/StartGame.tsx";

interface Draft {
  id: string | null;
  name: string;
  notes: string;
  scenario: Scenario;
}
const blank = (): Draft => ({ id: null, name: "", notes: "", scenario: scenarioSchema.parse({}) });

export function Scenarios({ deck }: { deck: Deck }) {
  const q = useQuery({ queryKey: ["scenarios", deck.id], queryFn: () => api.scenarios(deck.id) });
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [playing, setPlaying] = useState<SavedScenario | null>(null);
  const [deleting, setDeleting] = useState<SavedScenario | null>(null);
  const nameOf = (id: string) => deck.info[id]?.def.name ?? "a card no longer in the deck";

  const describe = (s: Scenario) => {
    const list = (label: string, ids: (string | null)[]) => (ids.length ? `${label}: ${ids.map((x) => (x ? nameOf(x) : "random")).join(", ")}` : "");
    return [
      s.startTurn ? `Starts on turn ${s.startTurn}` : "", list("Hand", s.hand), list("Next draws", s.top), s.byTurn.map((b) => `${nameOf(b.card)} by turn ${b.turn}`).join(", "), list("Battlefield", s.battlefield), list("Graveyard", s.graveyard), list("Exile", s.exile),
    ].filter(Boolean);
  };

  return (
    <div className="grid max-w-6xl gap-8 p-5 @4xl:grid-cols-2">
      <section>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold">Scenarios</h2>
          <button className="btn" onClick={() => setDraft(blank())}><Plus size={16} /> New scenario</button>
        </div>
        {q.isError && <Failure text={errorText(q.error)} retry={() => void q.refetch()} />}
        {q.data && !q.data.length && <p className="text-muted">A scenario guarantees certain cards, such as a combo in your opening hand or a key card by turn 4. Everything else is shuffled as usual.</p>}
        <ul className="space-y-3">
          {q.data?.map((s) => (
            <li key={s.id} className="panel p-4">
              <div className="flex items-start gap-2">
                <h3 className="min-w-0 flex-1 text-lg leading-tight font-bold">{s.name}</h3>
                <button className="btn btn-sm" onClick={() => setPlaying(s)}><Play size={14} /> Play</button>
                <button className="btn btn-sm" onClick={() => setDraft({ id: s.id, name: s.name, notes: s.notes, scenario: s.scenario })}>Edit</button>
                <button className="btn btn-sm btn-quiet btn-icon" aria-label={`Delete ${s.name}`} onClick={() => setDeleting(s)}><X size={15} /></button>
              </div>
              {describe(s.scenario).map((l) => <p key={l} className="mt-1">{l}</p>)}
              {s.notes && <p className="mt-2 whitespace-pre-wrap text-muted">{s.notes}</p>}
            </li>
          ))}
        </ul>
      </section>
      <Combos deck={deck} onStage={setDraft} />
      {draft && <ScenarioEditor deck={deck} start={draft} onClose={() => setDraft(null)} />}
      {playing && <StartGame deckId={deck.id} deckName={deck.name} scenarioId={playing.id} onClose={() => setPlaying(null)} />}
      {deleting && (
        <Confirm title="Delete this scenario?" text={`"${deleting.name}" will be gone.`} action="Delete scenario" onClose={() => setDeleting(null)}
          onConfirm={() => void api.deleteScenario(deleting.id).then(() => void qc.invalidateQueries({ queryKey: ["scenarios", deck.id] }), showError)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- combos

function Combos({ deck, onStage }: { deck: Deck; onStage: (d: Draft) => void }) {
  const [asked, setAsked] = useState(false);
  const [tab, setTab] = useState<"included" | "almost">("included");
  const q = useQuery({ queryKey: ["combos", deck.id, deck.rev], queryFn: () => api.combos(deck.id), enabled: asked, staleTime: Infinity });

  const stage = (c: Combo) => {
    const scenario = scenarioSchema.parse({});
    for (const card of c.cards) {
      const inCommandZone = deck.cards.some((x) => x.board === "commander" && x.id === card.id);
      if (inCommandZone) continue;
      // Where the combo says each piece starts: H hand, B battlefield, G graveyard, E exile, L library.
      const zone = card.zones[0];
      (zone === "B" ? scenario.battlefield : zone === "G" ? scenario.graveyard : zone === "E" ? scenario.exile : scenario.hand).push(card.id);
    }
    if (scenario.hand.length > scenario.handSize) scenario.handSize = scenario.hand.length;
    if (scenario.battlefield.length || scenario.graveyard.length || scenario.exile.length) scenario.startTurn = 5;
    onStage({ id: null, name: c.cards.map((x) => x.name).join(" + ").slice(0, 100), notes: [c.prerequisites, c.steps].filter(Boolean).join("\n\n").slice(0, 2000), scenario });
  };
  const list = q.data?.[tab] ?? [];
  return (
    <section>
      <h2 className="mb-3 text-xl font-bold">Combos</h2>
      {!asked ? (
        <div>
          <p className="mb-3">Look up known combos in this deck, and ones it is a single card away from. This sends the card names to Commander Spellbook.</p>
          <button className="btn" onClick={() => setAsked(true)}>Find combos</button>
        </div>
      ) : q.isError ? <Failure text={errorText(q.error)} retry={() => void q.refetch()} /> : !q.data ? <p className="text-muted">Looking up combos…</p> : (
        <>
          <div role="tablist" className="mb-3 flex gap-6 border-b border-line">
            <button role="tab" className="tab" aria-selected={tab === "included"} onClick={() => setTab("included")}>In the deck ({q.data.included.length})</button>
            <button role="tab" className="tab" aria-selected={tab === "almost"} onClick={() => setTab("almost")}>One card short ({q.data.almost.length})</button>
          </div>
          {!list.length && <p className="text-muted">{tab === "included" ? "No known combos in this deck." : "No known combos are one card away."}</p>}
          <ul className="space-y-3">
            {list.map((c) => (
              <li key={c.id} className="panel p-4">
                <p className="font-bold">{c.cards.map((x, i) => <span key={x.id + i}>{i > 0 && " + "}{deck.info[x.id] ? <CardLink def={deck.info[x.id]!.def} /> : x.name}</span>)}{c.needs.map((n) => ` + ${n}`)}</p>
                <p className="mt-1">{c.produces.join(", ")}</p>
                {c.missing.length > 0 && <p className="mt-1 text-warn">Missing {c.missing.map((m) => m.name).join(", ")}</p>}
                <details className="mt-2"><summary className="cursor-pointer text-muted">How it works</summary><div className="mt-1 space-y-1 whitespace-pre-wrap">{c.prerequisites && <p><ManaText text={c.prerequisites} /></p>}<p><ManaText text={c.steps} /></p></div></details>
                {!c.missing.length && <button className="btn btn-sm mt-3" onClick={() => stage(c)}>Stage this combo</button>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- editor

export function ScenarioEditor({ deck, start, onClose }: { deck: Deck; start: Draft; onClose: () => void }) {
  const [name, setName] = useState(start.name);
  const [notes, setNotes] = useState(start.notes);
  const [s, setS] = useState(start.scenario);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const set = (p: Partial<Scenario>) => { setS({ ...s, ...p }); setError(null); };
  const pool = deck.cards.filter((c) => (c.board === "main" || c.board === "commander") && deck.info[c.id]).map((c) => deck.info[c.id]!).sort((a, b) => a.def.name.localeCompare(b.def.name));

  const save = async () => {
    setBusy(true);
    try {
      await api.saveScenario(deck.id, start.id, { name: name.trim(), notes, scenario: s });
      void qc.invalidateQueries({ queryKey: ["scenarios", deck.id] });
      toast("Scenario saved.");
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const zone = (label: string, hint: string, key: "hand" | "battlefield" | "graveyard" | "exile") => (
    <CardList label={label} hint={hint} deck={deck} pool={pool} ids={s[key]} onChange={(ids) => set({ [key]: ids.filter((x): x is string => !!x) })} />
  );
  return (
    <Dialog
      title={start.id ? "Edit scenario" : "New scenario"} onClose={onClose} width={860}
      footer={<>{error && <p className="mr-auto max-w-md text-bad" role="alert">{error}</p>}<button className="btn btn-primary" disabled={!name.trim() || busy} onClick={() => void save()}>Save scenario</button></>}
    >
      <div className="space-y-6">
        <Field label="Name"><input className="input" autoFocus={!start.name} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="Turn 3 combo" /></Field>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-6">
            {zone("Opening hand", "Guaranteed. Random cards fill the rest.", "hand")}
            <Field label="Cards in hand at the start"><input className="input w-24" type="number" min={0} max={20} value={s.handSize} onChange={(e) => set({ handSize: clamp(e.target.value, 0, 20) })} /></Field>
            <CardList label="Next draws, in order" hint="Leave a slot random to fix only later draws." deck={deck} pool={pool} ids={s.top} ordered onChange={(top) => set({ top })} />
            <section>
              <h3 className="font-bold">Drawn by a certain turn</h3>
              <p className="mb-2 text-sm text-muted">Somewhere in the cards you see by then, so it feels like a real draw.</p>
              <ul className="mb-2 space-y-1">
                {s.byTurn.map((b, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{deck.info[b.card]?.def.name ?? "Missing card"}</span>
                    <label className="flex items-center gap-1.5 text-muted">by turn <input className="input w-16 text-fg" type="number" min={1} max={30} value={b.turn} onChange={(e) => set({ byTurn: s.byTurn.map((x, j) => (j === i ? { ...x, turn: clamp(e.target.value, 1, 30) } : x)) })} /></label>
                    <Remove label={deck.info[b.card]?.def.name ?? "card"} onClick={() => set({ byTurn: s.byTurn.filter((_, j) => j !== i) })} />
                  </li>
                ))}
              </ul>
              <CardPicker label="Add a card drawn by a certain turn" pool={pool} placeholder="Add a card" onPick={(c) => set({ byTurn: [...s.byTurn, { card: c.def.id, turn: 4 }] })} />
            </section>
          </div>
          <div className="space-y-6">
            <Field label="Start on turn" hint="0 plays a normal game with a mulligan choice. Anything higher starts in your first main phase of that turn.">
              <input className="input w-24" type="number" min={0} max={50} value={s.startTurn} onChange={(e) => set({ startTurn: clamp(e.target.value, 0, 50) })} />
            </Field>
            {zone("Battlefield", "Already in play, untapped and ready to attack.", "battlefield")}
            {zone("Graveyard", "", "graveyard")}
            {zone("Exile", "", "exile")}
            {s.startTurn > 0 && (
              <section>
                <h3 className="mb-2 font-bold">Floating mana</h3>
                <div className="flex flex-wrap gap-3">
                  {(["W", "U", "B", "R", "G", "C"] as ManaType[]).map((m) => (
                    <label key={m} className="flex items-center gap-1"><Mana symbol={m} /><input className="input w-14 px-2" type="number" min={0} max={99} aria-label={`${m} mana`} value={s.mana[m] ?? 0} onChange={(e) => set({ mana: { ...s.mana, [m]: clamp(e.target.value, 0, 99) } })} /></label>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
        <Field label="Notes"><textarea className="input h-28" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What to practise, or the steps of the line" /></Field>
      </div>
    </Dialog>
  );
}

const clamp = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));
const Remove = ({ label, onClick }: { label: string; onClick: () => void }) => <button className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove ${label}`} onClick={onClick}><X size={14} /></button>;

function CardList({ label, hint, deck, pool, ids, onChange, ordered }: { label: string; hint: string; deck: Deck; pool: CardInfo[]; ids: (string | null)[]; onChange: (ids: (string | null)[]) => void; ordered?: boolean }) {
  const move = (i: number, by: number) => {
    const next = [...ids];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    onChange(next);
  };
  return (
    <section>
      <h3 className="font-bold">{label}</h3>
      {hint && <p className="text-sm text-muted">{hint}</p>}
      <ul className="my-2 space-y-0.5">
        {ids.map((id, i) => (
          <li key={i} className="flex items-center gap-1">
            {ordered && <span className="w-5 text-muted">{i + 1}</span>}
            <span className="min-w-0 flex-1 truncate">{id === null ? <span className="text-muted">Random card</span> : deck.info[id] ? <CardLink def={deck.info[id]!.def} /> : <span className="text-bad">No longer in the deck</span>}</span>
            {ordered && (
              <>
                <button className="btn btn-quiet btn-icon btn-sm" aria-label="Move up" disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
                <button className="btn btn-quiet btn-icon btn-sm" aria-label="Move down" disabled={i === ids.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
              </>
            )}
            <Remove label={id ? (deck.info[id]?.def.name ?? "card") : "random slot"} onClick={() => onChange(ids.filter((_, j) => j !== i))} />
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <div className="flex-1"><CardPicker label={`Add to ${label.toLowerCase()}`} pool={pool} placeholder="Add a card" onPick={(c) => onChange([...ids, c.def.id])} /></div>
        {ordered && <button className="btn" onClick={() => onChange([...ids, null])}>Random</button>}
      </div>
    </section>
  );
}
