// The direct connection between the two browsers of a room, and the clock difference
// they measure over it.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;
const guestAhead = 6000;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host, { direct: true });
  guest = await town.openPlayer(ids.guest, { direct: true, clockAhead: guestAhead });
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await join();
});
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function join() {
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
}
// The badge is only redrawn with the page, and READY UP does that on both.
async function connected() {
  await guest.waitForTimeout(1500);
  await host.click("#ready-room");
  for (const player of [host, guest]) {
    await player.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
    assert.equal(await player.locator(".connection-badge").innerText(), "PEER LINK CONNECTED");
  }
  assert.deepEqual(town.errors, []);
}

test("a guest who joins with the code gets a direct connection", connected);

test("a guest who leaves and comes back gets one again", async () => {
  await guest.waitForTimeout(1000);
  await guest.click("#leave-room");
  await guest.waitForSelector("#join-room:enabled");
  await join();
  await connected();
});

test("Quick Draw signals to both at once although their clocks differ", async () => {
  await connected();
  await guest.click("#ready-room");
  const signal = player => player.waitForSelector('.duel[data-phase="draw"]', { timeout: 20000 }).then(() => Date.now());
  const [first, second] = await Promise.all([signal(host), signal(guest)]);
  assert.ok(Math.abs(first - second) < 700, `guest ${second - first} ms after the host`);
});
