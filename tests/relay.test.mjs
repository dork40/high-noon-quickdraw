// The direct connection while a player still waits for the TURN credentials.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame({ relay: true }); });
after(async () => { await game?.stop(); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

// The host can't reach the guest first, so the guest needs the addresses the host has sent.
for (const relayDelay of [undefined, 0, 1500]) test(`the guest uses the host's addresses ${relayDelay === undefined ? "without a relay" : `when the credentials take ${relayDelay} ms`}`, async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host, { direct: true });
  guest = await town.openPlayer(ids.guest, { direct: true, relayDelay, unreachable: true });
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await guest.waitForTimeout((relayDelay ?? 0) + 2000);
  // The badge is only redrawn with the page, and READY UP does that on both.
  await host.click("#ready-room");
  for (const player of [host, guest]) {
    await player.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
    assert.equal(await player.locator(".connection-badge").innerText(), "PEER LINK CONNECTED");
  }
  assert.equal(await guest.locator(".authority-badge").innerText(), relayDelay === undefined ? "TURN OFF: AUTH TICKET REQUIRED" : "TURN: RELAY CREDENTIALS READY");
  assert.deepEqual(town.errors, []);
});
