// The countdown games redraw themselves four times a second. A mouse click that
// is held for as long as people hold one must still count.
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
// Finds and measures in one go. boundingBox() asks the page twice, and gets nothing when a redraw
// replaces the element in between.
const measure = selector => page.evaluate(selector => document.querySelector(selector).getBoundingClientRect().toJSON(), selector);
async function press(selector, ms) {
  const box = await measure(selector);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

test("a sign chosen with a slow click counts", async () => {
  await play("rock-paper-scissors");
  await press('[data-rps-choice="paper"]', 400);
  assert.match(await page.locator(".rps-choices").innerText(), /YOUR CHOICE\s+PAPER/);
});

test("a click beside the bottles costs points, however long it is held", async () => {
  await play("bottle-shot");
  const range = await measure(".bottle-range");
  for (let shot = 1; shot <= 3; shot++) {
    await page.mouse.move(range.x + 4, range.y + 4);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.up();
    assert.match(await page.locator(".scoreboard").innerText(), new RegExp(`-${shot}0\\b`));
  }
});

test("the countdown goes on after a click and after one that left the window", async () => {
  await play("rock-paper-scissors");
  const note = page.locator(".waiting-note");
  await page.mouse.move(5, 400);
  await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const before = await note.innerText();
  await page.waitForFunction(text => document.querySelector(".waiting-note")?.textContent !== text, before, { timeout: 3000 });
  await page.mouse.up();
});
