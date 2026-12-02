import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check, MoreHorizontal, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { Identity } from "../../components/cards.tsx";
import { ago, Confirm, Dialog, Failure, Loading, useMenu } from "../../components/ui.tsx";
import { api, FORMATS } from "../../lib/api.ts";
import type { Deck, Format } from "../../lib/api.ts";
import { errorText, go, showError, toast, useApp } from "../../lib/store.ts";
import { NameDialog } from "../library/Library.tsx";
import { Scenarios } from "../scenarios/Scenarios.tsx";
import { StartGame } from "../table/StartGame.tsx";
import { CardsTab } from "./CardsTab.tsx";
import { useDeck } from "./useDeck.ts";
import type { DeckApi } from "./useDeck.ts";

export function Editor({ id, tab }: { id: string; tab: "cards" | "scenarios" | "history" }) {
  const api_ = useDeck(id);
  const { q, deck } = api_;
  useEffect(() => {
    useApp.setState({ deckId: id });
  }, [id]);
  if (q.isError && !deck) return <Failure text={errorText(q.error)} retry={() => void q.refetch()} />;
  if (!deck) return <Loading />;
  return (
    <div className="@container flex h-full flex-col">
      <Header deck={deck} d={api_} />
      <div role="tablist" className="flex gap-6 border-b border-line px-5">
        {([["cards", "Cards"], ["scenarios", "Scenarios and combos"], ["history", "History"]] as const).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} className="tab" onClick={() => go(`deck/${id}/${t}`)}>{label}</button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "cards" ? <CardsTab deck={deck} d={api_} /> : tab === "scenarios" ? <Scenarios deck={deck} /> : <History deck={deck} d={api_} />}
      </div>
    </div>
  );
}

function Header({ deck, d }: { deck: Deck; d: DeckApi }) {
  const menu = useMenu();
  const [starting, setStarting] = useState(false);
  const [naming, setNaming] = useState<"rename" | "duplicate" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [issues, setIssues] = useState(false);
  const all = useQuery({ queryKey: ["decks"], queryFn: api.decks });
  const variants = (all.data ?? []).filter((x) => deck.commanderKey && x.commanderKey === deck.commanderKey);
  const errors = deck.issues.filter((i) => i.severity === "error").length;
  const commanders = deck.cards.filter((c) => c.board === "commander").map((c) => deck.info[c.id]!).filter(Boolean);

  const exportText = () => {
    const lines = (board: string) => deck.cards.filter((c) => c.board === board).map((c) => `${c.qty} ${deck.info[c.id]?.def.name ?? ""}`).sort((a, b) => a.slice(a.indexOf(" ")).localeCompare(b.slice(b.indexOf(" "))));
    const part = (title: string, board: string) => (lines(board).length ? `${title}\n${lines(board).join("\n")}\n` : "");
    return [part("Commander", "commander"), part("Deck", "main"), part("Sideboard", "side"), part("Maybeboard", "maybe")].filter(Boolean).join("\n");
  };
  const items = [
    { label: "Rename", run: () => setNaming("rename") },
    { label: "Duplicate as variant", run: () => setNaming("duplicate") },
    { label: "Copy list as text", run: () => void navigator.clipboard.writeText(exportText()).then(() => toast("Deck list copied."), () => toast("The browser didn't allow copying.", { tone: "bad" })) },
    { label: "Delete", danger: true, run: () => setDeleting(true) },
  ];

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pt-4 pb-2">
      <div className="min-w-0">
        <div className="flex items-center gap-3">
          <h1 className="truncate text-2xl font-bold">{deck.name}</h1>
          {commanders.length > 0 && <Identity colors={[...new Set(commanders.flatMap((c) => c.def.colorIdentity))]} />}
        </div>
        {variants.length > 1 && (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <select className="input w-auto" aria-label="Switch variant" value={deck.id} onChange={(e) => go(`deck/${e.target.value}`)}>
              {variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            <button className="btn" onClick={() => go(`compare/${deck.id}/${variants.find((v) => v.id !== deck.id)!.id}`)}>Compare variants</button>
          </div>
        )}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <select className="input w-auto" aria-label="Format" value={deck.format} onChange={(e) => void d.run(() => api.patchDeck(deck.id, { format: e.target.value as Format }))}>
          {FORMATS.map((f) => <option key={f} value={f}>{f[0]!.toUpperCase() + f.slice(1)}</option>)}
        </select>
        <button className={`btn ${errors ? "text-warn" : ""}`} onClick={() => setIssues(true)}>
          {errors ? <AlertTriangle size={16} /> : <Check size={16} />} {errors ? `${errors} to fix` : "Legal"}
        </button>
        <button className="btn btn-primary" disabled={!deck.stats.total} onClick={() => setStarting(true)}><Play size={16} /> Play</button>
        <button className="btn btn-icon" aria-label="More deck actions" onClick={(e) => menu.open(e, items)}><MoreHorizontal size={18} /></button>
      </div>
      {menu.element}
      {starting && <StartGame deckId={deck.id} deckName={deck.name} onClose={() => setStarting(false)} />}
      {naming && (
        <NameDialog
          title={naming === "rename" ? "Rename deck" : "Duplicate as a variant"} start={naming === "rename" ? deck.name : `${deck.name} (variant)`} action={naming === "rename" ? "Rename" : "Create variant"} onClose={() => setNaming(null)}
          onSave={async (name) => {
            if (naming === "rename") d.put(await api.patchDeck(deck.id, { name }));
            else {
              const copy = await api.duplicate(deck.id, name);
              d.put(copy);
              go(`deck/${copy.id}`);
            }
          }}
        />
      )}
      {deleting && (
        <Confirm
          title="Delete this deck?" text={`"${deck.name}", its history and its scenarios will be gone. Games already started stay playable.`} action="Delete deck" onClose={() => setDeleting(false)}
          onConfirm={() => void api.deleteDeck(deck.id).then(() => { useApp.setState({ deckId: null }); void all.refetch(); go("decks"); }, showError)}
        />
      )}
      {issues && (
        <Dialog title={errors ? "Things to fix" : "Deck check"} onClose={() => setIssues(false)}>
          {!deck.issues.length && <p>This deck is legal in {deck.format}.</p>}
          <ul className="space-y-3">
            {deck.issues.map((i, n) => <li key={n}><p className={`font-medium ${i.severity === "error" ? "text-warn" : ""}`}>{i.text}</p>{i.cards && <p className="text-muted">{i.cards.join(", ")}</p>}</li>)}
          </ul>
        </Dialog>
      )}
    </header>
  );
}

function History({ deck, d }: { deck: Deck; d: DeckApi }) {
  const q = useQuery({ queryKey: ["revisions", deck.id], queryFn: () => api.revisions(deck.id) });
  if (q.isError) return <Failure text={errorText(q.error)} retry={() => void q.refetch()} />;
  return (
    <div className="max-w-3xl p-5">
      <p className="mb-4 text-muted">Every change is kept. Restoring an older version adds a new entry, so nothing is lost.</p>
      <ol className="divide-y divide-line">
        {q.data?.map((r) => (
          <li key={r.rev} className="flex items-start gap-4 py-2">
            <span className="w-8 flex-none text-right text-muted">{r.rev}</span>
            <span className="min-w-0 flex-1">{r.summary}<span className="block text-sm text-muted">{ago(r.created)}, {r.cards} cards</span></span>
            {r.rev === deck.rev ? <span className="text-muted">Current</span> : <button className="btn btn-sm" onClick={() => void d.run(() => api.restore(deck.id, r.rev)).then((ok) => { if (ok) toast(`Restored version ${r.rev}.`); })}>Restore</button>}
          </li>
        ))}
      </ol>
    </div>
  );
}
