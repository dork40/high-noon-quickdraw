// Both players act in the same moment: each reads the room before the other has written.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

for (const direct of [false, true]) test(`both signs count, ${direct ? "with" : "without"} the direct connection`, async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host, { direct });
  guest = await town.openPlayer(ids.guest, { direct });
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await host.click("#ready-room");
  await guest.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
  await guest.waitForTimeout(1500);
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector("[data-rps-choice]:enabled", { timeout: 15000 });
  town.readTogether = true;
  await Promise.all([host.click('[data-rps-choice="paper"]'), guest.click('[data-rps-choice="scissors"]')]);
  // Well before the seven seconds are over, when a missing sign falls to Rock.
  await guest.waitForSelector(".rps-game h1:text-is('ROUND WON')", { timeout: 4000 });
  await host.waitForSelector(".rps-game h1:text-is('ROUND LOST')", { timeout: 4000 });
  for (const player of [host, guest]) assert.equal(await player.getByText("already").count(), 0);
  assert.deepEqual(town.errors, []);
});
