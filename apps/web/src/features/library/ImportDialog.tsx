import { useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import { CardPicker } from "../../components/cards.tsx";
import { Dialog, Field } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import type { CardInfo, DeckCard, Format, ParsedImport } from "../../lib/api.ts";
import { go, showError } from "../../lib/store.ts";
import { FormatField } from "./Library.tsx";

/** Two steps: paste or upload a list, then check what was recognised before saving. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const read = async (f: File | undefined) => {
    if (!f) return;
    setText(await f.text());
    if (!name) setName(f.name.replace(/\.[^.]+$/, ""));
  };
  const parse = async () => {
    setBusy(true);
    try {
      setParsed(await api.parse(text));
    } catch (e) {
      showError(e);
    }
    setBusy(false);
  };

  if (parsed) return <Review parsed={parsed} name={name} onBack={() => setParsed(null)} onClose={onClose} />;
  return (
    <Dialog
      title="Import a deck list" onClose={onClose} width={620}
      footer={<button className="btn btn-primary" disabled={!text.trim() || busy} onClick={() => void parse()}>{busy ? "Reading…" : "Read list"}</button>}
    >
      <p className="mb-3">Works with exports from Moxfield, Archidekt, MTG Arena and MTGO (.txt, .csv or .dek).</p>
      <textarea
        className={`input h-72 resize-y font-sans ${over ? "drop-on" : ""}`} aria-label="Deck list" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={"1 Sol Ring\n1 Arcane Signet\n…"}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { setOver(false); if (e.dataTransfer.files.length) { e.preventDefault(); void read(e.dataTransfer.files[0]); } }}
      />
      <input ref={file} type="file" hidden accept=".txt,.csv,.dek,.dec,text/plain,text/csv" onChange={(e) => void read(e.target.files?.[0])} />
      <button className="btn mt-2" onClick={() => file.current?.click()}><Upload size={16} /> Choose a file</button>
    </Dialog>
  );
}

function Review({ parsed, name: startName, onBack, onClose }: { parsed: ParsedImport; name: string; onBack: () => void; onClose: () => void }) {
  const [cards, setCards] = useState<DeckCard[]>(parsed.cards);
  const [info, setInfo] = useState(parsed.info);
  const [unknown, setUnknown] = useState(parsed.unknown);
  const marked = cards.filter((c) => c.board === "commander");
  const [guess, setGuess] = useState(marked.length ? "" : (parsed.commanderGuess[0] ?? ""));
  const total = cards.filter((c) => c.board === "main" || c.board === "commander").reduce((n, c) => n + c.qty, 0);
  const [format, setFormat] = useState<Format>(marked.length || parsed.commanderGuess.length ? "commander" : "modern");
  const commanderNames = marked.map((c) => info[c.id]!.def.name).join(" and ");
  const [name, setName] = useState(startName);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();

  const fix = (i: number, c: CardInfo) => {
    const u = unknown[i]!;
    setInfo({ ...info, [c.def.id]: c });
    setCards([...cards, { id: c.def.id, qty: u.qty, board: u.board }]);
    setUnknown(unknown.filter((_, j) => j !== i));
  };
  const save = async () => {
    setBusy(true);
    let list = cards;
    if (guess && format === "commander") {
      let moved = false;
      list = cards.flatMap((c) => {
        if (moved || c.id !== guess) return [c];
        moved = true;
        return [{ ...c, qty: 1, board: "commander" as const }, ...(c.qty > 1 ? [{ ...c, qty: c.qty - 1 }] : [])];
      });
    }
    const commander = guess ? info[guess]?.def.name : commanderNames;
    try {
      const d = await api.createDeck({ name: name.trim() || commander || "Imported deck", format, cards: list });
      void qc.invalidateQueries({ queryKey: ["decks"] });
      go(`deck/${d.id}`);
    } catch (e) {
      showError(e);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Check the import" onClose={onClose} width={620}
      footer={
        <>
          <button className="btn" onClick={onBack}>Back</button>
          <button className="btn btn-primary" disabled={busy || !cards.length} onClick={() => void save()}>{unknown.length ? `Import without ${unknown.length} unknown` : "Import deck"}</button>
        </>
      }
    >
      <div className="space-y-5">
        <p>{total} cards recognised{cards.some((c) => c.board === "side" || c.board === "maybe") ? ", plus a sideboard or maybeboard" : ""}.</p>
        {unknown.length > 0 && (
          <section>
            <h3 className="mb-2 font-bold">Not recognised</h3>
            <ul className="space-y-3">
              {unknown.map((u, i) => (
                <li key={`${u.line}${i}`}>
                  <div className="mb-1">{u.qty} {u.line}</div>
                  <div className="flex flex-wrap items-center gap-2">
                    {u.suggestions.slice(0, 3).map((s) => <button key={s} className="btn btn-sm" onClick={() => void api.named(s).then((c) => fix(i, c), showError)}>{s}</button>)}
                    <div className="w-56"><CardPicker label={`Replacement for ${u.line}`} placeholder="Find another card" onPick={(c) => fix(i, c)} /></div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        <Field label="Deck name"><input className="input" value={name} maxLength={100} placeholder={(guess ? info[guess]?.def.name : commanderNames) || "Imported deck"} onChange={(e) => setName(e.target.value)} /></Field>
        <FormatField value={format} onChange={setFormat} />
        {format === "commander" && (marked.length ? <p>Commander: {commanderNames}</p> : (
          <Field label="Commander" hint="The list doesn't mark one. You can change it later in the deck.">
            <select className="input" value={guess} onChange={(e) => setGuess(e.target.value)}>
              <option value="">Choose later</option>
              {parsed.commanderGuess.map((id) => <option key={id} value={id}>{info[id]!.def.name}</option>)}
            </select>
          </Field>
        ))}
      </div>
    </Dialog>
  );
}
