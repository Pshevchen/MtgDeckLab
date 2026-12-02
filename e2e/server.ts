// A copy of the app for browser tests: own port, own data folder, and your already downloaded card data.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..");
const real = join(root, "data", "mdl.sqlite");
const dir = join(root, "test-results", "data");
if (!existsSync(real)) throw new Error("Download the card data in the app once before running the browser tests.");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const src = new DatabaseSync(real);
src.exec("PRAGMA wal_checkpoint(TRUNCATE)");
src.close();
copyFileSync(real, join(dir, "mdl.sqlite"));
const copy = new DatabaseSync(join(dir, "mdl.sqlite"));
copy.exec("PRAGMA foreign_keys = ON; DELETE FROM games; DELETE FROM decks; DELETE FROM chats; DELETE FROM proposals; DELETE FROM card_scripts; DELETE FROM meta WHERE key LIKE 'claude%' OR key LIKE 'anthropic%';");
copy.close();
process.env["MDL_DATA_DIR"] = dir;
process.env["MDL_PORT"] = "8199";
await import("../apps/server/src/main.ts");
