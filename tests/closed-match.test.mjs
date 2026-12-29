// The host closes the room of a Quick Game. The database keeps the guest in the queue then, so his
// search goes on, and the host, who wanted to leave, does not wait there any longer.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest, third;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  third = undefined;
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
});
afterEach(async () => { for (const player of [host, guest, third]) await player?.context().close(); });

async function search(player) {
  await player.selectOption("#quick-match-mode", "rock-paper-scissors");
  await player.click("#quick-game");
}
const status = (player, wanted) => player.waitForSelector(`.quick-match-status[data-status="${wanted}"]`, { timeout: 4000 });
const inRoom = (player, code) => player.waitForFunction(code => document.querySelector(".lobby-status")?.textContent.includes(`ROOM ${code}`) && document.querySelector("#ready-room:enabled"), code, { timeout: 6000 });
async function match() {
  await search(host);
  await status(host, "searching");
  await search(guest);
  for (const player of [host, guest]) await inRoom(player, "QCK234");
}
async function closeRoom() {
  await host.click("#leave-room:enabled");
  await host.waitForSelector("#create-room:enabled");
}
async function readyUp(first, second) {
  await first.click("#ready-room:enabled");
  await second.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await second.click("#ready-room:enabled");
}

test("the guest is searching again after the host has closed the room", async () => {
  await match();
  await closeRoom();
  await status(guest, "searching");
  assert.equal(await guest.locator(".lobby-message").innerText(), "The host left the room.");
  assert.doesNotMatch(await guest.locator(".quick-match-status").innerText(), /matched/i);
  await guest.waitForFunction(() => !["00:00", "00:01"].includes(document.querySelector("#search-time").textContent), undefined, { timeout: 4000 });
  assert.deepEqual(town.errors, []);
});

test("the next player who searches meets the guest and not the host who left", async () => {
  await match();
  await closeRoom();
  third = await town.openPlayer(ids.third);
  await search(third);
  for (const player of [guest, third]) await inRoom(player, "QCK235");
  assert.deepEqual([town.room().host_id, town.room().guest_id], [ids.guest, ids.third]);
  await readyUp(guest, third);
  for (const player of [guest, third]) await player.waitForSelector(".rps-game", { timeout: 8000 });
  assert.deepEqual(town.errors, []);
});

test("the host who closed the room is not searching when he comes back to the lobby", async () => {
  await match();
  await closeRoom();
  await host.click('nav [data-page="home"]');
  await host.click('nav [data-page="multiplayer"]');
  await host.waitForTimeout(600);
  await status(host, "idle");
  assert.equal(town.queue.has(ids.host), false);
  assert.deepEqual(town.errors, []);
});

test("the guest can end the search that goes on", async () => {
  await match();
  await closeRoom();
  await status(guest, "searching");
  await guest.click("#cancel-search:enabled");
  await status(guest, "idle");
  assert.equal(town.queue.has(ids.guest), false);
  assert.deepEqual(town.errors, []);
});

test("the search goes on when the room is closed during a round", async () => {
  await match();
  await readyUp(host, guest);
  for (const player of [host, guest]) await player.waitForSelector("[data-rps-choice]:enabled", { timeout: 8000 });
  await host.click('[data-page="multiplayer"]');
  await closeRoom();
  await status(guest, "searching");
  assert.deepEqual(town.errors, []);
});

test("the search goes on when the room was closed while the guest looked at another page", async () => {
  await match();
  await guest.click('nav [data-page="profile"]');
  await closeRoom();
  await guest.click('nav [data-page="multiplayer"]');
  await status(guest, "searching");
  assert.deepEqual(town.errors, []);
});

test("a search picked up on return shows its time and the match", async () => {
  await search(guest);
  await status(guest, "searching");
  await guest.reload();
  await guest.click('[data-page="multiplayer"]');
  await status(guest, "searching");
  await guest.waitForFunction(() => document.querySelector("#search-time").textContent !== "00:00", undefined, { timeout: 4000 });
  await search(host);
  for (const player of [host, guest]) await inRoom(player, "QCK234");
  assert.deepEqual(town.errors, []);
});

test("nobody searches after a private room was closed", async () => {
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await closeRoom();
  await guest.waitForSelector("#create-room:enabled");
  await guest.waitForTimeout(600);
  await status(guest, "idle");
  assert.deepEqual(town.errors, []);
});
