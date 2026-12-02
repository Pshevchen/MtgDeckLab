import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Field, Segmented } from "../../components/ui.tsx";
import { api } from "../../lib/api.ts";
import { go, recall, remember, showError, useApp } from "../../lib/store.ts";

export function StartGame({ deckId, deckName, scenarioId, onClose }: { deckId: string; deckName: string; scenarioId?: string; onClose: () => void }) {
  const scenarios = useQuery({ queryKey: ["scenarios", deckId], queryFn: () => api.scenarios(deckId) });
  const [mode, setMode] = useState(recall("mode", "rules") as "rules" | "tabletop");
  const [opponents, setOpponents] = useState(Number(recall("opponents", "3")));
  const [scenario, setScenario] = useState(scenarioId ?? "");
  const [seed, setSeed] = useState("");
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true);
    remember("mode", mode);
    remember("opponents", String(opponents));
    const s = scenarios.data?.find((x) => x.id === scenario);
    try {
      const g = await api.createGame({ deckId, mode, opponents, ...(seed ? { seed: Number(seed) } : {}), ...(s ? { scenario: s.scenario, scenarioName: s.name } : {}) });
      useApp.setState({ game: g, deckId });
      go(`play/${g.id}`);
      onClose();
    } catch (e) {
      showError(e);
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Play ${deckName}`} onClose={onClose} width={520} footer={<button className="btn btn-primary" disabled={busy || (!!scenario && !scenarios.data)} onClick={() => void start()}>Start game</button>}>
      <div className="space-y-5">
        <div>
          <span className="label">Mode</span>
          <Segmented label="Mode" value={mode} onChange={setMode} options={[{ value: "rules", label: "Rules" }, { value: "tabletop", label: "Tabletop" }]} />
          <p className="mt-1 text-muted">{mode === "rules" ? "The game runs turns, mana, the stack and combat, and stops illegal plays." : "Nothing is enforced. Move cards freely, like practising alone at a table."} You can switch during the game.</p>
        </div>
        <div>
          <span className="label">Dummy opponents</span>
          <Segmented label="Dummy opponents" value={opponents} onChange={setOpponents} options={[0, 1, 2, 3].map((n) => ({ value: n, label: String(n) }))} />
        </div>
        <Field label="Opening">
          <select className="input" value={scenario} onChange={(e) => setScenario(e.target.value)}>
            <option value="">Random shuffle</option>
            {scenarios.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Shuffle number (optional)" hint="Use the same number to get the same shuffle again. Each game shows its number in the log.">
          <input className="input w-48" type="number" min={1} max={2147483647} value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, "").slice(0, 9))} placeholder="Random" />
        </Field>
      </div>
    </Dialog>
  );
}
