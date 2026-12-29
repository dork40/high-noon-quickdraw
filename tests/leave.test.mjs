// A guest leaves while the host changes the room in the same moment.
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
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
});
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, { timeout: 4000 });
const seatIsOpen = player => player.waitForFunction(() => document.querySelectorAll(".slots b")[1]?.textContent === "OPEN SEAT", undefined, { timeout: 4000 });
const message = player => player.locator(".lobby-message").innerText();

test("the host stays ready when the guest leaves in the same moment", async () => {
  const release = town.holdWrite(ids.guest);
  await guest.click("#leave-room");
  await host.click("#ready-room");
  await lamps(host, "READY,WAITING");
  release();
  await seatIsOpen(host);
  await guest.waitForSelector("#create-room:enabled");
  await lamps(host, "READY,WAITING");
  assert.equal(town.room().round_state.hostReady, true);
  assert.equal(await message(guest), "You left the room.");
  assert.deepEqual(town.errors, []);
});

test("the host is not ready again when that was taken back while the guest leaves", async () => {
  await host.click("#ready-room");
  await lamps(guest, "READY,WAITING");
  const release = town.holdWrite(ids.guest);
  await guest.click("#leave-room");
  await host.waitForSelector("#ready-room:enabled");
  await host.click("#ready-room");
  await lamps(host, "WAITING,WAITING");
  release();
  await seatIsOpen(host);
  await guest.waitForSelector("#create-room:enabled");
  assert.equal(town.room().round_state.hostReady, false);
  assert.deepEqual(town.errors, []);
});

test("the guest leaves without an error when the host has just closed the room", async () => {
  const release = town.holdUpdates(ids.guest);
  await host.click("#leave-room");
  await host.waitForSelector("#create-room:enabled");
  await guest.click("#leave-room");
  await guest.waitForSelector("#create-room:enabled");
  assert.equal(await message(guest), "You left the room.");
  release();
  assert.deepEqual(town.errors, []);
});

test("the guest can still leave when the database does not have the function yet", async () => {
  town.oldDatabase = true;
  await guest.click("#leave-room");
  await seatIsOpen(host);
  await guest.waitForSelector("#create-room:enabled");
  assert.equal(town.room().guest_id, null);
  assert.equal(await message(guest), "You left the room.");
  assert.deepEqual(town.errors, []);
});
