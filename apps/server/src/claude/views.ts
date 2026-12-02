// Text descriptions of decks and games for Claude. Compact, but complete enough to reason about.

import { attackReason, chars, faceOf, manaSources, nameOf, playOptions, STEP_LABELS, YOU, MANA_TYPES } from "@mdl/engine";
import type { Card, GameState, Player } from "@mdl/engine";
import type { CardInfo } from "../cards.ts";
import type { Deck, DeckIssue, DeckStats } from "../decks.ts";

const oneLine = (t: string) => t.replace(/\s*\n\s*/g, " / ");

export function cardText(c: CardInfo): string {
  const faces = c.def.faces.map((f) => {
    const stats = f.power !== undefined ? ` ${f.power}/${f.toughness}` : f.loyalty ? ` loyalty ${f.loyalty}` : "";
    return `${f.name} ${f.manaCost} | ${f.typeLine}${stats} | ${oneLine(f.oracleText) || "(no text)"}`;
  });
  return `${faces.join(" // ")} | identity ${c.def.colorIdentity.join("") || "C"}${c.usd !== null ? ` | $${c.usd}` : ""}${c.gameChanger ? " | Game Changer" : ""}`;
}

function permanent(s: GameState, c: Card): string {
  const look = chars(s, c);
  const bits = [`[${c.id}] ${look.name}`];
  if (look.power !== null) bits.push(`${look.power}/${look.toughness}`);
  if (c.isCommander) bits.push("commander");
  if (c.isToken) bits.push("token");
  if (c.tapped) bits.push("TAPPED");
  if (c.sick && look.info.types.includes("creature") && attackReason(s, c)) bits.push("summoning sick");
  for (const [k, n] of Object.entries(c.counters)) if (n) bits.push(`${n} ${k}`);
  if (c.damage) bits.push(`${c.damage} damage`);
  if (c.attachedTo) bits.push(`attached to ${nameOf(s, c.attachedTo)} [${c.attachedTo}]`);
  if (c.attacking) bits.push(`attacking ${nameOf(s, c.attacking)}`);
  if (c.chosenType) bits.push(`chosen type ${c.chosenType}`);
  if (c.note) bits.push(`note: ${c.note}`);
  const extra = look.keywords.filter((k) => !faceOf(s, c).oracleText.toLowerCase().includes(k));
  if (extra.length) bits.push(`gained ${[...new Set(extra)].join(", ")}`);
  return bits.join(", ");
}

const withText = (s: GameState, c: Card, line: string) => {
  const f = faceOf(s, c);
  return `${line} — ${f.manaCost} ${f.typeLine}. ${oneLine(f.oracleText)}`.trim();
};

const names = (s: GameState, ids: string[]) => {
  const m = new Map<string, number>();
  for (const id of ids) m.set(nameOf(s, id), (m.get(nameOf(s, id)) ?? 0) + 1);
  return [...m].sort(([a], [b]) => a.localeCompare(b)).map(([n, k]) => (k > 1 ? `${k} ${n}` : n)).join("; ");
};

const withIds = (s: GameState, ids: string[]) => ids.map((id) => `[${id}] ${nameOf(s, id)}`).join("; ");

function playerLine(s: GameState, p: Player): string {
  const extra = [
    ...Object.entries(p.counters).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`),
    ...Object.entries(p.commanderDamage).filter(([, n]) => n).map(([id, n]) => `${n} commander damage from ${nameOf(s, id)}`),
  ];
  return `${p.name} (${p.id}): ${p.life} life${extra.length ? `, ${extra.join(", ")}` : ""}${p.lost ? ", OUT" : ""}`;
}

/** `revealLibrary`: the user allowed Claude to see the order of the library. */
export function describeGame(s: GameState, revealLibrary: boolean): string {
  const me = s.players[0]!;
  const out: string[] = [];
  out.push(`Mode: ${s.mode === "rules" ? "Rules (the engine enforces the rules)" : "Tabletop (nothing is enforced)"}. Turn ${s.turn}, ${STEP_LABELS[s.step]}. Phase: ${s.phase}${s.result ? ` (${s.result})` : ""}. It is always the user's turn; opponents are dummies that take no turns.`);
  out.push(s.players.map((p) => playerLine(s, p)).join("\n"));
  const pool = MANA_TYPES.filter((t) => s.pool[t]).map((t) => `${s.pool[t]}${t}`).join(" ");
  const sources = new Set(manaSources(s).map((m) => m.id)).size;
  out.push(`Floating mana: ${pool || "none"}. Untapped mana sources: ${sources}. Lands played this turn: ${Math.max(0, s.landsPlayed)}. Spells cast this turn: ${s.spellsCast}.`);

  out.push(`\nHAND (${me.zones.hand.length})`);
  for (const id of me.zones.hand) {
    const c = s.cards[id]!;
    const reasons = playOptions(s, id).filter((o) => o.kind !== "mana").map((o) => `${o.label}${o.cost ? ` ${o.cost}` : ""}: ${o.reason ?? "playable now"}`);
    out.push(withText(s, c, `[${id}] ${nameOf(s, id)}`) + (reasons.length ? ` {${reasons.join(" | ")}}` : ""));
  }
  if (me.zones.command.length) {
    out.push("\nCOMMAND ZONE");
    for (const id of me.zones.command) out.push(withText(s, s.cards[id]!, `[${id}] ${nameOf(s, id)} (cast ${s.cards[id]!.casts} time(s), tax {${2 * s.cards[id]!.casts}})`));
  }
  for (const p of s.players) {
    const mine = s.battlefield.filter((id) => s.cards[id]!.controller === p.id);
    if (p.id !== YOU && !mine.length) continue;
    out.push(`\nBATTLEFIELD of ${p.name}${mine.length ? "" : ": empty"}`);
    const shown = new Set<string>();
    for (const id of mine) {
      const c = s.cards[id]!;
      const first = !shown.has(c.def);
      shown.add(c.def);
      const basic = /\bBasic\b/.test(faceOf(s, c).typeLine);
      out.push(first && !basic ? withText(s, c, permanent(s, c)) : permanent(s, c));
    }
  }
  if (s.stack.length) out.push("\nSTACK (top first)", ...[...s.stack].reverse().map((i) => `[${i.id}] ${i.name} (${i.kind})${i.targets.length ? ` targeting ${i.targets.map((t) => nameOf(s, t)).join(", ")}` : ""}: ${oneLine(i.text)}`));
  if (s.pending) {
    const p = s.pending;
    const detail = "from" in p ? ` Choices: ${withIds(s, p.from)}. Pick ${p.min}-${p.max}.` : p.kind === "manual" ? ` Card text to apply by hand: ${oneLine(p.text)}` : "options" in p ? ` Options: ${p.options.map((o, i) => `${i}: ${oneLine(o)}`).join(" | ")}` : "specs" in p ? ` Needs: ${p.specs.map((x) => x.text).join(", ")}` : "cards" in p ? ` Cards: ${withIds(s, p.cards)}` : "";
    out.push(`\nWAITING FOR A CHOICE (${p.kind}): ${p.title}.${detail}`);
  }
  for (const p of s.players) {
    for (const z of ["graveyard", "exile"] as const) if (p.zones[z].length) out.push(`\n${z.toUpperCase()} of ${p.name} (${p.zones[z].length}): ${withIds(s, p.zones[z])}`);
  }
  const lib = me.zones.library;
  if (revealLibrary) out.push(`\nLIBRARY (${lib.length}), in order from the top: ${withIds(s, lib)}`);
  else out.push(`\nLIBRARY (${lib.length} cards). The order is hidden from you. It contains, alphabetically: ${names(s, lib)}`);
  out.push(`\nRECENT LOG\n${s.log.slice(-15).map((l) => `T${l.turn}: ${l.text}`).join("\n")}`);
  return out.join("\n");
}

export function describeDeck(d: Deck, infos: Map<string, CardInfo>, stats: DeckStats, issues: DeckIssue[], full: boolean): string {
  const out = [`Deck "${d.name}" (id ${d.id}, revision ${d.rev}), format ${d.format}.${d.notes ? ` Notes: ${d.notes}` : ""}`];
  out.push(`Cards ${stats.total}, average mana value ${stats.averageCmc}, about $${stats.usd}. Curve (0..7+): ${stats.curve.join(" ")}. Types: ${Object.entries(stats.types).map(([k, n]) => `${n} ${k}`).join(", ")}. Roles (approximate, from community tags): ${Object.entries(stats.roles).map(([k, n]) => `${k} ${n}`).join(", ")}. Colour symbols: ${JSON.stringify(stats.pips)}. Sources: ${JSON.stringify(stats.sources)}.`);
  out.push(issues.length ? `Checks: ${issues.map((i) => `${i.severity}: ${i.text}${i.cards ? ` (${i.cards.join(", ")})` : ""}`).join("; ")}` : "Checks: legal.");
  for (const board of ["commander", "main", "side", "maybe"] as const) {
    const list = d.cards.filter((c) => c.board === board);
    if (!list.length) continue;
    out.push(`\n${board.toUpperCase()} (${list.reduce((n, c) => n + c.qty, 0)})`);
    const rows = list.map((c) => ({ c, info: infos.get(c.id) })).filter((r): r is { c: typeof r.c; info: CardInfo } => !!r.info);
    rows.sort((a, b) => a.info.def.cmc - b.info.def.cmc || a.info.def.name.localeCompare(b.info.def.name));
    for (const { c, info } of rows) {
      const f = info.def.faces[0]!;
      out.push(full || board === "commander" ? `${c.qty} ${cardText(info)}` : `${c.qty} ${info.def.name} ${f.manaCost} | ${f.typeLine}${info.usd !== null ? ` | $${info.usd}` : ""}`);
    }
  }
  return out.join("\n");
}

