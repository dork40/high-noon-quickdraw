// READY UP and the names in the lobby, when both players change the room in the same moment.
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
});
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function join() {
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
}
const shows = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, { timeout: 4000 });

test("the round starts when both press READY UP in the same moment", async () => {
  await join();
  town.writeTogether = true;
  await Promise.all([host.click("#ready-room"), guest.click("#ready-room")]);
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});

test("READY UP taken back too late leaves the round that has started alone", async () => {
  await join();
  await guest.click("#ready-room");
  await shows(host, "WAITING,READY");
  const release = town.holdWrite(ids.guest);
  await guest.click("#ready-room");
  await host.click("#ready-room");
  await host.waitForSelector(".rps-game", { timeout: 6000 });
  release();
  for (const player of [host, guest]) await player.waitForSelector("[data-rps-choice]:enabled", { timeout: 8000 });
  await host.click('[data-rps-choice="paper"]');
  await guest.click('[data-rps-choice="scissors"]');
  await guest.waitForSelector(".rps-game h1:text-is('ROUND WON')", { timeout: 4000 });
  assert.deepEqual(town.errors, []);
});

test("the host is still ready and the guest has a name when READY UP meets the guest's arrival", async () => {
  const release = town.holdWrite(ids.guest);
  await guest.click("#join-room");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1]?.textContent === "GUEST CONNECTED");
  await host.click("#ready-room");
  await shows(host, "READY,WAITING");
  release();
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1]?.textContent !== "GUEST CONNECTED");
  for (const player of [host, guest]) await shows(player, "READY,WAITING");
  assert.deepEqual(town.errors, []);
});
