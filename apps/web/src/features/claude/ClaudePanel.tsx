import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Plus, SendHorizontal, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ManaText, NamedCard } from "../../components/cards.tsx";
import { ago, useMenu } from "../../components/ui.tsx";
import { api, streamChat } from "../../lib/api.ts";
import type { ChatMessage, ChatPart, Proposal } from "../../lib/api.ts";
import { errorText, go, recall, remember, showError, toast, useApp } from "../../lib/store.ts";

export function ClaudePanel() {
  const draft = useApp((s) => s.draft);
  const route = useApp((s) => s.route);
  const game = useApp((s) => s.game);
  const deckId = useApp((s) => s.deckId);
  const atTable = route.page === "play" && game?.id === route.id;
  const contextDeck = route.page === "deck" ? route.id : atTable ? game.deckId : route.page === "compare" ? null : deckId;
  const decks = useQuery({ queryKey: ["decks"], queryFn: api.decks });
  const deckName = decks.data?.find((d) => d.id === contextDeck)?.name;

  const [chatId, setChatId] = useState<string | null>(recall("chat", "") || null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});
  const [text, setText] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const menu = useMenu();
  const qc = useQueryClient();

  const open = async (id: string) => {
    try {
      const c = await api.chat(id);
      setMessages(c.messages);
      setProposals(Object.fromEntries(c.proposals.map((p) => [p.id, p])));
      setChatId(id);
      remember("chat", id);
    } catch {
      fresh();
    }
  };
  const fresh = () => {
    setChatId(null);
    setMessages([]);
    setProposals({});
    remember("chat", "");
  };
  useEffect(() => {
    if (chatId) void open(chatId);
    return () => abort.current?.abort();
    // Only when the panel opens.
  }, []);
  useEffect(() => {
    if (draft === null) return;
    setText(draft);
    useApp.setState({ draft: null });
    const el = input.current;
    if (el) requestAnimationFrame(() => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  }, [draft]);
  // Follow the reply unless the user has scrolled up.
  const stick = useRef(true);
  useEffect(() => {
    if (stick.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, working]);

  const addPart = (part: ChatPart) => setMessages((all) => {
    const last = all.at(-1)!;
    const parts = [...last.parts];
    const tail = parts.at(-1);
    if (part.type === "text" && tail?.type === "text") parts[parts.length - 1] = { ...tail, text: (tail.text ?? "") + (part.text ?? "") };
    else parts.push(part);
    return [...all.slice(0, -1), { ...last, parts }];
  });
  const addError = (error: string) => setMessages((all) => [...all.slice(0, -1), { ...all.at(-1)!, error }]);

  const send = async () => {
    const message = text.trim();
    if (!message || busy) return;
    setText("");
    setBusy(true);
    setWorking("Thinking");
    stick.current = true;
    setMessages((m) => [...m, { role: "user", parts: [{ type: "text", text: message }] }, { role: "assistant", parts: [] }]);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      await streamChat({ chatId, message, deckId: contextDeck ?? null, gameId: atTable ? game.id : null, revealLibrary: reveal && atTable }, (e) => {
        if (e.type === "start") { setChatId(e.chatId); remember("chat", e.chatId); }
        if (e.type === "text") { setWorking(null); addPart({ type: "text", text: e.text }); }
        if (e.type === "tool") { setWorking(e.text); addPart({ type: "tool", text: e.text }); }
        if (e.type === "proposal") { setProposals((p) => ({ ...p, [e.proposal.id]: e.proposal })); addPart({ type: "proposal", proposalId: e.proposal.id }); }
        if (e.type === "error") addError(e.message);
      }, ctl.signal);
    } catch (e) {
      addError(errorText(e));
    }
    setBusy(false);
    setWorking(null);
    void qc.invalidateQueries({ queryKey: ["chats"] });
  };

  const decide = async (p: Proposal, yes: boolean) => {
    try {
      if (!yes) {
        const r = await api.rejectProposal(p.id);
        return setProposals((all) => ({ ...all, [p.id]: r }));
      }
      const r = await api.applyProposal(p.id);
      setProposals((all) => ({ ...all, [p.id]: r.proposal }));
      if (r.game && useApp.getState().game?.id === r.game.id) useApp.setState({ game: r.game });
      // Applying automation changes games in progress on the server, so reload the open one.
      const g = useApp.getState().game;
      if (p.payload.kind === "cardScript" && g) void api.game(g.id).then((n) => { if (useApp.getState().game?.id === n.id) useApp.setState({ game: n }); }, () => undefined);
      void qc.invalidateQueries({ predicate: (q) => ["deck", "decks", "revisions", "scenarios", "compare", "combos", "card"].includes(String(q.queryKey[0])) });
      if (p.payload.kind === "newDeck" && r.deckId) toast("Deck created.", { action: { label: "Open it", run: () => go(`deck/${r.deckId}`) } });
      if (p.payload.kind === "scenario" && r.deckId) toast("Scenario saved.", { action: { label: "See scenarios", run: () => go(`deck/${r.deckId}/scenarios`) } });
    } catch (e) {
      showError(e);
    }
  };

  const history = async (e: React.MouseEvent) => {
    const at = { clientX: e.clientX, clientY: e.clientY };
    try {
      const list = await api.chats();
      menu.open(at, list.length ? [...list.map((c) => ({ label: c.title, hint: ago(c.updated), run: () => void open(c.id) })), ...(chatId ? [{ label: "Delete this conversation", danger: true, run: () => void api.deleteChat(chatId).then(fresh, showError) }] : [])] : [{ label: "No earlier conversations", disabled: true }]);
    } catch (err) {
      showError(err);
    }
  };
  const ideas = atTable
    ? ["What's my best play this turn?", "Is this hand worth keeping?", "What am I hoping to draw?"]
    : contextDeck ? ["What are this deck's weak spots?", "Suggest five swaps under $20", "Stage a strong opening hand to practise"] : ["Build me a Commander deck around elves, under $100", "Which of my decks is the strongest?"];

  return (
    <aside className="flex w-[370px] flex-none flex-col border-l border-line bg-panel" aria-label="Claude">
      <header className="flex items-center gap-1 border-b border-line py-1.5 pr-2 pl-4">
        <div className="min-w-0 flex-1 leading-tight"><h2 className="font-bold">Claude</h2><p className="truncate text-sm text-muted">{atTable ? "Sees this game and its deck" : deckName ? `Sees ${deckName}` : "Sees your saved decks"}</p></div>
        <button className="btn btn-quiet btn-icon" aria-label="New conversation" title="New conversation" disabled={busy} onClick={fresh}><Plus size={17} /></button>
        <button className="btn btn-quiet btn-icon" aria-label="Earlier conversations" title="Earlier conversations" disabled={busy} onClick={(e) => void history(e)}><History size={17} /></button>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {!messages.length && (
          <div className="space-y-2">
            <p>Ask about {atTable ? "your hand, the board or the next play" : "your decks, or describe one to build"}. Claude suggests changes and you decide whether to apply them.</p>
            {ideas.map((i) => <button key={i} className="btn h-auto w-full justify-start py-1.5 text-left whitespace-normal" onClick={() => { setText(i); input.current?.focus(); }}>{i}</button>)}
          </div>
        )}
        {messages.map((m, i) => m.role === "user" ? (
          <p key={i} className="ml-8 rounded-lg bg-raised px-3 py-2 whitespace-pre-wrap">{m.parts[0]?.text}</p>
        ) : <Reply key={i} m={m} proposals={proposals} onDecide={decide} />)}
        {working && <p className="text-muted" role="status">{working}…</p>}
      </div>
      <div className="border-t border-line p-3">
        {atTable && <label className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} /> Claude sees library order</label>}
        <div className="flex items-end gap-2">
          <textarea
            ref={input} className="input max-h-40 min-h-16 resize-none" aria-label="Message to Claude" placeholder="Ask Claude" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          />
          {busy ? <button className="btn btn-icon" aria-label="Stop Claude" title="Stop" onClick={() => abort.current?.abort()}><Square size={15} /></button> : <button className="btn btn-primary btn-icon" aria-label="Send" title="Send" disabled={!text.trim()} onClick={() => void send()}><SendHorizontal size={16} /></button>}
        </div>
      </div>
      {menu.element}
    </aside>
  );
}

function Reply({ m, proposals, onDecide }: { m: ChatMessage; proposals: Record<string, Proposal>; onDecide: (p: Proposal, yes: boolean) => Promise<void> }) {
  const looked = [...new Set(m.parts.filter((p) => p.type === "tool").map((p) => p.text!))];
  return (
    <div className="space-y-3">
      {looked.length > 0 && <details className="text-sm text-muted"><summary className="cursor-pointer">{looked.length === 1 ? looked[0] : `${looked.length} steps`}</summary>{looked.length > 1 && <ul className="mt-1 list-disc pl-5">{looked.map((l) => <li key={l} className="break-words">{l}</li>)}</ul>}</details>}
      {m.parts.map((p, i) => p.type === "text" ? <Prose key={i} text={p.text ?? ""} /> : p.type === "proposal" && proposals[p.proposalId!] ? <ProposalCard key={i} p={proposals[p.proposalId!]!} onDecide={onDecide} /> : null)}
      {m.error && <p className="text-bad" role="alert">{m.error}</p>}
    </div>
  );
}

/** Markdown with [[Card Name]] turned into card links and {G} into symbols. */
function Prose({ text }: { text: string }) {
  const enrich = (children: ReactNode): ReactNode => {
    if (typeof children === "string") return children.split(/(\[\[[^\]]+\]\])/).map((x, i) => (x.startsWith("[[") && x.endsWith("]]") ? <NamedCard key={i} name={x.slice(2, -2)} /> : <ManaText key={i} text={x} />));
    if (Array.isArray(children)) return children.map((c, i) => <span key={i}>{enrich(c as ReactNode)}</span>);
    return children;
  };
  const components = useMemo(() => {
    const wrap = (Tag: "p" | "li" | "td" | "th" | "strong" | "em" | "h1" | "h2" | "h3") => ({ children }: { children?: ReactNode }) => <Tag>{enrich(children)}</Tag>;
    return {
      p: wrap("p"), li: wrap("li"), td: wrap("td"), th: wrap("th"), strong: wrap("strong"), em: wrap("em"), h1: wrap("h1"), h2: wrap("h2"), h3: wrap("h3"),
      // Pictures could fetch from anywhere, so they are never shown; links open in a new tab.
      img: () => null, a: ({ href, children }: { href?: string; children?: ReactNode }) => <a className="underline" href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
    };
  }, []);
  return <div className="md"><Markdown remarkPlugins={[remarkGfm]} components={components}>{text}</Markdown></div>;
}

function ProposalCard({ p, onDecide }: { p: Proposal; onDecide: (p: Proposal, yes: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const x = p.payload;
  const go_ = (yes: boolean) => { setBusy(true); void onDecide(p, yes).finally(() => setBusy(false)); };
  const row = (c: { name: string; delta: number; why?: string }, i: number) => (
    <li key={i} className="flex gap-2"><span className={`w-6 flex-none text-right font-bold ${c.delta > 0 ? "text-good" : "text-bad"}`}>{c.delta > 0 ? "+" : "−"}{Math.abs(c.delta)}</span><span><NamedCard name={c.name} />{c.why && <span className="block text-sm text-muted">{c.why}</span>}</span></li>
  );
  return (
    <section className="rounded-lg border border-gold/60 bg-room p-3" aria-label={`Suggestion: ${p.title}`}>
      <h3 className="font-bold">{p.title}</h3>
      {p.reason && <p className="mt-0.5 text-sm text-muted">{p.reason}</p>}
      <div className="mt-2">
        {x.kind === "deckChanges" && <><p className="mb-1 text-sm text-muted">For {x.deckName}</p><ul className="space-y-1">{[...x.changes].sort((a, b) => a.delta - b.delta).map(row)}</ul></>}
        {x.kind === "newDeck" && (
          <>
            <p>{x.cards.reduce((n, c) => n + c.qty, 0)} cards, about ${x.usd.toFixed(2)}. Commander: {x.cards.filter((c) => c.board === "commander").map((c) => <NamedCard key={c.id} name={c.name} />)}</p>
            <details className="mt-1"><summary className="cursor-pointer text-muted">See the list</summary><ul className="mt-1 max-h-72 overflow-y-auto">{x.cards.filter((c) => c.board === "main").map((c) => <li key={c.id}>{c.qty} <NamedCardLazy name={c.name} /></li>)}</ul></details>
            {x.notes && <p className="mt-2 text-sm">{x.notes}</p>}
          </>
        )}
        {x.kind === "gameActions" && <><ol className="list-decimal pl-5">{x.steps.map((l, i) => <li key={i}><ManaText text={l} /></li>)}</ol>{x.force && <p className="mt-1 text-sm text-warn">Skips the rules checks.</p>}</>}
        {x.kind === "scenario" && <><p className="text-sm text-muted">Scenario for {x.deckName}</p>{x.summary.map((l) => <p key={l}>{l}</p>)}{x.notes && <p className="mt-1 text-sm whitespace-pre-wrap">{x.notes}</p>}</>}
        {x.kind === "cardScript" && <p>{x.summary}</p>}
      </div>
      {p.status === "open" ? (
        <div className="mt-3 flex gap-2"><button className="btn btn-primary" disabled={busy} onClick={() => go_(true)}>{x.kind === "newDeck" ? "Create deck" : x.kind === "scenario" ? "Save scenario" : "Apply"}</button><button className="btn" disabled={busy} onClick={() => go_(false)}>Reject</button></div>
      ) : <p className={`mt-2 text-sm font-medium ${p.status === "applied" ? "text-good" : "text-muted"}`}>{p.status === "applied" ? `Applied. ${p.result}.` : "Rejected"}</p>}
    </section>
  );
}

/** Looks the card up only when pointed at, so a 100-card list doesn't send 100 requests. */
function NamedCardLazy({ name }: { name: string }) {
  const [live, setLive] = useState(false);
  return live ? <NamedCard name={name} /> : <span onMouseEnter={() => setLive(true)}>{name}</span>;
}
