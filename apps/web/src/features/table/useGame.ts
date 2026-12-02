import type { ActionInput } from "@mdl/engine";
import { api, ApiError } from "../../lib/api.ts";
import type { GameView } from "../../lib/api.ts";
import { showError, toast, useApp } from "../../lib/store.ts";

// One game is open at a time and lives in the app store, so the Claude panel can update it too.
// Requests run in order; each uses the newest revision.

let queue: Promise<unknown> = Promise.resolve();

const setGame = (g: GameView) => {
  if (useApp.getState().game?.id === g.id) useApp.setState({ game: g, preview: null });
};

function enqueue(job: (g: GameView) => Promise<GameView>, onRefused?: (e: ApiError) => void): Promise<boolean> {
  const next = queue.then(async () => {
    const g = useApp.getState().game;
    if (!g) return false;
    try {
      setGame(await job(g));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.game) setGame(e.game);
      if (onRefused && e instanceof ApiError && e.status === 422) onRefused(e);
      else showError(e);
      return false;
    }
  });
  queue = next;
  return next;
}

/** Does something in the game. If Rules mode refuses, the message offers to do it anyway. */
export function act(actions: ActionInput | ActionInput[], o: { force?: boolean; noForce?: boolean } = {}): Promise<boolean> {
  const list = Array.isArray(actions) ? actions : [actions];
  return enqueue((g) => api.act(g.id, g.rev, list, o.force ?? false), (e) => {
    const rules = useApp.getState().game?.state.mode === "rules";
    const canForce = rules && !o.force && !o.noForce;
    toast(e.message, canForce ? { action: { label: "Do it anyway", run: () => void act(list, { force: true }) } } : { tone: "bad" });
  });
}

export const undo = () => enqueue((g) => (g.canUndo ? api.undo(g.id, g.rev) : Promise.resolve(g)));
export const redo = () => enqueue((g) => (g.canRedo ? api.redo(g.id, g.rev) : Promise.resolve(g)));

export const swap = (cardId: string, oracleId: string, saveToDeck: boolean) =>
  enqueue(async (g) => {
    const r = await api.swap(g.id, g.rev, cardId, oracleId, saveToDeck);
    toast(saveToDeck ? `Swapped here and saved to ${r.deck?.name ?? "the deck"}.` : "Swapped for this game only.");
    return r.view;
  });
