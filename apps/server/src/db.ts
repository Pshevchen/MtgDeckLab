import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const DATA_DIR = process.env["MDL_DATA_DIR"] ?? join(ROOT, "data");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  oracle_id TEXT PRIMARY KEY, name TEXT NOT NULL, norm TEXT NOT NULL, kind TEXT NOT NULL, layout TEXT NOT NULL,
  type_line TEXT NOT NULL, oracle_text TEXT NOT NULL, cmc REAL NOT NULL, colors INTEGER NOT NULL, identity INTEGER NOT NULL,
  power REAL, toughness REAL, loyalty REAL, rarity INTEGER NOT NULL, set_code TEXT NOT NULL, usd REAL, edhrec INTEGER,
  game_changer INTEGER NOT NULL, keywords TEXT NOT NULL, produces TEXT NOT NULL, legalities TEXT NOT NULL, released TEXT NOT NULL, def TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_norm ON cards(norm);
CREATE TABLE IF NOT EXISTS face_names (norm TEXT NOT NULL, oracle_id TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS face_names_norm ON face_names(norm);
CREATE TABLE IF NOT EXISTS card_tags (tag TEXT NOT NULL, oracle_id TEXT NOT NULL, PRIMARY KEY (tag, oracle_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS card_tags_card ON card_tags(oracle_id);
CREATE TABLE IF NOT EXISTS rulings (oracle_id TEXT NOT NULL, published TEXT NOT NULL, comment TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS rulings_card ON rulings(oracle_id);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS decks (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, format TEXT NOT NULL, commander_key TEXT NOT NULL, cards TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deck_revisions (
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE, rev INTEGER NOT NULL, cards TEXT NOT NULL, summary TEXT NOT NULL, created TEXT NOT NULL,
  PRIMARY KEY (deck_id, rev)
);
CREATE TABLE IF NOT EXISTS scenarios (
  id TEXT PRIMARY KEY, deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE, name TEXT NOT NULL, notes TEXT NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY, deck_id TEXT REFERENCES decks(id) ON DELETE SET NULL, name TEXT NOT NULL, rev INTEGER NOT NULL, state TEXT NOT NULL, undo TEXT NOT NULL,
  setup TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS card_scripts (key TEXT PRIMARY KEY, name TEXT NOT NULL, script TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, session TEXT, messages TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, reason TEXT NOT NULL, payload TEXT NOT NULL,
  status TEXT NOT NULL, result TEXT NOT NULL DEFAULT '', created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS combo_cache (key TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL);
`;

export type Row = Record<string, string | number | null>;

export function openDb(file = join(DATA_DIR, "mdl.sqlite")): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 4000;");
  db.exec(SCHEMA);
  return db;
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export const now = () => new Date().toISOString();

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
