import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { api, ApiError } from "../../lib/api.ts";
import type { Deck, DeckCard, DeckChange } from "../../lib/api.ts";
import { showError, toast } from "../../lib/store.ts";

/** A saved deck plus edits. Edits run one after another, each based on the revision the previous one produced. */
export function useDeck(id: string) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["deck", id], queryFn: () => api.deck(id), staleTime: 0 });
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const put = useCallback((d: Deck) => {
    qc.setQueryData(["deck", d.id], d);
    for (const key of ["decks", "revisions", "compare", "combos", "scenarios"]) void qc.invalidateQueries({ queryKey: [key] });
  }, [qc]);

  const run = useCallback((edit: (d: Deck) => Promise<Deck>): Promise<boolean> => {
    const job = queue.current.then(async () => {
      const d = qc.getQueryData<Deck>(["deck", id]);
      if (!d) return false;
      try {
        put(await edit(d));
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ["deck", id] });
        showError(e);
        return false;
      }
    });
    queue.current = job;
    return job;
  }, [id, put, qc]);

  const change = useCallback((changes: DeckChange[], done?: string) => {
    const back = changes.map((c) => ({ ...c, delta: -c.delta }));
    return run((d) => api.changeDeck(d.id, d.rev, changes)).then((ok) => {
      if (ok && done) toast(done, { action: { label: "Undo", run: () => void run((d) => api.changeDeck(d.id, d.rev, back)) } });
      return ok;
    });
  }, [run]);

  /** Edits that change more than quantities (categories, pictures, boards). */
  const update = useCallback((fn: (cards: DeckCard[]) => DeckCard[]) => run((d) => api.saveCards(d.id, d.rev, fn(d.cards))), [run]);

  return { q, deck: q.data, run, change, update, put };
}

export type DeckApi = ReturnType<typeof useDeck>;
