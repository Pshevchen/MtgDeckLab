import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Play, Plus, Upload } from "lucide-react";
import { useState } from "react";
import { Identity } from "../../components/cards.tsx";
import { ago, Confirm, Dialog, Failure, Field, Loading, useMenu } from "../../components/ui.tsx";
import { api, FORMATS, imageUrl } from "../../lib/api.ts";
import type { DeckSummary, Format } from "../../lib/api.ts";
import { askClaude, errorText, go, showError, toast, useApp } from "../../lib/store.ts";
import { StartGame } from "../table/StartGame.tsx";
import { ImportDialog } from "./ImportDialog.tsx";

export function Library() {
  const q = useQuery({ queryKey: ["decks"], queryFn: api.decks });
  const qc = useQueryClient();
  const menu = useMenu();
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [starting, setStarting] = useState<DeckSummary | null>(null);
  const [naming, setNaming] = useState<{ deck: DeckSummary; kind: "duplicate" | "rename" } | null>(null);
  const [deleting, setDeleting] = useState<DeckSummary | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);

  if (q.isError) return <Failure text={errorText(q.error)} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;

  // Variants: decks that share a commander (or pair) sit together, most recently used first.
  const groups = new Map<string, DeckSummary[]>();
  for (const d of q.data) {
    const key = d.commanderKey || `single:${d.id}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const refresh = () => void qc.invalidateQueries({ queryKey: ["decks"] });

  const actions = (d: DeckSummary, siblings: DeckSummary[]) => [
    { label: "Duplicate as variant", run: () => setNaming({ deck: d, kind: "duplicate" as const }) },
    { label: "Rename", run: () => setNaming({ deck: d, kind: "rename" as const }) },
    ...(siblings.length > 1 ? [{ label: "Compare with a variant" , run: () => setComparing(d.id) }] : []),
    { label: "Delete", danger: true, run: () => setDeleting(d) },
  ];

  const create = (
    <>
      <button className="btn btn-primary" onClick={() => setImporting(true)}><Upload size={16} /> Import a list</button>
      <button className="btn" onClick={() => setCreating(true)}><Plus size={16} /> Empty deck</button>
      <button className="btn" onClick={() => askClaude("Build me a Commander deck: ")}>Build with Claude</button>
    </>
  );

  return (
    <div className="mx-auto max-w-6xl p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Decks</h1>
        {q.data.length > 0 && <div className="flex flex-wrap gap-2">{create}</div>}
      </div>

      {!q.data.length && (
        <div className="panel mx-auto mt-10 max-w-xl p-8">
          <h2 className="mb-2 text-xl font-bold">Add your first deck</h2>
          <p className="mb-5">Paste a list from Moxfield, Archidekt, Arena or MTGO, start from nothing, or describe a deck and let Claude draft it.</p>
          <div className="flex flex-wrap gap-2">{create}</div>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {[...groups].map(([key, decks]) => {
          const first = decks[0]!;
          const title = first.commanders.map((c) => c.name).join(" and ") || first.name;
          return (
            <section key={key} className="panel overflow-hidden" aria-label={title}>
              <div className="relative flex h-24 items-end bg-raised">
                {first.commanders.map((c, i) => (
                  <img key={c.id} src={imageUrl(c.imageId, "art_crop")} alt="" className="absolute top-0 h-full object-cover object-[50%_25%]" style={{ left: `${(i * 100) / first.commanders.length}%`, width: `${100 / first.commanders.length}%` }} />
                ))}
                <div className="relative flex w-full items-end justify-between gap-3 bg-linear-to-t from-black/85 to-transparent px-4 pt-8 pb-2">
                  <h2 className="text-xl leading-tight font-bold">{title}</h2>
                  {first.commanders.length > 0 && <Identity colors={[...new Set(first.commanders.flatMap((c) => c.identity))]} />}
                </div>
              </div>
              <ul>
                {decks.map((d) => (
                  <li key={d.id} className="flex items-center gap-2 border-t border-line py-2 pr-3 pl-4 first:border-0 hover:bg-raised">
                    <a href={`#/deck/${d.id}`} className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{d.name}</span>
                      <span className="block text-sm text-muted">
                        {d.format}, {d.count} cards, {ago(d.updated)}{d.errors ? <span className="text-warn">, {d.errors} thing{d.errors === 1 ? "" : "s"} to fix</span> : null}
                      </span>
                    </a>
                    <button className="btn btn-sm" onClick={() => setStarting(d)} disabled={!d.count} aria-label={`Play ${d.name}`}><Play size={14} /> Play</button>
                    <button className="btn btn-quiet btn-icon btn-sm" aria-label={`More for ${d.name}`} onClick={(e) => menu.open(e, actions(d, decks))}><MoreHorizontal size={16} /></button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      {menu.element}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {creating && <NewDeck onClose={() => setCreating(false)} />}
      {starting && <StartGame deckId={starting.id} deckName={starting.name} onClose={() => setStarting(null)} />}
      {deleting && (
        <Confirm
          title="Delete this deck?" text={`"${deleting.name}", its history and its scenarios will be gone. Games already started stay playable.`} action="Delete deck" onClose={() => setDeleting(null)}
          onConfirm={() => void api.deleteDeck(deleting.id).then(() => { if (useApp.getState().deckId === deleting.id) useApp.setState({ deckId: null }); refresh(); toast("Deck deleted."); }, showError)}
        />
      )}
      {naming && (
        <NameDialog
          title={naming.kind === "duplicate" ? "Duplicate as a variant" : "Rename deck"} start={naming.kind === "duplicate" ? `${naming.deck.name} (variant)` : naming.deck.name} action={naming.kind === "duplicate" ? "Create variant" : "Rename"}
          onClose={() => setNaming(null)}
          onSave={async (name) => {
            if (naming.kind === "duplicate") go(`deck/${(await api.duplicate(naming.deck.id, name)).id}`);
            else await api.patchDeck(naming.deck.id, { name });
            refresh();
          }}
        />
      )}
      {comparing && (
        <Dialog title="Compare with" onClose={() => setComparing(null)} width={420}>
          <ul className="space-y-2">
            {q.data.filter((d) => d.id !== comparing && d.commanderKey === q.data.find((x) => x.id === comparing)?.commanderKey).map((d) => (
              <li key={d.id}><button className="btn w-full justify-start" onClick={() => go(`compare/${comparing}/${d.id}`)}>{d.name}</button></li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}

export function NameDialog({ title, start, action, onSave, onClose }: { title: string; start: string; action: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(start);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await onSave(name.trim());
      onClose();
    } catch (e) {
      showError(e);
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose} width={440} footer={<button className="btn btn-primary" disabled={!name.trim() || busy} onClick={() => void save()}>{action}</button>}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) void save(); }}>
        <Field label="Name"><input className="input" value={name} maxLength={100} autoFocus onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} /></Field>
      </form>
    </Dialog>
  );
}

function NewDeck({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [format, setFormat] = useState<Format>("commander");
  const qc = useQueryClient();
  const create = () =>
    api.createDeck({ name: name.trim(), format, cards: [] }).then((d) => { void qc.invalidateQueries({ queryKey: ["decks"] }); go(`deck/${d.id}`); }, showError);
  return (
    <Dialog title="New deck" onClose={onClose} width={440} footer={<button className="btn btn-primary" disabled={!name.trim()} onClick={() => void create()}>Create deck</button>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(); }}>
        <Field label="Name"><input className="input" autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></Field>
        <FormatField value={format} onChange={setFormat} />
      </form>
    </Dialog>
  );
}

export function FormatField({ value, onChange }: { value: Format; onChange: (f: Format) => void }) {
  return (
    <Field label="Format">
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as Format)}>
        {FORMATS.map((f) => <option key={f} value={f}>{f[0]!.toUpperCase() + f.slice(1)}</option>)}
      </select>
    </Field>
  );
}
