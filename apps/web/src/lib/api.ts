import type { ActionInput, CardDef, Color, GameState, Scenario, ScenarioInput } from "@mdl/engine";

// ---------------------------------------------------------------- types returned by the server

export interface Automation {
  level: "auto" | "partial" | "manual";
  manual: string[];
}
export interface CardInfo {
  def: CardDef;
  typeLine: string;
  usd: number | null;
  edhrec: number | null;
  rarity: string;
  set: string;
  gameChanger: boolean;
  legalities: Record<string, string>;
  automation: Automation;
}
export interface CardDetail extends CardInfo {
  rulings: { published: string; comment: string }[];
  savedScript: boolean;
}
export interface Printing {
  id: string;
  set: string;
  setName: string;
  number: string;
  released: string;
  usd: string | null;
}
export type Board = "main" | "commander" | "side" | "maybe";
export interface DeckCard {
  id: string;
  qty: number;
  board: Board;
  category?: string;
  print?: string;
}
export const FORMATS = ["commander", "standard", "pioneer", "modern", "legacy", "vintage", "pauper", "casual"] as const;
export type Format = (typeof FORMATS)[number];
export interface DeckStats {
  total: number;
  curve: number[];
  pips: Record<Color, number>;
  sources: Record<Color, number>;
  types: Record<string, number>;
  automation: { auto: number; partial: number; manual: number };
  roles: Record<string, number>;
  usd: number;
  unpriced: number;
  averageCmc: number;
}
export interface DeckIssue {
  severity: "error" | "warning";
  text: string;
  cards?: string[];
}
export interface DeckBase {
  id: string;
  name: string;
  format: Format;
  commanderKey: string;
  cards: DeckCard[];
  notes: string;
  rev: number;
  updated: string;
}
export interface Deck extends DeckBase {
  info: Record<string, CardInfo>;
  stats: DeckStats;
  issues: DeckIssue[];
  roles: Record<string, string[]>;
}
export interface DeckSummary {
  id: string;
  name: string;
  format: Format;
  commanderKey: string;
  updated: string;
  rev: number;
  notes: string;
  count: number;
  errors: number;
  commanders: { id: string; name: string; imageId: string; identity: Color[] }[];
}
export interface DeckChange {
  id: string;
  board: Board;
  delta: number;
}
export interface Comparison {
  a: DeckBase;
  b: DeckBase;
  onlyA: DeckChange[];
  onlyB: DeckChange[];
  statsA: DeckStats;
  statsB: DeckStats;
  info: Record<string, CardInfo>;
}
export interface ParsedImport {
  cards: DeckCard[];
  unknown: { line: string; qty: number; board: Board; suggestions: string[] }[];
  commanderGuess: string[];
  info: Record<string, CardInfo>;
}
export interface SavedScenario {
  id: string;
  deckId: string;
  name: string;
  notes: string;
  scenario: Scenario;
  updated: string;
}
export interface Combo {
  id: string;
  cards: { id: string; name: string; zones: string[]; mustBeCommander: boolean }[];
  needs: string[];
  produces: string[];
  steps: string;
  prerequisites: string;
  mana: string;
  popularity: number;
  missing: { id: string; name: string }[];
}
export interface GameSetup {
  deckId: string;
  mode: "rules" | "tabletop";
  opponents: number;
  seed?: number;
  scenario?: ScenarioInput;
  scenarioName?: string;
}
export interface GameView {
  id: string;
  deckId: string | null;
  name: string;
  rev: number;
  canUndo: number;
  canRedo: number;
  setup: GameSetup;
  state: GameState;
}
export interface GameSummary {
  id: string;
  deckId: string | null;
  name: string;
  turn: number;
  mode: string;
  updated: string;
}
export interface Status {
  cards: { running: boolean; stage: string; error: string | null; cards: number; updated: string | null };
  claude: { model: string; apiKeySet: boolean };
}

export type ProposalPayload =
  | { kind: "deckChanges"; deckId: string; deckName: string; changes: (DeckChange & { name: string; why?: string })[] }
  | { kind: "newDeck"; name: string; format: Format; cards: (DeckCard & { name: string })[]; notes: string; usd: number }
  | { kind: "gameActions"; gameId: string; steps: string[]; force: boolean }
  | { kind: "scenario"; deckId: string; deckName: string; name: string; notes: string; summary: string[] }
  | { kind: "cardScript"; key: string; name: string; summary: string };
export interface Proposal {
  id: string;
  title: string;
  reason: string;
  payload: ProposalPayload;
  status: "open" | "applied" | "rejected";
  result: string;
}
export interface ChatPart {
  type: "text" | "tool" | "proposal";
  text?: string;
  proposalId?: string;
}
export interface ChatMessage {
  role: "user" | "assistant";
  parts: ChatPart[];
  error?: string;
}
export type ChatEvent =
  | { type: "start"; chatId: string }
  | { type: "text"; text: string }
  | { type: "tool"; text: string }
  | { type: "proposal"; proposal: Proposal }
  | { type: "error"; message: string }
  | { type: "done" };

// ---------------------------------------------------------------- requests

export class ApiError extends Error {
  readonly status: number;
  readonly game: GameView | null;
  constructor(message: string, status: number, game: GameView | null = null) {
    super(message);
    this.status = status;
    this.game = game;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  } catch {
    throw new ApiError("The app's server isn't running. Start it with scripts\\dev.ps1 and try again.", 0);
  }
  const data = (await res.json().catch(() => null)) as ({ error?: string; game?: GameView } & T) | null;
  if (!res.ok) throw new ApiError(data?.error ?? "The app's server isn't responding. Check that it is still running.", res.status, data?.game ?? null);
  return data as T;
}

const get = <T>(url: string) => request<T>("GET", url);
const post = <T>(url: string, body: unknown = {}) => request<T>("POST", url, body);
const q = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();

export const api = {
  status: () => get<Status>("/api/status"),
  updateCards: () => post<Status["cards"]>("/api/cards/update"),
  search: (query: string, o: { limit?: number; offset?: number; order?: string; tokens?: boolean } = {}) =>
    get<{ total: number; cards: CardInfo[] }>(`/api/cards/search?${q({ q: query, limit: o.limit ?? 60, offset: o.offset ?? 0, order: o.order ?? "edhrec", tokens: o.tokens ? 1 : 0 })}`),
  card: (id: string) => get<CardDetail>(`/api/cards/${encodeURIComponent(id)}`),
  named: (name: string) => get<CardInfo>(`/api/cards/named?${q({ name })}`),
  tokenImage: (name: string, power: string, toughness: string, colors: string) => get<{ imageId: string | null }>(`/api/cards/token-image?${q({ name, power, toughness, colors })}`),
  prints: (id: string) => get<Printing[]>(`/api/cards/${id}/prints`),
  removeScript: (id: string) => request<{ ok: true }>("DELETE", `/api/cards/${id}/script`),

  decks: () => get<DeckSummary[]>("/api/decks"),
  deck: (id: string) => get<Deck>(`/api/decks/${id}`),
  parse: (text: string) => post<ParsedImport>("/api/decks/parse", { text }),
  createDeck: (d: { name: string; format: Format; cards: DeckCard[]; notes?: string }) => post<Deck>("/api/decks", d),
  saveCards: (id: string, rev: number, cards: DeckCard[]) => request<Deck>("PUT", `/api/decks/${id}/cards`, { rev, cards }),
  changeDeck: (id: string, rev: number, changes: DeckChange[]) => post<Deck>(`/api/decks/${id}/changes`, { rev, changes }),
  patchDeck: (id: string, patch: { name?: string; notes?: string; format?: Format }) => request<Deck>("PATCH", `/api/decks/${id}`, patch),
  duplicate: (id: string, name: string) => post<Deck>(`/api/decks/${id}/duplicate`, { name }),
  deleteDeck: (id: string) => request<{ ok: true }>("DELETE", `/api/decks/${id}`),
  compare: (a: string, b: string) => get<Comparison>(`/api/decks/compare?${q({ a, b })}`),
  revisions: (id: string) => get<{ rev: number; summary: string; created: string; cards: number }[]>(`/api/decks/${id}/revisions`),
  restore: (id: string, rev: number) => post<Deck>(`/api/decks/${id}/restore`, { rev }),
  combos: (id: string) => get<{ included: Combo[]; almost: Combo[] }>(`/api/decks/${id}/combos`),

  scenarios: (deckId: string) => get<SavedScenario[]>(`/api/decks/${deckId}/scenarios`),
  saveScenario: (deckId: string, id: string | null, s: { name: string; notes: string; scenario: ScenarioInput }) =>
    request<SavedScenario>(id ? "PUT" : "POST", `/api/decks/${deckId}/scenarios${id ? `/${id}` : ""}`, s),
  deleteScenario: (id: string) => request<{ ok: true }>("DELETE", `/api/scenarios/${id}`),

  games: () => get<GameSummary[]>("/api/games"),
  game: (id: string) => get<GameView>(`/api/games/${id}`),
  createGame: (s: GameSetup) => post<GameView>("/api/games", s),
  deleteGame: (id: string) => request<{ ok: true }>("DELETE", `/api/games/${id}`),
  act: (id: string, rev: number, actions: ActionInput[], force: boolean) => post<GameView>(`/api/games/${id}/act`, { rev, actions, force }),
  undo: (id: string, rev: number) => post<GameView>(`/api/games/${id}/undo`, { rev }),
  redo: (id: string, rev: number) => post<GameView>(`/api/games/${id}/redo`, { rev }),
  swap: (id: string, rev: number, cardId: string, oracleId: string, saveToDeck: boolean) => post<{ view: GameView; deck: DeckBase | null }>(`/api/games/${id}/swap`, { rev, cardId, oracleId, saveToDeck }),

  chats: () => get<{ id: string; title: string; updated: string }[]>("/api/chats"),
  chat: (id: string) => get<{ id: string; title: string; messages: ChatMessage[]; proposals: Proposal[] }>(`/api/chats/${id}`),
  deleteChat: (id: string) => request<{ ok: true }>("DELETE", `/api/chats/${id}`),
  applyProposal: (id: string) => post<{ proposal: Proposal; deckId?: string; scenarioId?: string; game?: GameView }>(`/api/proposals/${id}/apply`),
  rejectProposal: (id: string) => post<Proposal>(`/api/proposals/${id}/reject`),
  saveSettings: (s: { model?: string; apiKey?: string | null }) => request<Status["claude"]>("PUT", "/api/settings", s),
};

/** Sends a chat message and calls `on` for every event until the reply ends. Aborting stops Claude. */
export async function streamChat(
  body: { chatId: string | null; message: string; deckId: string | null; gameId: string | null; revealLibrary: boolean }, on: (e: ChatEvent) => void, signal: AbortSignal,
) {
  let res: Response;
  try {
    res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal.aborted) return;
    throw new ApiError("The app's server isn't running.", 0);
  }
  if (!res.ok || !res.body) throw new ApiError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Claude couldn't be reached.", res.status);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const l of lines) if (l) on(JSON.parse(l) as ChatEvent);
    }
  } catch (e) {
    if (!signal.aborted) throw new ApiError("The connection to the app's server was lost.", 0);
  }
}

export const imageUrl = (imageId: string, size: "small" | "normal" | "large" | "art_crop" = "normal", side: "front" | "back" = "front") => `/img/${size}/${side}/${imageId}`;
