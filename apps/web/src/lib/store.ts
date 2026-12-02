import type { CardDef } from "@mdl/engine";
import { useEffect } from "react";
import { create } from "zustand";
import { ApiError } from "./api.ts";
import type { GameView } from "./api.ts";

// ---------------------------------------------------------------- routes (hash based, so no server support is needed)

export type Route =
  | { page: "decks" }
  | { page: "deck"; id: string; tab: "cards" | "scenarios" | "history" }
  | { page: "compare"; a: string; b: string }
  | { page: "play"; id: string }
  | { page: "games" };

export function parseRoute(hash: string): Route {
  const [page, a, b] = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (page === "deck" && a) return { page, id: a, tab: b === "scenarios" || b === "history" ? b : "cards" };
  if (page === "compare" && a && b) return { page, a, b };
  if (page === "play" && a) return { page, id: a };
  if (page === "games") return { page };
  return { page: "decks" };
}

export const go = (path: string) => {
  window.location.hash = `/${path}`;
};

// ---------------------------------------------------------------- app state

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "bad";
  action?: { label: string; run: () => void };
}

export interface Preview {
  def: CardDef;
  face: number;
  /** Where the pointer is, so the preview can stay out of the way. */
  x: number;
  y: number;
}

interface AppState {
  route: Route;
  claudeOpen: boolean;
  /** Text to put in Claude's box, e.g. from "Ask Claude". */
  draft: string | null;
  preview: Preview | null;
  viewing: { def: CardDef; face: number } | null;
  toasts: Toast[];
  game: GameView | null;
  /** The deck Claude should treat as open. */
  deckId: string | null;
  settingsOpen: boolean;
  set: (p: Partial<AppState>) => void;
}

const stored = (key: string, fallback: string) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
export const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows may refuse; remembering is only a convenience.
  }
};
export const recall = stored;

export const useApp = create<AppState>((set) => ({
  route: parseRoute(window.location.hash), claudeOpen: stored("claude", "1") === "1", draft: null, preview: null, viewing: null, toasts: [], game: null, deckId: null, settingsOpen: false,
  set: (p) => set(p),
}));

window.addEventListener("hashchange", () => useApp.setState({ route: parseRoute(window.location.hash), preview: null, viewing: null, toasts: useApp.getState().toasts.filter((t) => !t.action) }));

let toastId = 1;
export function toast(text: string, o: { tone?: Toast["tone"]; action?: Toast["action"]; ms?: number } = {}) {
  const id = toastId++;
  const t: Toast = { id, text, tone: o.tone ?? "info", ...(o.action ? { action: o.action } : {}) };
  useApp.setState((s) => ({ toasts: [...s.toasts.filter((x) => x.text !== text).slice(-2), t] }));
  setTimeout(() => dismiss(id), o.ms ?? (o.action ? 8000 : 4500));
}
export const dismiss = (id: number) => useApp.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");
export const showError = (e: unknown) => {
  if (!(e instanceof ApiError)) console.error(e);
  toast(errorText(e), { tone: "bad" });
};

export function setClaudeOpen(open: boolean) {
  remember("claude", open ? "1" : "0");
  useApp.setState({ claudeOpen: open });
}
export function askClaude(draft: string) {
  setClaudeOpen(true);
  useApp.setState({ draft });
}

export const viewCard = (def: CardDef, face = 0) => useApp.setState({ viewing: { def, face }, preview: null });

/** Runs `fn` for key presses that aren't typed into a field or aimed at an open dialog. */
export function useKeys(fn: (e: KeyboardEvent) => void) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable], dialog") || document.querySelector("dialog[open]")) return;
      fn(e);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });
}
