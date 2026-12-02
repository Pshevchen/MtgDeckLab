import type { CardDef, Color } from "@mdl/engine";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api, imageUrl } from "../lib/api.ts";
import type { CardInfo } from "../lib/api.ts";
import { errorText, showError, toast, useApp, viewCard } from "../lib/store.ts";
import type { Preview } from "../lib/store.ts";
import { Dialog, useTopLayer } from "./ui.tsx";

// ---------------------------------------------------------------- mana

export function Mana({ symbol }: { symbol: string }) {
  const s = symbol.toUpperCase();
  if (s === "T") return <span className="mana" title="Tap">↷</span>;
  if (s === "Q") return <span className="mana" title="Untap">↶</span>;
  const first = s.match(/[WUBRG]/)?.[0] ?? "";
  return <span className={`mana ${first ? `mana-${first}` : ""} ${s.length > 2 ? "mana-split" : ""}`}>{s}</span>;
}

/** Text with {W}-style symbols drawn. */
export function ManaText({ text }: { text: string }) {
  return <span>{text.split(/(\{[^}]+\})/).map((p, i) => (p.startsWith("{") ? <Mana key={i} symbol={p.slice(1, -1)} /> : p))}</span>;
}

export const Identity = ({ colors }: { colors: Color[] }) => (
  <span className="inline-flex">{colors.length ? (["W", "U", "B", "R", "G"] as Color[]).filter((c) => colors.includes(c)).map((c) => <Mana key={c} symbol={c} />) : <Mana symbol="C" />}</span>
);

export function Rules({ text }: { text: string }) {
  return (
    <div className="space-y-1.5">
      {text.split("\n").map((l, i) => <p key={i}><ManaText text={l} /></p>)}
    </div>
  );
}

// ---------------------------------------------------------------- pictures

const FRAME: Record<string, string> = { W: "#e9e3c4", U: "#8fbfdb", B: "#8d8480", R: "#dd9077", G: "#86b595" };

/** Custom tokens have no picture of their own, so look for a printed token that matches. */
function useImage(def: CardDef) {
  const f = def.faces[0]!;
  const custom = !def.imageId;
  const q = useQuery({
    queryKey: ["token-image", def.id], enabled: custom, staleTime: Infinity, retry: false,
    queryFn: () => api.tokenImage(def.name, f.power ?? "", f.toughness ?? "", f.colors.join("")),
  });
  return custom ? (q.data?.imageId ?? null) : def.imageId;
}

export function CardImage({ def, face = 0, size = "normal", faceDown = false }: { def: CardDef; face?: number; size?: "small" | "normal" | "large"; faceDown?: boolean }) {
  const imageId = useImage(def);
  const side = face > 0 && def.twoSided ? "back" : "front";
  const url = imageId && !faceDown ? imageUrl(imageId, size, side) : null;
  const [broken, setBroken] = useState<string | null>(null);
  if (faceDown) return <CardBack />;
  if (url && broken !== url) return <img src={url} alt={def.faces[face]?.name ?? def.name} draggable={false} loading="lazy" onError={() => setBroken(url)} />;
  return <TextCard def={def} face={face} />;
}

export function CardBack() {
  return (
    <div className="grid h-full w-full place-items-center rounded-[inherit] border-4 border-[#241a12] bg-[#4a3220]" aria-label="Card back">
      <div className="h-[72%] w-[70%] rounded-[50%] border-2 border-[#8b6a3f] bg-[#6b4a2b]" />
    </div>
  );
}

function TextCard({ def, face }: { def: CardDef; face: number }) {
  const f = def.faces[face] ?? def.faces[0]!;
  const color = f.colors.length > 1 ? "#d8bf74" : f.colors[0] ? FRAME[f.colors[0]] : "#b9b6b0";
  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-[inherit] border-[3px] border-black p-[5%] text-[#16140f]" style={{ background: color, containerType: "inline-size" }}>
      <div className="leading-tight font-bold" style={{ fontSize: "10cqw" }}>{f.name}</div>
      <div className="leading-tight" style={{ fontSize: "7.5cqw" }}>{f.typeLine}</div>
      <div className="mt-[4%] min-h-0 flex-1 overflow-hidden rounded bg-white/50 p-[4%] leading-tight" style={{ fontSize: "7cqw" }}><ManaText text={f.oracleText} /></div>
      {f.power !== undefined && <div className="text-right font-bold" style={{ fontSize: "13cqw" }}>{f.power}/{f.toughness}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- hover preview

export const hoverProps = (def: CardDef, face = 0) => ({
  onMouseMove: (e: React.MouseEvent) => {
    const p = useApp.getState().preview;
    if (p?.def !== def || p.face !== face || Math.abs(p.x - e.clientX) > 80) useApp.setState({ preview: { def, face, x: e.clientX, y: e.clientY } });
  },
  onMouseLeave: () => useApp.setState({ preview: null }),
});

export function PreviewLayer() {
  const p = useApp((s) => s.preview);
  const [shown, setShown] = useState(p);
  useEffect(() => {
    const t = setTimeout(() => setShown(p), p ? 180 : 0);
    return () => clearTimeout(t);
  }, [p]);
  if (!p || !shown) return null;
  return <PreviewBox shown={shown} />;
}

function PreviewBox({ shown }: { shown: Preview }) {
  const ref = useTopLayer<HTMLDivElement>(shown);
  const width = Math.min(300, window.innerHeight * 0.48);
  const height = width * (88 / 63);
  const right = shown.x < window.innerWidth / 2;
  const left = right ? Math.min(shown.x + 90, window.innerWidth - width - 12) : Math.max(12, shown.x - width - 90);
  return (
    <div ref={ref} className="pointer-events-none fixed inset-auto z-40 m-0 overflow-visible border-0 bg-transparent p-0" style={{ left, top: Math.max(8, Math.min(shown.y - height / 2, window.innerHeight - height - 8)), width }}>
      <div className="card shadow-(--shadow)"><CardImage def={shown.def} face={shown.face} size="large" /></div>
    </div>
  );
}

/** A card name that previews on hover and opens the full view on click. */
export function CardLink({ def, children }: { def: CardDef; children?: ReactNode }) {
  return (
    <button className="cursor-pointer text-left underline decoration-line-strong underline-offset-2 hover:decoration-gold" {...hoverProps(def)} onClick={() => viewCard(def)}>
      {children ?? def.name}
    </button>
  );
}

/** The same, for a name in running text. Falls back to plain text if it isn't a card. */
export function NamedCard({ name }: { name: string }) {
  const q = useQuery({ queryKey: ["named", name], queryFn: () => api.named(name), staleTime: Infinity, retry: false });
  return q.data ? <CardLink def={q.data.def}>{name}</CardLink> : <span>{name}</span>;
}

// ---------------------------------------------------------------- full card view

export function CardViewer() {
  const v = useApp((s) => s.viewing);
  return v ? <Viewer key={v.def.id} def={v.def} start={v.face} /> : null;
}

function Viewer({ def, start }: { def: CardDef; start: number }) {
  const [face, setFace] = useState(start);
  const custom = def.id.startsWith("custom:");
  const q = useQuery({ queryKey: ["card", def.id], queryFn: () => api.card(def.id), enabled: !custom });
  const close = () => useApp.setState({ viewing: null });
  const d = q.data;
  return (
    <Dialog title={def.name} onClose={close} width={860}>
      <div className="grid gap-6 sm:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        <div>
          <div className="card w-full"><CardImage def={def} face={face} size="large" /></div>
          {def.faces.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {def.faces.map((f, i) => <button key={i} className={`btn btn-sm ${i === face ? "border-gold" : ""}`} onClick={() => setFace(i)}>{f.name}</button>)}
            </div>
          )}
        </div>
        <div className="space-y-5">
          {def.faces.map((f, i) => (
            <section key={i}>
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-lg font-bold">{f.name}</h3>
                <ManaText text={f.manaCost} />
              </div>
              <p className="text-muted">{f.typeLine}{f.power !== undefined ? `, ${f.power}/${f.toughness}` : f.loyalty ? `, loyalty ${f.loyalty}` : ""}</p>
              <div className="mt-2"><Rules text={f.oracleText} /></div>
            </section>
          ))}
          {d && (
            <>
              <p className="text-muted">
                {d.usd !== null ? `About $${d.usd.toFixed(2)}. ` : ""}{d.gameChanger ? "Game Changer. " : ""}Commander: {(d.legalities["commander"] ?? "unknown").replace("_", " ")}.
              </p>
              <section>
                <h3 className="font-bold">In Rules mode</h3>
                {d.automation.manual.length ? (
                  <>
                    <p>You resolve these parts by hand:</p>
                    <ul className="mt-1 list-disc pl-5 text-muted">{d.automation.manual.map((t, i) => <li key={i}><ManaText text={t.replaceAll("~", def.faces[0]!.name)} /></li>)}</ul>
                  </>
                ) : <p>Fully automatic.</p>}
                {d.savedScript && (
                  <button className="btn btn-sm mt-2" onClick={() => api.removeScript(def.id).then(() => { toast("Saved automation removed."); void q.refetch(); }, showError)}>Remove saved automation</button>
                )}
              </section>
              {d.rulings.length > 0 && (
                <section>
                  <h3 className="mb-1 font-bold">Rulings</h3>
                  <ul className="space-y-2">{d.rulings.map((r, i) => <li key={i}><ManaText text={r.comment} /> <span className="text-sm whitespace-nowrap text-muted">{r.published}</span></li>)}</ul>
                </section>
              )}
            </>
          )}
          {q.isError && <p className="text-muted">{errorText(q.error)}</p>}
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- picking a card by name

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Type-ahead card search. `pool` limits the choices (for example to the cards in a deck). */
export function CardPicker({ onPick, pool, placeholder = "Card name", autoFocus, tokens, label }: {
  onPick: (c: CardInfo) => void; pool?: CardInfo[]; placeholder?: string; autoFocus?: boolean; tokens?: boolean; label: string;
}) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const term = useDebounced(text.trim(), 160);
  const box = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: ["pick", term, !!tokens], enabled: !pool && term.length > 1, placeholderData: (p) => p,
    queryFn: () => api.search(`name:"${term.replace(/"/g, "")}"`, { limit: 12, ...(tokens ? { tokens } : {}) }),
  });
  const low = text.trim().toLowerCase();
  const found = pool ? (low || open ? pool.filter((c) => c.def.name.toLowerCase().includes(low)).slice(0, 40) : []) : term.length > 1 ? (q.data?.cards ?? []) : [];
  const pick = (c: CardInfo) => {
    onPick(c);
    setText("");
    setAt(0);
    useApp.setState({ preview: null });
  };
  return (
    <div ref={box} className="relative" onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) { setOpen(false); useApp.setState({ preview: null }); } }}>
      <input
        className="input" value={text} placeholder={placeholder} aria-label={label} autoFocus={autoFocus} role="combobox" aria-expanded={open && found.length > 0}
        onFocus={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setAt(0); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, found.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === "Enter" && found[at]) { e.preventDefault(); pick(found[at]); }
          if (e.key === "Escape" && open && found.length) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }}
      />
      {open && found.length > 0 && (
        <ul role="listbox" className="absolute z-30 mt-1 max-h-64 w-full min-w-64 overflow-y-auto rounded-lg border border-line-strong bg-raised py-1 shadow-(--shadow)">
          {found.map((c, i) => (
            <li key={c.def.id} role="option" aria-selected={i === at}>
              <button tabIndex={-1} className={`menu-item ${i === at ? "bg-hover" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)} {...hoverProps(c.def)}>
                <span className="truncate">{c.def.name}{tokens && c.def.faces[0]!.power !== undefined ? ` ${c.def.faces[0]!.power}/${c.def.faces[0]!.toughness}` : ""}</span>
                <ManaText text={c.def.faces[0]!.manaCost} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
