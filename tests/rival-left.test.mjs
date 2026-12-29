// One player leaves in the middle of a live game. The other one goes back to the lobby and does not
// land in a game against Ash.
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

async function join() {
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
}
async function startRound(mode, opened) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await join();
  await host.click("#ready-room");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room");
  for (const player of [host, guest]) {
    await watch(player);
    await player.waitForSelector(opened, { timeout: 15000 });
  }
}
// Notes every page of a game against Ash, however short it is up.
const watch = player => player.evaluate(() => {
  window.solo = [];
  new MutationObserver(() => {
    const text = document.querySelector("#app").textContent;
    const found = /THE STREET IS QUIET|START DUEL|START MATCH|ASH DEALS|· NORMAL ·|DEAL THE FIRST ROUND/.exec(text);
    if (found) window.solo.push(found[0]);
  }).observe(document.querySelector("#app"), { childList: true });
});
const soloPages = player => player.evaluate(() => window.solo);
const leaveRound = async player => {
  await player.click('[data-page="multiplayer"]');
  await player.click("#leave-room:enabled");
  await player.waitForSelector("#create-room:enabled");
};
const message = player => player.locator(".lobby-message").innerText();
const skipTime = (player, ms) => player.evaluate(ms => { const now = Date.now; Date.now = () => now() + ms; }, ms);
const signal = '.duel[data-phase="draw"]';

async function assertOpenSeat() {
  await host.waitForSelector("#ready-room:enabled", { timeout: 4000 });
  assert.equal(await host.locator(".slots b").nth(1).innerText(), "OPEN SEAT");
  assert.match(await message(host), /^Your rival left the room\./);
  assert.deepEqual(await soloPages(host), []);
}

test("the host is back in the room with the open seat when the guest leaves during a round", async () => {
  await startRound("rock-paper-scissors", "[data-rps-choice]:enabled");
  await leaveRound(guest);
  await assertOpenSeat();
  // The time to choose a sign runs out, which is of no interest any more.
  await skipTime(host, 30000);
  await host.waitForTimeout(600);
  await assertOpenSeat();
  await join();
  await host.waitForFunction(() => document.querySelector(".lobby-message").textContent.startsWith("Both players must ready up"), undefined, { timeout: 4000 });
  assert.deepEqual(town.errors, []);
});

test("no signal comes after the guest has left during the wait", async () => {
  await startRound("original-quick-draw", '.duel[data-phase="waiting"]');
  await leaveRound(guest);
  await assertOpenSeat();
  // The bell would redraw the page.
  await host.evaluate(() => { document.querySelector(".lobby-message").dataset.untouched = "true"; });
  await host.waitForTimeout(Math.max(0, Date.parse(town.room().round_state.round.startAt) - Date.now()) + 500);
  assert.equal(await host.locator(".lobby-message").getAttribute("data-untouched"), "true");
  assert.deepEqual(town.errors, []);
});

test("the host is back in the room with the open seat when the guest leaves the result page", async () => {
  await startRound("original-quick-draw", signal);
  await host.click("#shot-button");
  await host.waitForSelector(".result-panel", { timeout: 6000 });
  await guest.click("#leave-duel");
  await guest.waitForSelector("#create-room:enabled");
  await assertOpenSeat();
  assert.deepEqual(town.errors, []);
});

test("the guest is back in the lobby when the host closes the room during a round", async () => {
  await startRound("rock-paper-scissors", "[data-rps-choice]:enabled");
  await leaveRound(host);
  await guest.waitForSelector("#create-room:enabled", { timeout: 4000 });
  assert.equal(await message(guest), "The host left the room.");
  assert.deepEqual(await soloPages(guest), []);
  assert.deepEqual(town.errors, []);
});

test("no page of a game against Ash comes up between a series and its rematch", async () => {
  await startRound("showdown-series", ".duel");
  // One more round and the series is over.
  town.room().round_state.round.seriesHostWins = 2;
  await guest.click("#shot-button");
  for (const player of [host, guest]) await player.waitForSelector(".series-champion", { timeout: 6000 });
  await host.click("#series-rematch");
  for (const player of [host, guest]) await player.waitForSelector('.duel[data-phase="waiting"]', { timeout: 8000 });
  for (const player of [host, guest]) assert.deepEqual(await soloPages(player), []);
  assert.deepEqual(town.errors, []);
});

test("a game against Ash goes on while the own room waits", async () => {
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await host.click('[data-page="mode-select"]');
  await host.click('[data-mode="rock-paper-scissors"]');
  await host.click("#start-ai-duel");
  await host.click("#shot-button");
  await host.click('[data-rps-choice="rock"]');
  await host.waitForSelector(".result-panel");
  assert.deepEqual(town.errors, []);
});
