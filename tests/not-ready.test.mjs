// NOT READY takes a player out of the next round. It must not end the one that is being played.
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
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const sign = (player, name) => player.click(`[data-rps-choice="${name}"]:enabled`, { timeout: 9000 });
async function toLobby(player) {
  await player.click('nav [data-page="multiplayer"]');
  await player.waitForSelector("#leave-room:enabled");
}
async function finish() {
  await sign(host, "rock");
  await sign(guest, "paper");
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
}

for (const name of ["host", "guest"]) {
  test(`the lobby offers the ${name} no NOT READY while the round is on, and they finish it`, async () => {
    const player = name === "host" ? host : guest;
    const { id } = town.room().round_state.round;
    await toLobby(player);
    // What a player would do who finds the button.
    const button = player.locator("#ready-room");
    const offered = await button.count();
    if (offered) { await button.click(); await player.waitForTimeout(800); }
    assert.equal(town.room().status, "playing");
    assert.equal(town.room().round_state.round.id, id);
    assert.equal(offered, 0);
    await player.click("#back-to-duel:enabled");
    await finish();
  });
}

test("NOT READY pressed after a round does not end the next one", async () => {
  await finish();
  const { id } = town.room().round_state.round;
  await toLobby(guest);
  const release = town.holdWrite(ids.guest);
  await guest.click("#ready-room:enabled");
  await release.sent;
  await host.click("#next-round");
  await host.waitForFunction(() => !document.querySelector(".result-panel"), undefined, { timeout: 6000 });
  release();
  await guest.waitForTimeout(800);
  assert.equal(town.room().status, "playing");
  assert.notEqual(town.room().round_state.round.id, id);
  await finish();
});

test("after a round NOT READY still works, and READY UP begins the next one", async () => {
  await finish();
  const { id } = town.room().round_state.round;
  await toLobby(guest);
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1]?.textContent === "WAITING", undefined, { timeout: 4000 });
  await guest.click("#ready-room:text-is('READY UP'):enabled");
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
  assert.notEqual(town.room().round_state.round.id, id);
  await finish();
});
