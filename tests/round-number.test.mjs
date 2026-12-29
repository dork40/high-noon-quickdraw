// The round number against Ash belongs to one game, and a series left halfway keeps its own.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { startGame } from "./town.mjs";

let game, page;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  page = await game.browser.newPage({ viewport: { width: 1280, height: 900 } });
  // The shortest wait for the signal, and the series always draws the test in window.nextTest.
  await page.addInitScript(() => { window.nextTest = 0; Math.random = () => window.nextTest / 5 + 0.01; });
  await page.goto(game.url);
});
afterEach(() => page.close());

const rockPaperScissors = 4;
const setTest = index => page.evaluate(value => { window.nextTest = value; }, index);
async function choose(mode) {
  await page.click('nav [data-page="mode-select"]');
  await page.click(`[data-mode="${mode}"]`);
  await page.click("#start-ai-duel");
}
const roundNumber = async () => Number((await page.locator(".duel .eyebrow, .rps-game .eyebrow, .bottle-game .eyebrow").first().innerText()).match(/ROUND (\d+)/)[1]);
async function quickDraws(count) {
  await setTest(0);
  await choose("original-quick-draw");
  for (let round = 0; round < count; round++) {
    await page.click("#shot-button");
    // Nobody shoots, so Ash wins.
    await page.waitForSelector('.duel[data-phase="result"]', { timeout: 8000 });
  }
}
async function winSeriesRound(start) {
  await setTest(rockPaperScissors);
  await page.click(start);
  // Ash shows scissors when the deck is on Rock Paper Scissors.
  await page.click('[data-rps-choice="rock"]', { timeout: 6000 });
  await page.waitForSelector("#result-rematch");
}
const seriesRound = async () => Number((await page.locator(".series-hud").innerText()).match(/ROUND (\d+)/)[1]);

test("another game begins with round one", async () => {
  await quickDraws(2);
  assert.equal(await roundNumber(), 2);
  await choose("word-duel");
  await page.click("#shot-button");
  await page.waitForSelector('.duel[data-phase="waiting"]');
  assert.equal(await roundNumber(), 1);
});

test("the same game goes on counting after a look at the list of games", async () => {
  await quickDraws(1);
  await quickDraws(1);
  assert.equal(await roundNumber(), 2);
});

test("a series left halfway keeps its round number while another game is played", async () => {
  await choose("showdown-series");
  await winSeriesRound("#series-begin");
  assert.equal(await seriesRound(), 1);
  await quickDraws(2);
  assert.equal(await roundNumber(), 2);
  await choose("showdown-series");
  await winSeriesRound("#series-begin");
  assert.equal(await seriesRound(), 2);
});

test("a match left halfway keeps its round number while another game is played", async () => {
  await choose("rock-paper-scissors");
  // Ash shows rock, so the first round is a tie, which counts as a round but not as a win.
  for (const sign of ["rock", "paper"]) { await page.click("#shot-button"); await page.click(`[data-rps-choice="${sign}"]`); }
  assert.equal(await roundNumber(), 2);
  await choose("bottle-shot");
  await page.click("#shot-button");
  assert.equal(await roundNumber(), 1);
  await choose("rock-paper-scissors");
  await page.click("#shot-button");
  assert.equal(await roundNumber(), 3);
});
