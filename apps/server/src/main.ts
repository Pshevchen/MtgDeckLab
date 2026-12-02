import { buildApp } from "./app.ts";
import { openDb } from "./db.ts";

const port = Number(process.env["MDL_PORT"] ?? 8100);
const db = openDb();
const app = await buildApp(db);

const shutdown = async () => {
  app.games.flush();
  await app.server.close();
  db.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

await app.server.listen({ host: "127.0.0.1", port });
console.log(`MtgDeckLab server on http://127.0.0.1:${port}`);
if (!app.cards.getStatus().cards) console.log("No card data yet. The app will offer to download it.");
