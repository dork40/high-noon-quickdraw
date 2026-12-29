// The guest leaves and somebody else takes the seat. The match begins anew then.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest, third;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  [host, guest, third] = await Promise.all([ids.host, ids.guest, ids.third].map(id => town.openPlayer(id)));
});
afterEach(async () => { for (const player of [host, guest, third]) await player?.context().close(); });

const lamp = (player, seat, text) => player.waitForFunction(([seat, text]) => document.querySelectorAll(".slots small")[seat]?.textContent === text, [seat, text], { timeout: 4000 });
async function join(player) {
  await player.fill("#room-code", "ABC234");
  await player.click("#join-room");
  await player.waitForSelector("#ready-room:enabled", { timeout: 4000 });
}
async function startRound(mode, opened) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await join(guest);
  await host.click("#ready-room");
  await lamp(guest, 0, "READY");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(opened, { timeout: 15000 });
}
async function leave(player, button) {
  await player.click(button);
  await player.waitForSelector("#create-room:enabled", { timeout: 4000 });
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1]?.textContent === "OPEN SEAT", undefined, { timeout: 4000 });
}
// The host is still ready from the match before.
async function nextMatch(player, opened) {
  const last = town.room().round_state.round.id;
  await join(player);
  await lamp(player, 0, "READY");
  await player.click("#ready-room");
  for (const each of [host, player]) await each.waitForSelector(opened, { timeout: 8000 });
  assert.notEqual(town.room().round_state.round.id, last);
}
const wins = async player => (await player.locator(".scoreboard b").allInnerTexts()).slice(0, 2).join(":");
const assertNewMatch = async (...players) => {
  const { seriesHostWins, seriesGuestWins, seriesRound } = town.room().round_state.round;
  assert.deepEqual([seriesHostWins, seriesGuestWins, seriesRound], [0, 0, 1]);
  for (const player of players) assert.equal(await wins(player), "0:0");
  assert.deepEqual(town.errors, []);
};
const signs = "[data-rps-choice]";

async function finishSeries(winner) {
  await startRound("showdown-series", '.duel[data-phase="waiting"]');
  // This round is the last one: the other player draws too early.
  town.room().round_state.round[winner === "host" ? "seriesHostWins" : "seriesGuestWins"] = 2;
  await (winner === "host" ? guest : host).click("#shot-button");
  for (const player of [host, guest]) await player.waitForSelector(".series-champion", { timeout: 6000 });
}

test("a new guest does not take over the score", async () => {
  await startRound("rock-paper-scissors", `${signs}:enabled`);
  await host.click('[data-rps-choice="rock"]');
  await guest.click('[data-rps-choice="paper"]');
  for (const player of [host, guest]) await player.waitForSelector("#result-return", { timeout: 6000 });
  assert.equal(town.room().round_state.round.seriesGuestWins, 1);
  await leave(guest, "#result-return");
  await nextMatch(third, signs);
  await assertNewMatch(host, third);
});

test("a new guest does not take over the score of a round that was left", async () => {
  await startRound("rock-paper-scissors", `${signs}:enabled`);
  await guest.click('[data-page="multiplayer"]');
  await leave(guest, "#leave-room:enabled");
  Object.assign(town.room().round_state.round, { seriesHostWins: 2, seriesGuestWins: 1, seriesRound: 4 });
  await nextMatch(third, signs);
  await assertNewMatch(host, third);
});

for (const winner of ["host", "guest"]) test(`a series begins with a new guest after the ${winner} has won the last one`, async () => {
  await finishSeries(winner);
  await leave(guest, "#series-return");
  await nextMatch(third, '.duel[data-phase="waiting"]');
  await assertNewMatch();
});

test("a series begins when the same guest comes back after the last one", async () => {
  await finishSeries("host");
  await leave(guest, "#series-return");
  await nextMatch(guest, '.duel[data-phase="waiting"]');
  await assertNewMatch();
});

test("the host deals the first round to a new guest, although the last one had won", async () => {
  await startRound("showdown-series", '.duel[data-phase="waiting"]');
  await host.click("#shot-button");
  await guest.waitForSelector("#next-round, #result-next", { timeout: 6000 });
  assert.equal(town.room().round_state.round.nextRoundHost, "guest");
  await leave(guest, "#leave-duel");
  // The test is drawn by whoever deals.
  await host.evaluate(() => { window.nextTest = 4; });
  await nextMatch(third, signs);
  assert.equal(town.room().round_state.round.gameMode, "rock-paper-scissors");
  await assertNewMatch();
});

test("the host stays ready when that comes in the same moment as a new guest", async () => {
  await startRound("rock-paper-scissors", `${signs}:enabled`);
  await guest.click('[data-page="multiplayer"]');
  await leave(guest, "#leave-room:enabled");
  await host.click("#ready-room");
  await lamp(host, 0, "WAITING");
  const release = town.holdJoin(ids.third);
  const joined = join(third);
  await release.sent;
  await host.click("#ready-room");
  await lamp(host, 0, "READY");
  release();
  await joined;
  await lamp(third, 0, "READY");
  assert.equal(town.room().round_state.hostReady, true);
  await third.click("#ready-room");
  await third.waitForSelector(signs, { timeout: 8000 });
  await assertNewMatch();
});
