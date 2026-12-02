import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { ago, Failure, Loading } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { errorText, showError, useApp } from "../../lib/store.ts";

export function Games() {
  const q = useQuery({ queryKey: ["games"], queryFn: api.games, staleTime: 0 });
  const qc = useQueryClient();
  if (q.isError) return <Failure text={errorText(q.error)} retry={() => void q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="mb-5 text-2xl font-bold">Games</h1>
      {!q.data.length && <p>No games yet. Open <a className="underline" href="#/decks">Decks</a> and press Play on one.</p>}
      <ul className="panel divide-y divide-line empty:hidden">
        {q.data.map((g) => (
          <li key={g.id} className="flex items-center gap-3 px-4 py-2 hover:bg-raised">
            <a href={`#/play/${g.id}`} className="min-w-0 flex-1">
              <span className="block truncate font-medium">{g.name}</span>
              <span className="text-sm text-muted">{g.turn ? `Turn ${g.turn}` : "Opening hand"}, {g.mode === "rules" ? "Rules" : "Tabletop"}, {ago(g.updated)}</span>
            </a>
            <button
              className="btn btn-quiet btn-icon" aria-label={`Delete game ${g.name}`}
              onClick={() => void api.deleteGame(g.id).then(() => { if (useApp.getState().game?.id === g.id) useApp.setState({ game: null }); void qc.invalidateQueries({ queryKey: ["games"] }); }, showError)}
            ><Trash2 size={16} /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
