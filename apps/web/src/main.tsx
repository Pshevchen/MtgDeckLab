import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Settings as SettingsIcon } from "lucide-react";
import { Component, StrictMode, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CardViewer, PreviewLayer } from "./components/cards.tsx";
import { ago, Dialog, Field, Segmented, Toasts } from "./components/ui.tsx";
import { ClaudePanel } from "./features/claude/ClaudePanel.tsx";
import { Editor } from "./features/editor/Editor.tsx";
import { Compare } from "./features/library/Compare.tsx";
import { Games } from "./features/library/Games.tsx";
import { Library } from "./features/library/Library.tsx";
import { TablePage } from "./features/table/TablePage.tsx";
import "./index.css";
import { api } from "./lib/api.ts";
import { errorText, setClaudeOpen, showError, toast, useApp } from "./lib/store.ts";

const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false, staleTime: 5000 } } });

/** Card data state, shared by the first-run screen and Settings. Polls while a download is running. */
function useStatus() {
  return useQuery({ queryKey: ["status"], queryFn: api.status, refetchInterval: (q) => (q.state.data?.cards.running ? 1000 : false) });
}

function App() {
  const route = useApp((s) => s.route);
  const claudeOpen = useApp((s) => s.claudeOpen);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const status = useStatus();
  const s = status.data;

  // Once a download finishes, anything that failed for lack of card data should be asked for again.
  const running = s?.cards.running ?? false;
  const qc = useQueryClient();
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => {
    if (wasRunning && !running) void qc.invalidateQueries();
    setWasRunning(running);
  }, [running, wasRunning, qc]);

  const nav = (href: string, label: string, active: boolean) => (
    <a href={href} aria-current={active ? "page" : undefined} className={`rounded-md px-3 py-1 font-medium ${active ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}>{label}</a>
  );
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 flex-none items-center gap-5 border-b border-line bg-panel px-4">
        <a href="#/decks" className="text-lg font-bold">MtgDeckLab</a>
        <nav className="flex gap-1">
          {nav("#/decks", "Decks", ["decks", "deck", "compare"].includes(route.page))}
          {nav("#/games", "Games", ["games", "play"].includes(route.page))}
        </nav>
        <div className="ml-auto flex gap-2">
          <button className="btn btn-quiet btn-icon" aria-label="Settings" title="Settings" onClick={() => useApp.setState({ settingsOpen: true })}><SettingsIcon size={18} /></button>
          <button className={`btn ${claudeOpen ? "border-gold" : ""}`} aria-pressed={claudeOpen} onClick={() => setClaudeOpen(!claudeOpen)}><MessageSquare size={16} /> Claude</button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-auto">
          {status.isError ? (
            <div className="m-auto max-w-md p-10 text-center"><p className="mb-3">{errorText(status.error)}</p><button className="btn" onClick={() => void status.refetch()}>Try again</button></div>
          ) : !s ? null : !s.cards.cards ? <FirstRun /> : <Page />}
        </main>
        {claudeOpen && s && <ClaudePanel />}
      </div>
      {settingsOpen && <Settings />}
      <CardViewer />
      <PreviewLayer />
      <Toasts />
    </div>
  );
}

function Page() {
  const r = useApp((s) => s.route);
  switch (r.page) {
    case "decks": return <Library />;
    case "deck": return <Editor key={r.id} id={r.id} tab={r.tab} />;
    case "compare": return <Compare a={r.a} b={r.b} />;
    case "games": return <Games />;
    case "play": return <TablePage key={r.id} id={r.id} />;
  }
}

function UpdateCards({ label }: { label: string }) {
  const status = useStatus();
  const c = status.data?.cards;
  const start = () => void api.updateCards().then(() => status.refetch(), showError);
  return (
    <div className="space-y-2">
      <button className="btn btn-primary" disabled={c?.running} onClick={start}>{c?.running ? "Downloading…" : label}</button>
      {c?.running && <p className="text-muted" role="status">{c.stage}…</p>}
      {c?.error && <p className="text-bad" role="alert">{c.error}</p>}
    </div>
  );
}

function FirstRun() {
  return (
    <div className="mx-auto max-w-lg p-10">
      <h1 className="mb-2 text-2xl font-bold">Get the card data first</h1>
      <p className="mb-5">The app keeps its own copy of every Magic card, with rulings, so searching and playing work quickly. The download is about 37 MB from Scryfall and takes under a minute on most connections. Pictures are fetched as you see them.</p>
      <UpdateCards label="Download card data" />
    </div>
  );
}

function Settings() {
  const status = useStatus();
  const [key, setKey] = useState("");
  const close = () => useApp.setState({ settingsOpen: false });
  const s = status.data;
  if (!s) return null;
  const save = (patch: { model?: string; apiKey?: string | null }, done: string) =>
    api.saveSettings(patch).then(() => { toast(done); setKey(""); void status.refetch(); }, showError);
  return (
    <Dialog title="Settings" onClose={close} width={560}>
      <div className="space-y-7">
        <section className="space-y-3">
          <h3 className="text-lg font-bold">Claude</h3>
          <div>
            <span className="label">Model</span>
            <Segmented label="Model" value={s.claude.model} onChange={(model) => void save({ model }, "Model changed.")} options={[{ value: "claude-opus-5-5", label: "Opus 5.5" }, { value: "claude-sonnet-5-5", label: "Sonnet 5.5" }]} />
            <p className="mt-1 text-sm text-muted">Opus gives the strongest advice. Sonnet uses less of your plan's allowance.</p>
          </div>
          <p>{s.claude.apiKeySet ? "Using your API key. Chats are billed to it." : "Using your Claude Code sign-in. Chats count toward your plan's usage limits."}</p>
          {s.claude.apiKeySet ? (
            <button className="btn" onClick={() => void save({ apiKey: null }, "API key removed.")}>Remove API key</button>
          ) : (
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void save({ apiKey: key.trim() }, "API key saved."); }}>
              <div className="flex-1">
                <Field label="API key (optional)" hint="Stored only in this app's data folder."><input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" /></Field>
              </div>
              <button className="btn mb-6" disabled={!key.trim()}>Save key</button>
            </form>
          )}
        </section>
        <section className="space-y-3">
          <h3 className="text-lg font-bold">Card data</h3>
          <p>{s.cards.cards.toLocaleString()} cards{s.cards.updated ? `, updated ${ago(s.cards.updated)}` : ""}. Update after a new set, or for current prices and bans.</p>
          <UpdateCards label="Update card data" />
        </section>
      </div>
    </Dialog>
  );
}

/** A crash in one screen shows a message instead of a blank window. Nothing is lost: the server holds the decks and games. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto max-w-md p-12 text-center">
        <h1 className="mb-2 text-xl font-bold">This screen stopped working</h1>
        <p className="mb-4">Your decks and games are saved.</p>
        <button className="btn" onClick={() => { window.location.hash = "/decks"; window.location.reload(); }}>Back to decks</button>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Guard><App /></Guard>
    </QueryClientProvider>
  </StrictMode>,
);
