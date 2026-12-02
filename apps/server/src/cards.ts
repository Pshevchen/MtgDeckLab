// Card data: importing Scryfall's bulk files, looking cards up, printings and pictures.

import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import type { CardDef, CardFace, Color } from "@mdl/engine";
import { DATA_DIR, now, transaction, UserError } from "./db.ts";
import type { Row } from "./db.ts";

const HEADERS = { "User-Agent": "MtgDeckLab/0.1", Accept: "application/json;q=0.9,*/*;q=0.8" };
const COLOR_BITS: Record<string, number> = { W: 1, U: 2, B: 4, R: 8, G: 16 };
export const RARITY = ["common", "uncommon", "rare", "special", "mythic", "bonus"];
export const colorMask = (colors: Iterable<string>) => [...colors].reduce((m, c) => m | (COLOR_BITS[c] ?? 0), 0);

export const normalizeName = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/æ/gi, "ae").replace(/[’`]/g, "'").toLowerCase().replace(/\s*\/\/?\s*/g, " // ").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- Scryfall JSON → CardDef

interface ScryfallFace {
  name: string;
  mana_cost?: string;
  type_line?: string;
  oracle_text?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  colors?: Color[];
  image_uris?: object;
}
export interface ScryfallCard extends ScryfallFace {
  id: string;
  oracle_id?: string;
  layout: string;
  cmc?: number;
  color_identity: Color[];
  keywords: string[];
  produced_mana?: string[];
  card_faces?: ScryfallFace[];
  rarity: string;
  set: string;
  set_name: string;
  collector_number: string;
  released_at: string;
  edhrec_rank?: number;
  game_changer?: boolean;
  legalities: Record<string, string>;
  prices: { usd: string | null; usd_foil: string | null };
}

const SKIP_LAYOUTS = new Set(["art_series", "front_card", "planar", "vanguard", "scheme", "reversible_card", "augment", "host"]);

export function toCardDef(c: ScryfallCard): CardDef {
  const face = (f: ScryfallFace): CardFace => ({
    name: f.name, manaCost: f.mana_cost ?? "", typeLine: f.type_line ?? c.type_line ?? "", oracleText: f.oracle_text ?? "", colors: f.colors ?? c.colors ?? [],
    ...(f.power !== undefined ? { power: f.power } : {}), ...(f.toughness !== undefined ? { toughness: f.toughness } : {}), ...(f.loyalty !== undefined ? { loyalty: f.loyalty } : {}),
  });
  const faces = c.card_faces?.length ? c.card_faces.map(face) : [face(c)];
  const token = isTokenLayout(c);
  return {
    id: c.oracle_id ?? c.id, name: c.name, layout: c.layout, faces, cmc: c.cmc ?? 0, colors: c.colors ?? faces[0]!.colors, colorIdentity: c.color_identity,
    keywords: c.keywords, producedMana: c.produced_mana ?? [], imageId: c.id, twoSided: !!c.card_faces?.[1]?.image_uris, ...(token ? { isToken: true } : {}),
  };
}

const isTokenLayout = (c: ScryfallCard) => c.layout === "token" || c.layout === "double_faced_token" || c.layout === "emblem";

/** Functional tags worth searching by. Scryfall's tags form a tree, so children are rolled up into their parents. */
const numeric = (v: string | undefined) => (v !== undefined && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null);

// ---------------------------------------------------------------- import

export interface ImportStatus {
  running: boolean;
  stage: string;
  error: string | null;
  cards: number;
  updated: string | null;
}

export class CardStore {
  readonly db: DatabaseSync;
  private status: Omit<ImportStatus, "cards" | "updated"> = { running: false, stage: "", error: null };
  private prints = new Map<string, unknown>();
  private nextRequest = 0;
  private imageFetches = new Map<string, Promise<void>>();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  getStatus(): ImportStatus {
    const cards = (this.db.prepare("SELECT count(*) n FROM cards WHERE kind = 'card'").get() as { n: number }).n;
    const meta = this.db.prepare("SELECT value FROM meta WHERE key = 'cards_updated'").get() as { value: string } | undefined;
    return { ...this.status, cards, updated: meta?.value ?? null };
  }

  /** Scryfall asks for at most a few API requests per second, so they are spaced out. */
  private async scryfall(path: string): Promise<Response> {
    const wait = Math.max(0, this.nextRequest - Date.now());
    this.nextRequest = Date.now() + wait + 120;
    if (wait) await new Promise((r) => setTimeout(r, wait));
    return fetch(`https://api.scryfall.com${path}`, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
  }

  startImport(): void {
    if (this.status.running) return;
    this.status = { running: true, stage: "Contacting Scryfall", error: null };
    this.runImport().then(
      () => (this.status = { running: false, stage: "Done", error: null }),
      (e: unknown) => {
        console.error("Card import failed", e);
        this.status = { running: false, stage: "", error: `Card download failed: ${e instanceof Error ? e.message : String(e)}` };
      },
    );
  }

  private async runImport() {
    const res = await this.scryfall("/bulk-data");
    if (!res.ok) throw new Error(`Scryfall answered ${res.status}`);
    const index = ((await res.json()) as { data: { type: string; jsonl_download_uri: string }[] }).data;
    const dir = join(DATA_DIR, "bulk");
    mkdirSync(dir, { recursive: true });
    const files: Record<string, string> = {};
    for (const type of ["oracle_cards", "oracle_tags", "rulings"]) {
      const uri = index.find((d) => d.type === type)?.jsonl_download_uri;
      if (!uri) throw new Error(`Scryfall no longer offers ${type}`);
      this.status.stage = `Downloading ${type.replace("_", " ")}`;
      const r = await fetch(uri, { headers: HEADERS });
      if (!r.ok || !r.body) throw new Error(`Download of ${type} failed (${r.status})`);
      const file = join(dir, `${type}.jsonl.gz`);
      await pipeline(Readable.fromWeb(r.body as ReadableStream), createWriteStream(file));
      files[type] = file;
    }
    await this.importFiles(files["oracle_cards"]!, files["oracle_tags"]!, files["rulings"]!);
    rmSync(dir, { recursive: true, force: true });
  }

  async importFiles(cardsFile: string, tagsFile: string | null, rulingsFile: string | null) {
    this.status.stage = "Reading cards";
    const cards: ScryfallCard[] = [];
    await readLines(cardsFile, (c: ScryfallCard) => {
      if (!SKIP_LAYOUTS.has(c.layout) && c.oracle_id) cards.push(c);
    });
    if (cards.length < 1) throw new Error("The card file was empty");
    const tags: { id: string; slug: string; child_ids: string[]; taggings: { oracle_id: string }[] }[] = [];
    if (tagsFile) await readLines(tagsFile, (t: (typeof tags)[number]) => void tags.push(t));
    const rulings: { oracle_id: string; published_at: string; comment: string }[] = [];
    if (rulingsFile) await readLines(rulingsFile, (r: (typeof rulings)[number]) => void rulings.push(r));

    this.status.stage = "Saving cards";
    transaction(this.db, () => {
      this.db.exec("DELETE FROM cards; DELETE FROM face_names; DELETE FROM card_tags; DELETE FROM rulings;");
      this.insertCards(cards);
      const byId = new Map(tags.map((t) => [t.id, t]));
      const insTag = this.db.prepare("INSERT OR IGNORE INTO card_tags VALUES (?, ?)");
      for (const t of tags) {
        // Very broad parents (and card cycles) are useless for deck building and would bloat the table.
        if (t.slug.startsWith("cycle-")) continue;
        const seen = new Set<string>();
        const stack = [t.id];
        while (stack.length) {
          const cur = byId.get(stack.pop()!);
          if (!cur || seen.has(cur.id)) continue;
          seen.add(cur.id);
          for (const x of cur.taggings) insTag.run(t.slug, x.oracle_id);
          stack.push(...cur.child_ids);
        }
      }
      const insRuling = this.db.prepare("INSERT INTO rulings VALUES (?, ?, ?)");
      for (const r of rulings) insRuling.run(r.oracle_id, r.published_at, r.comment);
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES ('cards_updated', ?)").run(now());
    });
  }

  insertCards(cards: ScryfallCard[]) {
    const ins = this.db.prepare(`INSERT OR REPLACE INTO cards VALUES (${Array(23).fill("?").join(",")})`);
    const insFace = this.db.prepare("INSERT INTO face_names VALUES (?, ?)");
    for (const c of cards) {
      const def = toCardDef(c);
      const f = def.faces[0]!;
      const text = def.faces.map((x) => x.oracleText).join("\n//\n");
      const type = def.faces.length > 1 ? (c.type_line ?? def.faces.map((x) => x.typeLine).join(" // ")) : f.typeLine;
      ins.run(
        def.id, def.name, normalizeName(def.name), def.isToken ? "token" : "card", def.layout, type, text, def.cmc, colorMask(def.colors), colorMask(def.colorIdentity),
        numeric(f.power), numeric(f.toughness), numeric(f.loyalty), Math.max(0, RARITY.indexOf(c.rarity)), c.set, c.prices.usd ? Number(c.prices.usd) : c.prices.usd_foil ? Number(c.prices.usd_foil) : null,
        c.edhrec_rank ?? null, c.game_changer ? 1 : 0, def.keywords.join("|").toLowerCase(), def.producedMana.join(""), JSON.stringify(c.legalities), c.released_at, JSON.stringify(def),
      );
      if (def.faces.length > 1) for (const x of def.faces) insFace.run(normalizeName(x.name), def.id);
    }
  }

  // -------------------------------------------------------------- lookup

  get(oracleId: string): CardInfo | null {
    const r = this.db.prepare("SELECT * FROM cards WHERE oracle_id = ?").get(oracleId) as Row | undefined;
    return r ? rowToInfo(r) : null;
  }

  getMany(ids: string[]): Map<string, CardInfo> {
    const out = new Map<string, CardInfo>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 400) {
      const part = unique.slice(i, i + 400);
      for (const r of this.db.prepare(`SELECT * FROM cards WHERE oracle_id IN (${part.map(() => "?").join(",")})`).all(...part) as Row[]) out.set(r["oracle_id"] as string, rowToInfo(r));
    }
    return out;
  }

  /** Exact name, or the name of one face. Playable cards win over tokens with the same name. */
  byName(name: string): CardInfo | null {
    const n = normalizeName(name);
    const r = (this.db.prepare("SELECT * FROM cards WHERE norm = ? ORDER BY kind = 'token', edhrec IS NULL, edhrec LIMIT 1").get(n) ??
      this.db.prepare("SELECT c.* FROM face_names f JOIN cards c USING (oracle_id) WHERE f.norm = ? ORDER BY c.kind = 'token', c.edhrec IS NULL, c.edhrec LIMIT 1").get(n)) as Row | undefined;
    return r ? rowToInfo(r) : null;
  }

  /** Closest names for a misspelt entry. */
  suggest(name: string, limit = 5): string[] {
    const n = normalizeName(name);
    const grams = (s: string) => new Set(Array.from({ length: Math.max(1, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
    const want = grams(n);
    const scored: { name: string; score: number }[] = [];
    for (const r of this.db.prepare("SELECT name, norm FROM cards WHERE kind = 'card'").iterate() as IterableIterator<{ name: string; norm: string }>) {
      if (Math.abs(r.norm.length - n.length) > 8 && !r.norm.startsWith(n)) continue;
      const g = grams(r.norm);
      let hit = 0;
      for (const x of want) if (g.has(x)) hit++;
      const score = (2 * hit) / (want.size + g.size);
      if (score > 0.45) scored.push({ name: r.name, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.name);
  }

  /** Best match first: same stats and colours, then same stats, then just the name. */
  tokenImage(name: string, power: string, toughness: string, colors: string): string | null {
    const r = this.db.prepare(`SELECT def FROM cards WHERE kind = 'token' AND norm = ?
      ORDER BY (coalesce(power, '') = ? AND coalesce(toughness, '') = ?) DESC, colors = ? DESC, released DESC LIMIT 1`)
      .get(normalizeName(name), power === "" ? "" : Number(power), toughness === "" ? "" : Number(toughness), colorMask(colors)) as Row | undefined;
    return r ? (JSON.parse(r["def"] as string) as CardDef).imageId : null;
  }

  rulings(oracleId: string): { published: string; comment: string }[] {
    return this.db.prepare("SELECT published, comment FROM rulings WHERE oracle_id = ? ORDER BY published").all(oracleId) as { published: string; comment: string }[];
  }

  tags(oracleId: string): string[] {
    return (this.db.prepare("SELECT tag FROM card_tags WHERE oracle_id = ?").all(oracleId) as { tag: string }[]).map((r) => r.tag);
  }

  /** All printings of a card, live from Scryfall. */
  async printings(oracleId: string): Promise<{ id: string; set: string; setName: string; number: string; released: string; usd: string | null }[]> {
    if (!/^[0-9a-f-]{36}$/.test(oracleId)) return [];
    const hit = this.prints.get(oracleId);
    if (hit) return hit as never;
    const res = await this.scryfall(`/cards/search?order=released&unique=prints&q=${encodeURIComponent(`oracleid:${oracleId}`)}`);
    if (!res.ok) throw new UserError("Scryfall didn't return printings. Try again later.", 502);
    const out = ((await res.json()) as { data: ScryfallCard[] }).data.map((c) => ({
      id: c.id, set: c.set, setName: c.set_name, number: c.collector_number, released: c.released_at, usd: c.prices.usd ?? c.prices.usd_foil,
    }));
    this.prints.set(oracleId, out);
    return out;
  }

  /** Returns the path of a cached picture, downloading it the first time. */
  async image(id: string, size: string, side: string): Promise<string> {
    if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id) || !["small", "normal", "large", "art_crop"].includes(size) || !["front", "back"].includes(side)) throw new UserError("Bad picture address", 404);
    const dir = join(DATA_DIR, "images", size, id.slice(0, 2));
    const file = join(dir, `${id}-${side}.jpg`);
    if (existsSync(file)) return file;
    let job = this.imageFetches.get(file);
    if (!job) {
      job = (async () => {
        const r = await fetch(`https://cards.scryfall.io/${size}/${side}/${id[0]}/${id[1]}/${id}.jpg`, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new UserError("No picture for that card", 404);
        mkdirSync(dir, { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
        renameSync(tmp, file);
      })().finally(() => this.imageFetches.delete(file));
      this.imageFetches.set(file, job);
    }
    await job;
    return file;
  }
}

export const readImage = (file: string) => readFile(file);

async function readLines<T>(file: string, each: (row: T) => void) {
  const raw = createReadStream(file);
  const input = file.endsWith(".gz") ? raw.pipe(createGunzip()) : raw;
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const t = line.trim().replace(/,$/, "");
    if (t.startsWith("{")) each(JSON.parse(t) as T);
  }
}

/** A card as the rest of the app sees it: the playable definition plus deck-building facts. */
export interface CardInfo {
  def: CardDef;
  typeLine: string;
  usd: number | null;
  edhrec: number | null;
  rarity: string;
  set: string;
  gameChanger: boolean;
  legalities: Record<string, string>;
}

export function rowToInfo(r: Row): CardInfo {
  return {
    def: JSON.parse(r["def"] as string) as CardDef, typeLine: r["type_line"] as string, usd: r["usd"] as number | null, edhrec: r["edhrec"] as number | null,
    rarity: RARITY[r["rarity"] as number]!, set: r["set_code"] as string, gameChanger: !!r["game_changer"], legalities: JSON.parse(r["legalities"] as string) as Record<string, string>,
  };
}
