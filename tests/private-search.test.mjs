// A player who searches a Quick Game changes his mind and opens or joins a private room. From then on
// nobody may be matched with him.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, players;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); players = []; });
afterEach(async () => { for (const player of players) await player.context().close(); });

async function open(id) {
  const player = await town.openPlayer(id);
  players.push(player);
  return player;
}
async function search(player) {
  await player.selectOption("#quick-match-mode", "rock-paper-scissors");
  await player.click("#quick-game");
}
async function waitInQueue(player) {
  await search(player);
  await player.waitForSelector('.quick-match[data-searching="true"]');
  await player.waitForSelector("#create-room:enabled");
}
async function join(player, code) {
  await player.fill("#room-code", code);
  await player.click("#join-room");
}
const inRoom = (player, code) => player.waitForFunction(code => document.querySelector(".lobby-status").textContent.startsWith(`ROOM ${code} `) && document.querySelector("#ready-room:enabled"), code, { timeout: 6000 });
const roomLine = player => player.locator(".lobby-status").innerText();
const message = player => player.locator(".lobby-message").innerText();
// Longer than the regular check of the queue.
const settle = player => player.waitForTimeout(3000);

test("the host stays in his private room when somebody searches the same game", async () => {
  const host = await open(ids.host), guest = await open(ids.guest);
  await waitInQueue(host);
  await host.click("#create-room");
  await inRoom(host, "ABC234");
  await search(guest);
  await settle(guest);
  assert.match(await roomLine(host), /ROOM ABC234/);
  assert.equal(await guest.locator('.quick-match[data-searching="true"]').count(), 1);
  assert.deepEqual([...town.queue.keys()], [ids.guest]);
  assert.deepEqual(town.errors, []);
});

test("the guest stays in his friend's room when somebody searches the same game", async () => {
  const host = await open(ids.host), guest = await open(ids.guest), third = await open(ids.third);
  await host.click("#create-room");
  await inRoom(host, "ABC234");
  await waitInQueue(guest);
  await join(guest, "ABC234");
  await inRoom(guest, "ABC234");
  await search(third);
  await settle(third);
  assert.match(await roomLine(guest), /ROOM ABC234/);
  assert.equal(await third.locator('.quick-match[data-searching="true"]').count(), 1);
  assert.deepEqual([...town.queue.keys()], [ids.third]);
  assert.deepEqual(town.errors, []);
});

test("a search from an earlier visit ends too when a private room is opened before it is shown", async () => {
  const host = await open(ids.host);
  await waitInQueue(host);
  await host.reload();
  const release = town.holdAnswer(ids.host, "queue");
  await host.click('[data-page="multiplayer"]');
  await release.ready;
  await host.click("#create-room");
  await host.waitForTimeout(500);
  release();
  await inRoom(host, "ABC234");
  assert.deepEqual([...town.queue.keys()], []);
  assert.deepEqual(town.errors, []);
});

test("a match that was made just before CREATE ROOM counts", async () => {
  const host = await open(ids.host), guest = await open(ids.guest);
  const sendUpdates = town.holdUpdates(ids.host);
  await waitInQueue(host);
  const release = town.holdAnswer(ids.host, "read");
  await search(guest);
  await release.ready;
  await host.click("#create-room");
  for (const player of [host, guest]) await inRoom(player, "QCK234");
  assert.match(await message(host), /^Quick Game found a rival first\./);
  release();
  sendUpdates();
  await host.waitForTimeout(500);
  assert.equal(town.room().code, "QCK234");
  assert.match(await roomLine(host), /ROOM QCK234/);
  assert.deepEqual(town.errors, []);
});

test("the search goes on when the code of the private room is wrong", async () => {
  const host = await open(ids.host), guest = await open(ids.guest);
  await waitInQueue(host);
  await join(host, "WRNG22");
  await host.waitForFunction(() => document.querySelector(".lobby-message").textContent.startsWith("Room not found"));
  await host.waitForSelector('.quick-match[data-searching="true"]');
  await search(guest);
  for (const player of [host, guest]) await inRoom(player, "QCK234");
  assert.deepEqual(town.errors, []);
});
