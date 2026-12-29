// The host shoots or shows a sign in the moment the guest leaves. The shot is for a round that is over then
// and must not bring anything of the guest back.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  [host, guest] = await Promise.all([ids.host, ids.guest].map(id => town.openPlayer(id)));
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, { timeout: 4000 });
const message = (player, start) => player.waitForFunction(start => document.querySelector(".lobby-message")?.textContent.startsWith(start), start, { timeout: 4000 });
async function join() {
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled", { timeout: 4000 });
}
// The host acts, and the guest is gone before that arrives.
async function actWhileGuestLeaves(mode, opened, button) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await join();
  await host.click("#ready-room");
  await lamps(guest, "READY,WAITING");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(opened, { timeout: 15000 });
  const release = town.holdWrite(ids.host);
  await host.click(button);
  await release.sent;
  await guest.click('[data-page="multiplayer"]');
  await guest.click("#leave-room:enabled");
  await guest.waitForSelector("#create-room:enabled");
  await lamps(host, "READY,WAITING");
  return release;
}
const sign = ["rock-paper-scissors", "[data-rps-choice]:enabled", '[data-rps-choice="rock"]'];
const shot = ["original-quick-draw", '.duel[data-phase="draw"]', "#shot-button"];

for (const [name, round] of [["sign", sign], ["shot", shot]]) {
  test(`a late ${name} of the host leaves the empty seat as it is`, async () => {
    const release = await actWhileGuestLeaves(...round);
    release();
    await host.waitForTimeout(800);
    assert.equal(town.room().guest_id, null);
    assert.equal(town.room().round_state.guestReady, false);
    assert.equal(town.room().round_state.round.hostAction, undefined);
    await lamps(host, "READY,WAITING");
    await message(host, "Your rival left the room. Share the code again");
    assert.deepEqual(town.errors, []);
  });
}

test("a late sign does not count against the guest who has taken the seat again", async () => {
  const release = await actWhileGuestLeaves(...sign);
  await join();
  release();
  await host.waitForTimeout(800);
  assert.equal(town.room().round_state.guestReady, false);
  assert.equal(town.room().round_state.round.over, true);
  await lamps(guest, "READY,WAITING");
  await guest.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector("[data-rps-choice]:enabled", { timeout: 9000 });
  const { seriesHostWins, seriesGuestWins, seriesRound } = town.room().round_state.round;
  assert.deepEqual([seriesHostWins, seriesGuestWins, seriesRound], [0, 0, 1]);
  assert.deepEqual(town.errors, []);
});
