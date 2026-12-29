// Quick Game finds the room in three ways: as the answer to the search, with the check every few
// seconds and with the update about the queue. Whatever comes after the first must not count.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function openPlayers(options) {
  host = await town.openPlayer(ids.host, options);
  guest = await town.openPlayer(ids.guest, options);
}
async function search(player) {
  await player.selectOption("#quick-match-mode", "rock-paper-scissors");
  await player.click("#quick-game");
}
const matched = player => player.waitForSelector("#ready-room", { timeout: 6000 });
const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, { timeout: 4000 });
const settle = () => guest.waitForTimeout(500);

// The host's check has read the new room, but the answer is late; the update about the queue is faster.
async function matchWithLateCheck() {
  const sendUpdates = town.holdUpdates(ids.host);
  await search(host);
  await host.waitForSelector('.quick-match[data-searching="true"]');
  await host.waitForSelector("#room-code:enabled");
  const release = town.holdAnswer(ids.host, "read");
  await search(guest);
  await release.ready;
  sendUpdates();
  for (const player of [host, guest]) await matched(player);
  return release;
}

test("two players who search the same game play a round", async () => {
  await openPlayers();
  await search(host);
  await host.waitForSelector('.quick-match[data-searching="true"]');
  await search(guest);
  for (const player of [host, guest]) await matched(player);
  await host.click("#ready-room:enabled");
  await lamps(guest, "READY,WAITING");
  await guest.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});

test("the round begins although a late check brings the room as it was before READY UP", async () => {
  // The direct connection never comes about, so the host waits a moment for it before dealing.
  await openPlayers({ direct: true, unreachable: true });
  const release = await matchWithLateCheck();
  await host.click("#ready-room:enabled");
  await lamps(guest, "READY,WAITING");
  await guest.click("#ready-room:enabled");
  await lamps(host, "READY,READY");
  release();
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});

test("the own private room goes on when a late check brings the room of a match that is over", async () => {
  await openPlayers();
  const release = await matchWithLateCheck();
  await host.click("#leave-room:enabled");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  release();
  await settle();
  await host.click("#ready-room");
  await lamps(host, "READY,WAITING");
  assert.deepEqual(town.errors, []);
});

test("the rival who was ready before the answer to the search has come stays ready", async () => {
  await openPlayers();
  await search(host);
  await host.waitForSelector('.quick-match[data-searching="true"]');
  const release = town.holdAnswer(ids.guest, "match");
  await search(guest);
  await release.ready;
  await matched(host);
  await host.click("#ready-room:enabled");
  await lamps(host, "READY,WAITING");
  release();
  await guest.waitForSelector("#ready-room:enabled");
  await settle();
  await lamps(guest, "READY,WAITING");
  assert.deepEqual(town.errors, []);
});

test("the guest goes on searching when the host has closed the room before the answer has come", async () => {
  await openPlayers();
  await search(host);
  await host.waitForSelector('.quick-match[data-searching="true"]');
  const release = town.holdAnswer(ids.guest, "match");
  await search(guest);
  await release.ready;
  await matched(host);
  await host.click("#leave-room:enabled");
  await host.waitForSelector("#create-room:enabled");
  release();
  await guest.waitForSelector('.quick-match-status[data-status="searching"]');
  await settle();
  assert.equal(await guest.locator("#create-room:enabled").count(), 1);
  assert.deepEqual([...town.queue.keys()], [ids.guest]);
  assert.deepEqual(town.errors, []);
});
