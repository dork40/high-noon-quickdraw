// The host closes the room while a sign or shot of the guest is on its way. There is no room to save it in,
// and the guest reads that the host has left, not what the database says about it.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest, third;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  third = undefined;
  [host, guest] = await Promise.all([ids.host, ids.guest].map(id => town.openPlayer(id)));
});
afterEach(async () => { for (const player of [host, guest, third]) await player?.context().close(); });

const message = () => guest.locator(".lobby-message").innerText();
const status = (player, wanted) => player.waitForSelector(`.quick-match-status[data-status="${wanted}"]`, { timeout: 4000 });
async function search(player, mode) {
  await player.selectOption("#quick-match-mode", mode);
  await player.click("#quick-game");
}
async function matchPlayers(mode) {
  await search(host, mode);
  await status(host, "searching");
  await search(guest, mode);
}
async function openPrivateRoom(mode) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
}
// The guest acts, and the room is gone before that arrives.
async function actWhileHostLeaves(opened, button) {
  for (const player of [host, guest]) await player.waitForSelector("#ready-room:enabled", { timeout: 6000 });
  await host.click("#ready-room");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(opened, { timeout: 15000 });
  const release = town.holdRead(ids.guest);
  await guest.click(button);
  await release.sent;
  await host.click('[data-page="multiplayer"]');
  await host.click("#leave-room:enabled");
  await host.waitForSelector("#create-room:enabled");
  await guest.waitForSelector("#create-room:enabled");
  return release;
}
const sign = ["[data-rps-choice]:enabled", '[data-rps-choice="rock"]'];
const shot = ['.duel[data-phase="draw"]', "#shot-button"];

test("a late sign in a Quick Game room: the host has left, and the search goes on", async () => {
  await matchPlayers("rock-paper-scissors");
  const release = await actWhileHostLeaves(...sign);
  release();
  await guest.waitForTimeout(800);
  assert.equal(await message(), "The host left the room.");
  await status(guest, "searching");
  assert.deepEqual(town.errors, []);
});

test("a late shot in a private room: the host has left", async () => {
  await openPrivateRoom("original-quick-draw");
  const release = await actWhileHostLeaves(...shot);
  release();
  await guest.waitForTimeout(800);
  // The lobby is drawn again.
  await guest.click('[data-queue="ranked"]');
  await guest.click('[data-queue="casual"]');
  assert.equal(await message(), "The host left the room.");
  assert.deepEqual(town.errors, []);
});

test("the next room says nothing about the one before, also after a late sign", async () => {
  await matchPlayers("rock-paper-scissors");
  const release = await actWhileHostLeaves(...sign);
  await status(guest, "searching");
  third = await town.openPlayer(ids.third);
  await search(third, "rock-paper-scissors");
  await guest.waitForFunction(() => document.querySelector(".lobby-status").textContent.includes("ROOM QCK235") && document.querySelector("#ready-room:enabled"), undefined, { timeout: 6000 });
  assert.match(await message(), /^Both players must ready up\./);
  release();
  await guest.waitForTimeout(800);
  assert.match(await message(), /^Both players must ready up\./);
  assert.deepEqual(town.errors, []);
});
