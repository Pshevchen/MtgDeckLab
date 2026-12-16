import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { MEREN, ORACLE } from "./lists.ts";

const SHOTS = "test-results/shots";
const problems: string[] = [];

test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(m.text());
  });
});
test.afterEach(() => expect(problems).toEqual([]));

async function importDeck(page: Page, list: string, name: string) {
  await page.goto("/#/decks");
  await page.getByRole("button", { name: "Import a list" }).click();
  await page.getByRole("textbox", { name: "Deck list" }).fill(list);
  await page.getByRole("button", { name: "Read list" }).click();
  await page.getByRole("textbox", { name: "Deck name" }).fill(name);
  if (name.startsWith("Oracle")) await page.getByRole("dialog").getByLabel("Format").selectOption("casual");
  await page.getByRole("button", { name: "Import deck" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

const card = (page: Page, zone: string, name: string) => page.getByLabel(zone).locator(`[data-name="${name}"]`);
const closeClaude = async (page: Page) => {
  const b = page.getByRole("button", { name: "Claude", exact: true });
  if ((await b.getAttribute("aria-pressed")) === "true") await b.click();
};

async function start(page: Page, mode: "Rules" | "Tabletop", o: { seed?: string; opening?: string; opponents?: string } = {}) {
  await page.getByRole("button", { name: "Play", exact: true }).first().click();
  const d = page.getByRole("dialog");
  await d.getByRole("radio", { name: mode }).click();
  if (o.opponents) await d.getByRole("radio", { name: o.opponents, exact: true }).click();
  if (o.opening) await d.getByLabel("Opening").selectOption({ label: o.opening });
  if (o.seed) await d.getByLabel(/Shuffle number/).fill(o.seed);
  await d.getByRole("button", { name: "Start game" }).click();
}

test("import, variant, swap two cards, compare", async ({ page }) => {
  await importDeck(page, MEREN, "Meren reanimator");
  await expect(page.getByRole("button", { name: "Legal" })).toBeVisible();
  await expect(page.getByText("100 cards", { exact: true })).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/editor.png` });
  await closeClaude(page);
  await page.getByRole("radio", { name: "Pictures" }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${SHOTS}/editor-pictures.png` });
  await page.getByRole("radio", { name: "List" }).click();

  await page.getByRole("button", { name: "More deck actions" }).click();
  await page.getByRole("menuitem", { name: "Duplicate as variant" }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Meren budget");
  await page.getByRole("button", { name: "Create variant" }).click();
  await expect(page.getByRole("heading", { name: "Meren budget", level: 1 })).toBeVisible();

  for (const [out, into] of [["Vampiric Tutor", "Diabolic Tutor"], ["Damnation", "Crux of Fate"]] as const) {
    await page.getByRole("button", { name: out, exact: true }).hover();
    await page.getByRole("button", { name: `Remove one ${out}` }).click();
    await expect(page.getByRole("button", { name: out, exact: true })).toBeHidden();
    await page.getByLabel("Search cards").fill(into);
    await page.getByRole("button", { name: `Add ${into}`, exact: true }).click();
    await expect(page.getByRole("button", { name: `Add ${into} (1 in deck)` })).toBeVisible();
  }
  await page.getByRole("button", { name: "Compare variants" }).click();
  await expect(page.getByRole("heading", { name: "Compare decks" })).toBeVisible();
  const right = page.locator("section", { hasText: "Only in Meren reanimator" });
  await expect(right.getByRole("button", { name: "Vampiric Tutor" })).toBeVisible();
  await expect(page.locator("section", { hasText: "Only in Meren budget" }).getByRole("button", { name: "Diabolic Tutor" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/compare.png` });

  await page.goto("/#/decks");
  const group = page.getByRole("region", { name: "Meren of Clan Nel Toth" });
  await expect(group.getByRole("listitem")).toHaveCount(2);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/library.png` });
});

test("three Tabletop turns, undo, close and resume", async ({ page }) => {
  await importDeck(page, MEREN, "Meren table");
  await closeClaude(page);
  await start(page, "Tabletop", { seed: "11" });
  await expect(page.getByRole("heading", { name: "Your opening hand" })).toBeVisible();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/opening-hand.png` });
  await page.getByRole("button", { name: "Keep hand" }).click();
  const hand = page.getByLabel(/^Your hand/);
  await expect(hand.locator("[data-card]")).toHaveCount(8);

  for (let turn = 1; turn <= 3; turn++) {
    const land = hand.locator('[data-name="Swamp"], [data-name="Forest"], [data-name="Command Tower"], [data-name="Evolving Wilds"], [data-name="Llanowar Wastes"], [data-name="Overgrown Tomb"], [data-name="Woodland Cemetery"], [data-name="Bojuka Bog"], [data-name="Verdant Catacombs"]').first();
    const target = (await land.count()) ? land : hand.locator("[data-card]").first();
    await target.dragTo(page.getByLabel("Your battlefield"));
    await expect(page.getByLabel("Your battlefield").locator("[data-card]")).toHaveCount(turn);
    if (turn < 3) await page.getByRole("button", { name: "Next turn" }).click();
  }
  await expect(page.getByText("Turn 3", { exact: true }).first()).toBeVisible();
  const first = page.getByLabel("Your battlefield").locator("[data-card]").first();
  await first.click();
  await expect(first).toHaveClass(/is-tapped/);
  await page.keyboard.press("Control+z");
  await expect(first).not.toHaveClass(/is-tapped/);

  await page.waitForTimeout(1200);
  await page.goto("/#/games");
  await page.reload();
  await page.getByRole("link", { name: /Meren table/ }).click();
  await expect(page.getByLabel("Your battlefield").locator("[data-card]")).toHaveCount(3);
  await page.keyboard.press("Control+z");
  await expect(page.getByLabel("Your battlefield").locator("[data-card]")).toHaveCount(2);
});

test("stage a combo and win with it in Rules mode", async ({ page }) => {
  await importDeck(page, ORACLE, "Oracle combo");
  await page.getByRole("tab", { name: "Scenarios and combos" }).click();
  await page.getByRole("button", { name: "New scenario" }).click();
  const d = page.getByRole("dialog");
  await d.getByRole("textbox", { name: "Name", exact: true }).fill("Combo on turn 3");
  for (const c of ["Thassa's Oracle", "Demonic Consultation"]) {
    await d.getByRole("combobox", { name: "Add to opening hand" }).fill(c);
    await d.getByRole("option", { name: c }).getByRole("button").click();
  }
  for (const c of ["Island", "Island", "Swamp"]) {
    await d.getByRole("combobox", { name: "Add to battlefield" }).fill(c);
    await d.getByRole("option", { name: c }).getByRole("button").first().click();
  }
  await d.getByLabel(/Start on turn/).fill("3");
  await page.screenshot({ path: `${SHOTS}/scenario.png` });
  await d.getByRole("button", { name: "Save scenario" }).click();
  await expect(page.getByRole("heading", { name: "Combo on turn 3" })).toBeVisible();

  await closeClaude(page);
  await page.getByRole("listitem").filter({ hasText: "Combo on turn 3" }).getByRole("button", { name: "Play" }).click();
  await page.getByRole("dialog").getByRole("radio", { name: "Rules" }).click();
  await page.getByRole("button", { name: "Start game" }).click();

  // To respond to the Oracle's own trigger, it has to wait on the stack.
  const auto = page.getByRole("checkbox", { name: "Resolve triggers automatically" });
  await auto.click();
  await expect(auto).not.toBeChecked();
  await card(page, "Your hand", "Thassa's Oracle").first().click();
  await page.getByRole("button", { name: "Resolve Thassa's Oracle" }).click();
  // The Oracle's trigger is on the stack: respond with Consultation.
  await card(page, "Your hand", "Demonic Consultation").first().click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/stack.png` });
  await page.getByRole("button", { name: "Resolve Demonic Consultation" }).click();
  await page.getByRole("combobox", { name: "Card to name" }).fill("Black Lotus");
  await page.getByRole("option", { name: "Black Lotus" }).first().getByRole("button").click();
  await page.getByRole("button", { name: "Name Black Lotus" }).click();
  await expect(page.getByRole("button", { name: "Library, 0 cards" })).toBeVisible();
  await page.getByRole("button", { name: "Resolve Thassa's Oracle" }).click();
  await expect(page.getByText("You win the game!").first()).toBeVisible();
});

test("swap a card mid-game, for the game or for the deck too", async ({ page }) => {
  await importDeck(page, MEREN, "Meren swaps");
  await page.getByRole("tab", { name: "Scenarios and combos" }).click();
  await page.getByRole("button", { name: "New scenario" }).click();
  const d = page.getByRole("dialog");
  await d.getByRole("textbox", { name: "Name", exact: true }).fill("Ring");
  await d.getByRole("combobox", { name: "Add to opening hand" }).fill("Sol Ring");
  await d.getByRole("option", { name: "Sol Ring" }).getByRole("button").click();
  await d.getByRole("button", { name: "Save scenario" }).click();
  await closeClaude(page);
  await start(page, "Tabletop", { opening: "Ring" });
  await page.getByRole("button", { name: "Keep hand" }).click();

  const swap = async (from: string, to: string, save: boolean) => {
    await card(page, "Your hand", from).click({ button: "right" });
    await page.getByRole("menuitem", { name: /Swap for another card/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Card to swap in" }).fill(to);
    await dialog.getByRole("option", { name: to }).first().getByRole("button").click();
    if (save) await dialog.getByRole("radio", { name: /Also save to/ }).click();
    await dialog.getByRole("button", { name: "Swap card" }).click();
    await expect(card(page, "Your hand", to)).toBeVisible();
  };
  const deckHas = async (name: string) => {
    const decks = (await (await page.request.get("/api/decks")).json()) as { id: string; name: string }[];
    const deck = await (await page.request.get(`/api/decks/${decks.find((x) => x.name === "Meren swaps")!.id}`)).json();
    return Object.values(deck.info as Record<string, { def: { name: string } }>).some((x) => x.def.name === name);
  };
  await swap("Sol Ring", "Mana Vault", false);
  expect([await deckHas("Sol Ring"), await deckHas("Mana Vault")]).toEqual([true, false]);
  await page.keyboard.press("Control+z");
  await expect(card(page, "Your hand", "Sol Ring")).toBeVisible();
  await swap("Sol Ring", "Mana Vault", true);
  expect([await deckHas("Sol Ring"), await deckHas("Mana Vault")]).toEqual([false, true]);
});

test("a fuller Rules game: creatures, combat, targets, blockers, card view", async ({ page }) => {
  await importDeck(page, MEREN, "Meren rules");
  const decks = (await (await page.request.get("/api/decks")).json()) as { id: string; name: string }[];
  const deckId = decks.find((x) => x.name === "Meren rules")!.id;
  const info = (await (await page.request.get(`/api/decks/${deckId}`)).json()).info as Record<string, { def: { name: string; id: string } }>;
  const id = (n: string) => Object.values(info).find((x) => x.def.name === n)!.def.id;
  const r = await page.request.post("/api/games", {
    data: {
      deckId, mode: "rules", opponents: 3, seed: 5, scenario: {
        hand: ["Infernal Grasp", "Skullclamp", "Cultivate", "Blood Artist"].map(id), battlefield: [...Array(5).fill(id("Swamp")), ...Array(5).fill(id("Forest")), id("Grave Titan"), id("Viscera Seer"), id("Sol Ring"), id("Phyrexian Arena")], startTurn: 6,
      },
    },
  });
  const g = await r.json();
  await closeClaude(page);
  await page.goto(`/#/play/${g.id}`);
  await expect(card(page, "Your battlefield", "Grave Titan")).toBeVisible();

  // Give an opponent a blocker.
  await page.getByRole("button", { name: "Opponent 1: options" }).click();
  await page.getByRole("menuitem", { name: /Add a card from outside/ }).click();
  for (const [i, n] of ["Serra Angel", "Grizzly Bears"].entries()) {
    if (i) {
      await page.getByRole("button", { name: "Opponent 1: options" }).click();
      await page.getByRole("menuitem", { name: /Add a card from outside/ }).click();
    }
    await page.getByRole("combobox", { name: "Card to add" }).fill(n);
    await page.getByRole("option", { name: n }).first().getByRole("button").click();
    await page.getByRole("button", { name: `Add ${n}` }).click();
  }
  await expect(card(page, "Opponent 1", "Serra Angel").first()).toBeVisible();

  // Removal with a target chosen on the table.
  await card(page, "Your hand", "Infernal Grasp").click();
  await expect(page.getByText(/choose target creature/)).toBeVisible();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/targeting.png` });
  await card(page, "Opponent 1", "Serra Angel").first().click();
  await page.getByRole("button", { name: "Resolve Infernal Grasp" }).click();
  await expect(card(page, "Opponent 1", "Serra Angel")).toHaveCount(0);

  // A search with a choice.
  await card(page, "Your hand", "Cultivate").click();
  await page.getByRole("button", { name: "Resolve Cultivate" }).click();
  const search = page.getByRole("region", { name: /Search your library/ });
  await search.getByRole("button", { name: "Swamp", exact: true }).click();
  await page.screenshot({ path: `${SHOTS}/search.png` });
  await page.getByRole("button", { name: "Confirm" }).click();
  await search.getByRole("button", { name: "Forest", exact: true }).click();
  await page.getByRole("button", { name: "Confirm" }).click();

  // Combat: attack, block, damage.
  await page.getByRole("button", { name: "Go to combat" }).click();
  await card(page, "Your battlefield", "Grave Titan").click();
  await page.getByRole("button", { name: "Attack with 1" }).click();
  await page.waitForTimeout(400);
  while (await page.getByRole("button", { name: "Resolve Grave Titan" }).isVisible()) {
    await page.getByRole("button", { name: "Resolve Grave Titan" }).click();
    await page.waitForTimeout(250);
  }
  await page.getByRole("button", { name: /Go to blocks|No blocks/ }).first().waitFor();
  if (await page.getByRole("button", { name: "Go to blocks" }).isVisible()) await page.getByRole("button", { name: "Go to blocks" }).click();
  await card(page, "Opponent 1", "Grizzly Bears").first().click();
  await card(page, "Your battlefield", "Grave Titan").click();
  await page.screenshot({ path: `${SHOTS}/combat.png` });
  await page.getByRole("button", { name: "Block and deal damage" }).click();
  await expect(card(page, "Opponent 1", "Grizzly Bears")).toHaveCount(0);
  await expect(card(page, "Your battlefield", "Zombie").first()).toBeVisible();

  // Rules refusal with an override.
  await page.keyboard.press("d");
  await expect(page.getByText(/In Rules mode the game does this for you/)).toBeVisible();
  const before = await page.getByLabel(/^Your hand/).locator("[data-card]").count();
  await page.getByRole("button", { name: "Do it anyway" }).click();
  await expect(page.getByLabel(/^Your hand/).locator("[data-card]")).toHaveCount(before + 1);

  // Reading a card.
  await card(page, "Your battlefield", "Phyrexian Arena").click({ button: "right" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/menu.png` });
  await page.getByRole("menuitem", { name: /Read card/ }).click();
  await expect(page.getByRole("dialog", { name: "Phyrexian Arena" })).toBeVisible();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/card.png` });
});

test("tokens and counters: automatic for Ovika, by hand when a card asks", async ({ page }) => {
  const text = "Commander\n1 Ovika, Enigma Goliath\n\nDeck\n1 Manaform Hellkite\n2 Divination\n1 Sol Ring\n40 Island\n40 Mountain";
  const parsed = await (await page.request.post("/api/decks/parse", { data: { text } })).json();
  const deck = await (await page.request.post("/api/decks", { data: { name: "Ovika tokens", format: "casual", cards: parsed.cards } })).json();
  const id = (n: string) => Object.values(deck.info as Record<string, { def: { name: string; id: string } }>).find((x) => x.def.name === n)!.def.id;
  const g = await (await page.request.post("/api/games", {
    data: { deckId: deck.id, mode: "rules", opponents: 1, seed: 3, scenario: { hand: [id("Divination"), id("Divination")], battlefield: [id("Ovika, Enigma Goliath"), ...Array(8).fill(id("Island"))], startTurn: 6 } },
  })).json();
  await page.goto(`/#/play/${g.id}`);
  const field = "Your battlefield";
  await expect(card(page, field, "Ovika, Enigma Goliath")).toBeVisible();

  // Ovika's trigger needs no help, not even a click.
  await card(page, "Your hand", "Divination").first().click();
  await expect(card(page, field, "Phyrexian Goblin")).toHaveCount(3);
  await page.getByRole("button", { name: "Resolve Divination" }).click();

  // Counters on all of them at once, from the button on the table.
  await page.getByRole("button", { name: "Counters", exact: true }).click();
  await card(page, field, "Phyrexian Goblin").last().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "All 3 Phyrexian Goblin" }).click();
  await dialog.getByRole("button", { name: "How many: one more" }).click();
  await page.screenshot({ path: `${SHOTS}/counters.png` });
  await dialog.getByRole("button", { name: "Add 2" }).click();
  await expect(page.getByLabel(field).getByTitle("2 +1/+1")).toHaveCount(3);

  // Counters on yourself, such as experience, use the same button.
  await page.getByRole("button", { name: "Counters", exact: true }).click();
  await page.getByRole("button", { name: "You: options" }).click();
  await dialog.getByRole("button", { name: "Add 1" }).click();
  await expect(page.getByText("1 experience", { exact: true })).toBeVisible();

  // An Aura that wasn't cast asks what it enchants. A Curse goes on a player, and says whose.
  await page.getByRole("button", { name: "You: options" }).click();
  await page.getByRole("menuitem", { name: /Add a card from outside/ }).click();
  await page.getByRole("combobox", { name: "Card to add" }).fill("Curse of Verbosity");
  await page.getByRole("option", { name: "Curse of Verbosity" }).first().getByRole("button").click();
  await page.getByRole("button", { name: "Add Curse of Verbosity" }).click();
  const host = page.getByRole("region", { name: /choose what it enchants/ });
  await host.getByRole("button", { name: "Opponent 1" }).click();
  await host.getByRole("button", { name: "Confirm" }).click();
  await expect(card(page, field, "Curse of Verbosity").getByTitle("Attached to Opponent 1")).toBeVisible();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/curse.png` });

  // Manaform Hellkite is done by hand, and its prompt offers the token.
  await page.getByRole("button", { name: "You: options" }).click();
  await page.getByRole("menuitem", { name: /Add a card from outside/ }).click();
  await page.getByRole("combobox", { name: "Card to add" }).fill("Manaform Hellkite");
  await page.getByRole("option", { name: "Manaform Hellkite" }).first().getByRole("button").click();
  await page.getByRole("button", { name: "Add Manaform Hellkite" }).click();
  await card(page, "Your hand", "Divination").first().click();
  const prompt = page.getByRole("region", { name: "Manaform Hellkite: do this by hand" });
  await expect(prompt).toBeVisible();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/by-hand.png` });
  await prompt.getByRole("button", { name: "Create Dragon Illusion X/X" }).click();
  await dialog.getByLabel("Power", { exact: true }).fill("3");
  await dialog.getByLabel("Toughness", { exact: true }).fill("3");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/token.png` });
  await dialog.getByRole("button", { name: "Create Dragon Illusion" }).click();
  await expect(card(page, field, "Dragon Illusion")).toHaveCount(1);
  await prompt.getByRole("button", { name: "Counters…" }).click();
  await card(page, field, "Dragon Illusion").click();
  await dialog.getByRole("button", { name: "Add 1" }).click();
  await expect(card(page, field, "Dragon Illusion").getByTitle("1 +1/+1")).toBeVisible();
  await prompt.getByRole("button", { name: "Search library" }).click();
  await page.getByRole("region", { name: /Your library/ }).getByRole("button", { name: "Close", exact: true }).click();
  await prompt.getByRole("button", { name: "Done" }).click();
  await expect(prompt).toBeHidden();

  // And the button works in Tabletop mode.
  await page.getByRole("radio", { name: "Tabletop" }).click();
  await page.getByRole("button", { name: "Create token", exact: true }).click();
  await dialog.getByRole("button", { name: "Treasure", exact: true }).click();
  await dialog.getByRole("button", { name: "Create Treasure" }).click();
  await expect(card(page, field, "Treasure")).toHaveCount(1);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/tokens-table.png` });
});
