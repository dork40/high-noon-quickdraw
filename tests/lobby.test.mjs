// What a player enters in the multiplayer lobby has to outlive the redraws of the page.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, player;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => { town = createTown(game); player = await town.openPlayer(ids.host); });
afterEach(async () => { await player?.context().close(); });

async function search() {
  await player.click("#quick-game");
  await player.waitForSelector('.quick-match[data-searching="true"]');
  await player.waitForSelector("#room-code:enabled");
}
const searchTime = () => player.locator(".queue-readout span", { hasText: "SEARCH TIME" }).locator("b").innerText();
const focused = () => player.evaluate(() => document.activeElement?.id);

test("a room code can be typed while a Quick Game search runs", async () => {
  await search();
  await player.click("#room-code");
  await player.keyboard.type("ABC234", { delay: 450 });
  assert.equal(await player.inputValue("#room-code"), "ABC234");
  assert.equal(await focused(), "room-code");
  assert.notEqual(await searchTime(), "00:00");
  assert.deepEqual(town.errors, []);
});

test("the duel mode of a private room stays chosen while a search runs", async () => {
  await search();
  await player.focus("#room-mode");
  await player.selectOption("#room-mode", "bottle-shot");
  await player.waitForTimeout(2300);
  assert.equal(await player.inputValue("#room-mode"), "bottle-shot");
  assert.equal(await focused(), "room-mode");
});

test("a search that fails leaves the room code and the cursor alone", async () => {
  await search();
  await player.fill("#room-code", "AB234");
  await player.press("#room-code", "Home");
  await player.keyboard.press("ArrowRight");
  await player.keyboard.press("ArrowRight");
  town.queueFails = true;
  await player.waitForSelector('.quick-match-status[data-status="error"]', { timeout: 6000 });
  await player.keyboard.type("C");
  assert.equal(await player.inputValue("#room-code"), "ABC234");
});

test("a mistyped room code can be corrected after it was refused", async () => {
  await player.selectOption("#room-mode", "word-duel");
  await player.fill("#room-code", "ABC23");
  await player.click("#join-room");
  await player.waitForFunction(() => document.querySelector(".lobby-message")?.textContent.includes("six-character"));
  assert.equal(await player.inputValue("#room-code"), "ABC23");
  assert.equal(await player.inputValue("#room-mode"), "word-duel");
});

test("cancelling the search keeps the room code", async () => {
  await search();
  await player.fill("#room-code", "ABC234");
  await player.click("#cancel-search");
  await player.waitForSelector('.quick-match-status[data-status="idle"]');
  assert.equal(await player.inputValue("#room-code"), "ABC234");
});
