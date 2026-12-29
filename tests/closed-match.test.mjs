// The host closes the room of a Quick Game. The guest never had a place in the queue, so his page asks
// for a rival again, and the host, who wanted to leave, does not wait there any longer.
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
// The guest waits in the queue, and the host is out of it.
async function settled(player) {
  for (let left = 40; left && [...town.queue.keys()].join() !== ids.guest; left--) await player.waitForTimeout(50);
  assert.deepEqual([...town.queue.values()].map(({ user_id, room_code }) => [user_id, room_code]), [[ids.guest, null]]);
}
async function openThird() {
  third = await town.openPlayer(ids.third);
  await search(third);
  await status(third, "searching");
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
  await status(guest, "searching");
  await settled(guest);
  third = await town.openPlayer(ids.third);
  await search(third);
  await third.waitForSelector("#ready-room:enabled", { timeout: 6000 });
  for (const player of [guest, third]) await inRoom(player, town.room().code);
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
  await settled(guest);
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

test("the guest meets a player who is already waiting, and they play a round", async () => {
  await match();
  await readyUp(host, guest);
  await guest.click('[data-rps-choice="rock"]:enabled', { timeout: 8000 });
  await openThird();
  await host.click('[data-page="multiplayer"]');
  await closeRoom();
  await third.waitForSelector("#ready-room:enabled", { timeout: 6000 });
  for (const player of [guest, third]) await inRoom(player, town.room().code);
  assert.deepEqual([town.room().host_id, town.room().guest_id], [ids.third, ids.guest]);
  await readyUp(third, guest);
  for (const player of [guest, third]) await player.click('[data-rps-choice="paper"]:enabled', { timeout: 8000 });
  for (const player of [guest, third]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});

test("the guest does not stay in a room with the host who is just leaving", async () => {
  await match();
  const release = town.holdCancel(ids.host);
  await host.click("#leave-room:enabled");
  // The host still stands in the queue, so the guest is matched with him once more.
  await release.sent;
  await inRoom(guest, "QCK235");
  release();
  await host.waitForSelector("#create-room:enabled");
  await status(guest, "searching");
  await settled(guest);
  assert.equal(town.room(), undefined);
  assert.deepEqual(town.errors, []);
});

test("CANCEL SEARCH counts although the new search is still on its way", async () => {
  await match();
  const release = town.holdSearch(ids.guest);
  await closeRoom();
  await release.sent;
  await guest.click("#cancel-search:enabled");
  await guest.waitForTimeout(500);
  release();
  await status(guest, "idle");
  await guest.waitForSelector("#quick-game:enabled");
  assert.deepEqual([...town.queue.keys()], []);
  assert.deepEqual(town.errors, []);
});

test("a match that is made before CANCEL SEARCH counts", async () => {
  await match();
  const release = town.holdSearch(ids.guest);
  await closeRoom();
  await release.sent;
  await openThird();
  await guest.click("#cancel-search:enabled");
  release();
  for (const player of [guest, third]) await inRoom(player, "QCK235");
  assert.deepEqual(town.errors, []);
});

test("a private room ends the new search although it is still on its way", async () => {
  await match();
  const release = town.holdSearch(ids.guest);
  await closeRoom();
  await release.sent;
  await guest.click("#create-room:enabled");
  await guest.waitForTimeout(500);
  release();
  await inRoom(guest, "ABC234");
  assert.deepEqual([...town.queue.keys()], []);
  assert.deepEqual(town.errors, []);
});

test("the guest who leaves in the same moment as the host does not search", async () => {
  await match();
  const release = town.holdWrite(ids.guest);
  await guest.click("#leave-room:enabled");
  await release.sent;
  await closeRoom();
  await guest.waitForTimeout(500);
  release();
  await guest.waitForSelector("#create-room:enabled");
  await guest.waitForTimeout(500);
  await status(guest, "idle");
  assert.equal(await guest.locator(".lobby-message").innerText(), "You left the room.");
  assert.deepEqual([...town.queue.keys()], []);
  assert.deepEqual(town.errors, []);
});

test("the guest searches once although he looks at another page meanwhile", async () => {
  await match();
  let searches = 0;
  guest.on("request", request => { if (request.method() === "POST" && request.url().endsWith("/request_quick_match")) searches++; });
  const release = town.holdSearch(ids.guest);
  await closeRoom();
  await release.sent;
  await guest.click('nav [data-page="profile"]');
  await guest.click('nav [data-page="multiplayer"]');
  await guest.waitForTimeout(500);
  release();
  await status(guest, "searching");
  await settled(guest);
  await search(host);
  for (const player of [host, guest]) await inRoom(player, "QCK235");
  assert.equal(searches, 1);
  assert.deepEqual(town.errors, []);
});
