// Rock Paper Scissors and the Showdown Series are both played to three wins
// against Ash. Neither may start with the wins of the other.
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
beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  // Ash always shows rock and the series always draws the test in window.nextTest.
  await page.addInitScript(() => { window.nextTest = 0; Math.random = () => window.nextTest / 5 + 0.01; });
  await page.goto(url);
});
afterEach(() => page.close());

const rockPaperScissors = 4, quickDraw = 0;
const setTest = index => page.evaluate(value => { window.nextTest = value; }, index);
async function choose(mode) {
  await page.click('nav [data-page="mode-select"]');
  await page.click(`[data-mode="${mode}"]`);
  await page.click("#start-ai-duel");
}
async function winSigns(count) {
  for (let win = 0; win < count; win++) {
    await page.click("#shot-button");
    await page.click('[data-rps-choice="paper"]');
  }
}
const matchScore = async () => (await page.locator(".rps-game + .scoreboard b").allInnerTexts()).slice(0, 2);
const seriesScore = () => page.locator(".series-stage-score b").allInnerTexts();async function winSeries() {
  await setTest(rockPaperScissors);
  let start = "#series-begin";
  for (let win = 1; win <= 3; win++) {
    await page.click(start);
    // Ash shows scissors when the deck is on Rock Paper Scissors.
    await page.click('[data-rps-choice="rock"]', { timeout: 6000 });
    start = "#result-rematch";
  }
  await page.waitForSelector(".series-champion");
}

test("a match left at 2:0 does not start a series at 2:0", async () => {
  await choose("rock-paper-scissors");
  await winSigns(2);
  assert.deepEqual(await matchScore(), ["2", "0"]);
  await choose("showdown-series");
  assert.deepEqual(await seriesScore(), ["0", "0"]);
  await page.click("#series-begin");
  assert.match(await page.locator(".series-countdown").innerText(), /ROUND 01/);
});

test("a match can be left and finished later, but a series in between ends it", async () => {
  await choose("rock-paper-scissors");
  await winSigns(2);
  await choose("rock-paper-scissors");
  assert.deepEqual(await matchScore(), ["2", "0"]);
  await choose("showdown-series");
  await choose("rock-paper-scissors");
  assert.deepEqual(await matchScore(), ["0", "0"]);
});

test("a finished match does not open the series on the champion screen", async () => {
  await choose("rock-paper-scissors");
  await winSigns(3);
  assert.match(await page.locator(".rps-game h1").innerText(), /MATCH WON/);
  await choose("showdown-series");
  assert.equal(await page.locator(".series-champion").count(), 0);
  assert.deepEqual(await seriesScore(), ["0", "0"]);
});

test("choosing the series again after a finished one starts a new one", async () => {
  await choose("showdown-series");
  await winSeries();
  await page.click("#series-return");
  await page.click("#start-ai-duel");
  assert.equal(await page.locator(".series-champion").count(), 0);
  assert.deepEqual(await seriesScore(), ["0", "0"]);
  await page.click("#series-begin");
  assert.match(await page.locator(".series-countdown").innerText(), /ROUND 01/);
});

test("Space does not draw another test while the next one is announced", async () => {
  await choose("showdown-series");
  await setTest(rockPaperScissors);
  await page.click("#series-begin");
  assert.match(await page.locator(".series-stage h1").innerText(), /ROCK PAPER SCISSORS/);
  await setTest(quickDraw);
  await page.keyboard.press("Space");
  assert.match(await page.locator(".series-stage h1").innerText(), /ROCK PAPER SCISSORS/);
  await page.waitForSelector(".rps-actions", { timeout: 6000 });
});

test("Space on the champion screen opens a new series", async () => {
  await choose("showdown-series");
  await winSeries();
  await page.keyboard.press("Space");
  assert.deepEqual(await seriesScore(), ["0", "0"]);
  assert.match(await page.locator("#series-begin").innerText(), /FIRST ROUND/);
});

test("a series left halfway goes on with the next round", async () => {
  await choose("showdown-series");
  await setTest(rockPaperScissors);
  await page.click("#series-begin");
  await page.click('[data-rps-choice="rock"]', { timeout: 6000 });
  await page.click("#result-return");
  await page.click("#start-ai-duel");
  assert.deepEqual(await seriesScore(), ["1", "0"]);
  assert.match(await page.locator("#series-begin").innerText(), /NEXT ROUND/);
});
