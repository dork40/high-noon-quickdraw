// Two pages play a live Showdown Series against each other.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });

beforeEach(async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
});
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

const quickDraw = 0, wordDuel = 1;
async function startSeries(firstTest) {
  for (const player of [host, guest]) await player.evaluate(value => { window.nextTest = value; }, firstTest);
  await host.selectOption("#room-mode", "showdown-series");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await host.click("#ready-room");
  await guest.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(".duel");
}
const wins = async player => (await player.locator(".series-hud .series-score b").allInnerTexts()).join(":");

for (const winner of ["guest", "host"]) test(`the ${winner} wins a round and deals the next one, up to three wins`, async () => {
  await startSeries(quickDraw);
  const [first, second] = winner === "guest" ? [guest, host] : [host, guest];
  for (let round = 1; round <= 3; round++) {
    // The other one draws too early and loses the round.
    await second.click("#shot-button");
    if (round === 3) break;
    await first.waitForSelector("#next-round", { timeout: 5000 });
    assert.equal(await wins(first), `${round}:0`);
    assert.equal(await wins(second), `0:${round}`);
    assert.equal(await second.locator("#next-round, #result-next").count(), 0);
    await first.click("#next-round");
    for (const player of [first, second]) await player.waitForFunction(number => document.querySelector(".series-hud")?.textContent.includes(`ROUND 0${number}`), round + 1);
  }
  for (const player of [first, second]) await player.waitForSelector(".series-champion", { timeout: 5000 });
  assert.match(await first.locator(".series-champion h1").innerText(), /CHAMPION/);
  assert.match(await second.locator(".series-champion h1").innerText(), /YOUR RIVAL/);
  assert.deepEqual(town.errors, []);
});

test("the word can be typed at once in a Word Duel round", async () => {
  await startSeries(wordDuel);
  for (const player of [host, guest]) {
    await player.waitForSelector("#word-input", { timeout: 12000 });
    await player.waitForFunction(() => document.activeElement?.id === "word-input", undefined, { timeout: 1000 });
  }
});

test("a half-typed word stays when the rival is done first", async () => {
  await startSeries(wordDuel);
  for (const player of [host, guest]) await player.waitForSelector("#word-input", { timeout: 12000 });
  const word = await guest.locator(".duel h1").innerText();
  await guest.fill("#word-input", word.slice(0, 2));
  await host.fill("#word-input", word);
  await host.press("#word-input", "Enter");
  await guest.waitForFunction(() => /RIVAL \d+ MS/.test(document.querySelector(".multiplayer-score")?.textContent ?? ""));
  assert.equal(await guest.inputValue("#word-input", { timeout: 500 }), word.slice(0, 2));
});
