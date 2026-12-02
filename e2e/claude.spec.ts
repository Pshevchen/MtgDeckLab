import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { MEREN } from "./lists.ts";

// Talks to the real Claude and uses your plan's allowance, so it only runs with MDL_LIVE=1.
test.skip(!process.env["MDL_LIVE"], "set MDL_LIVE=1 to run");
test.setTimeout(900_000);

const panel = (page: Page) => page.getByRole("complementary", { name: "Claude" });

async function ask(page: Page, text: string) {
  await panel(page).getByLabel("Message to Claude").fill(text);
  await panel(page).getByRole("button", { name: "Send" }).click();
  await expect(panel(page).getByRole("button", { name: "Stop Claude" })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Stop Claude" })).toBeHidden({ timeout: 600_000 });
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  const all = await panel(page).locator(".md").allInnerTexts();
  console.log(`\n>>> ${text}\n${all.at(-1)}`);
  return all.at(-1) ?? "";
}

async function seed(page: Page) {
  const parsed = await (await page.request.post("/api/decks/parse", { data: { text: MEREN } })).json();
  return (await (await page.request.post("/api/decks", { data: { name: "Meren live", format: "commander", cards: parsed.cards } })).json()) as { id: string };
}
const deckRev = async (page: Page, id: string) => (await (await page.request.get(`/api/decks/${id}`)).json()).rev as number;

test("sees the real hand and plans moves that only happen when applied", async ({ page }) => {
  const deck = await seed(page);
  const g = await (await page.request.post("/api/games", { data: { deckId: deck.id, mode: "rules", opponents: 3, seed: 21 } })).json();
  const kept = await (await page.request.post(`/api/games/${g.id}/act`, { data: { rev: g.rev, actions: [{ type: "keep" }] } })).json();
  const hand = (kept.state.players[0].zones.hand as string[]).map((id) => kept.state.defs[kept.state.cards[id].def].faces[0].name as string);
  await page.goto(`/#/play/${g.id}`);

  const answer = await ask(page, "List the cards in my hand, then tell me in two sentences what you'd do this turn.");
  for (const name of new Set(hand)) expect(answer).toContain(name);

  await ask(page, "Set that turn up for me as moves I can apply.");
  const s = panel(page).getByRole("region", { name: /^Suggestion/ }).last();
  await expect(s).toBeVisible();
  const rev = async () => (await (await page.request.get(`/api/games/${g.id}`)).json()).rev as number;
  expect(await rev()).toBe(kept.rev);
  await page.waitForTimeout(800);
  await page.screenshot({ path: "test-results/shots/claude-table.png" });
  await s.getByRole("button", { name: "Apply" }).click();
  await expect(s.getByText(/^Applied/)).toBeVisible();
  expect(await rev()).toBeGreaterThan(kept.rev);
});

test("suggests swaps: one applied, one rejected", async ({ page }) => {
  const deck = await seed(page);
  await page.goto(`/#/deck/${deck.id}`);
  await ask(page, "Suggest exactly one swap that improves my early ramp, under $5.");
  const first = panel(page).getByRole("region", { name: /^Suggestion/ }).last();
  expect(await deckRev(page, deck.id)).toBe(1);
  await first.getByRole("button", { name: "Apply" }).click();
  await expect(first.getByText(/^Applied/)).toBeVisible();
  expect(await deckRev(page, deck.id)).toBe(2);
  await ask(page, "Now suggest one swap for a better board wipe.");
  const second = panel(page).getByRole("region", { name: /^Suggestion/ }).last();
  await second.getByRole("button", { name: "Reject" }).click();
  await expect(second.getByText("Rejected")).toBeVisible();
  expect(await deckRev(page, deck.id)).toBe(2);
  await page.screenshot({ path: "test-results/shots/claude-deck.png" });
});

test("builds a legal deck from a sentence", async ({ page }) => {
  await page.goto("/#/decks");
  await ask(page, "Build me a Krenko, Mob Boss goblin deck for under $100.");
  const s = panel(page).getByRole("region", { name: /^Suggestion/ }).last();
  await page.screenshot({ path: "test-results/shots/claude-build.png" });
  await s.getByRole("button", { name: "Create deck" }).click();
  await page.getByRole("button", { name: "Open it" }).click();
  await expect(page.getByRole("button", { name: "Legal" })).toBeVisible();
  const id = page.url().split("/deck/")[1]!.split("/")[0]!;
  const d = await (await page.request.get(`/api/decks/${id}`)).json();
  console.log("price", d.stats.usd, "lands", d.stats.types.land, JSON.stringify(d.stats.roles));
  expect(d.stats.total).toBe(100);
  expect(d.stats.usd).toBeLessThanOrEqual(100);
});
