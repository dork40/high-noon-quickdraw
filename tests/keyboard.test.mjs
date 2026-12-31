// The countdown games redraw themselves four times a second. Somebody who plays
// with the keyboard must not be sent back to the top of the page by that.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

const root = path.resolve(import.meta.dirname, "..");
let outDir, server, browser, page, url;

before(async () => {
  outDir = await fs.mkdtemp(path.join(os.tmpdir(), "high-noon-"));
  await build({ root, logLevel: "error", build: { outDir, emptyOutDir: true } });
  server = await preview({ root, logLevel: "error", build: { outDir }, preview: { port: 0, host: "127.0.0.1" } });
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
});
after(async () => {
  await browser?.close();
  await server?.close();
  if (outDir) await fs.rm(outDir, { recursive: true, force: true });
});
beforeEach(async () => { page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); });
afterEach(() => page.close());

async function play(mode) {
  await page.goto(url);
  await page.click('[data-page="mode-select"]');
  await page.click(`[data-mode="${mode}"]`);
  await page.click("#start-ai-duel");
  await page.click("#shot-button");
}
// Tabs at the pace of a person, slower than the redraw.
async function tabTo(selector) {
  for (let press = 0; press < 20; press++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(300);
    if (await page.evaluate(wanted => document.activeElement?.matches(wanted), selector)) return;
  }
  assert.fail(`Tab never reached ${selector}`);
}
const score = async () => Number((await page.locator(".bottle-stats b").allInnerTexts())[1]);

for (const key of ["Enter", "Space"]) test(`a sign is chosen with Tab and ${key}`, async () => {
  await play("rock-paper-scissors");
  await tabTo('[data-rps-choice="paper"]');
  await page.keyboard.press(key, { delay: 300 });
  assert.match(await page.locator(".rps-choices").innerText(), /YOUR CHOICE\s+PAPER/);
});

test("bottles are shot one after another with the keyboard, also when the bottles change", async () => {
  await play("bottle-shot");
  await tabTo("[data-bottle-id]");
  // Shoot right after a change: the bottles of the last wave stay on the page for up to 250 ms, but no longer count.
  const first = await page.getAttribute("[data-bottle-id]", "data-bottle-id");
  await page.waitForFunction(id => Number(document.querySelector("[data-bottle-id]")?.dataset.bottleId) >= Number(id) + 6, first);
  for (const key of ["Enter", "Space"]) {
    const before = await score();
    await page.keyboard.press(key);
    assert.equal(Math.abs(await score() - before), 10);
  }
});

test("the focus waits in the empty range for the next bottles", async () => {
  await play("bottle-shot");
  await tabTo("[data-bottle-id]");
  // Start with six new bottles, then shoot them all before they change.
  const first = await page.getAttribute("[data-bottle-id]", "data-bottle-id");
  await page.waitForFunction(id => Number(document.querySelector("[data-bottle-id]")?.dataset.bottleId) >= Number(id) + 6, first);
  for (let shot = 0; shot < 6; shot++) await page.keyboard.press("Enter");
  assert.equal(await page.locator("[data-bottle-id]").count(), 0);
  await page.waitForFunction(() => document.activeElement?.matches("[data-bottle-id]"), undefined, { timeout: 3000 });
});

test("the focus stays on the other buttons too, and a mouse click leaves none behind", async () => {
  await play("rock-paper-scissors");
  await tabTo("#sound-toggle");
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => document.activeElement.id), "sound-toggle");
  await play("bottle-shot");
  await page.locator("[data-bottle-id]").first().click();
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "BODY");
});
