// An update over the channel is still on its way while the page already has a newer room, because it has
// read the room or got the answer to its own change. The late update must not bring the older room back.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function hostRoom() {
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
}
async function joinRoom() {
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
}
async function openRoom() {
  await hostRoom();
  await joinRoom();
  await host.waitForFunction(() => !["OPEN SEAT", "GUEST CONNECTED"].includes(document.querySelectorAll(".slots b")[1]?.textContent));
}
const patience = { timeout: 9000 };
const lampsNow = player => player.evaluate(() => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join());
const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, patience);
const settle = () => host.waitForTimeout(700);

// The host comes back to the lobby. While his page asks for the room, the guest joins and is ready, and
// the page hears about that only later.
async function guestJoinsMeanwhile() {
  await host.click('nav [data-page="home"]');
  const listen = town.holdListening(ids.host);
  await host.click('nav [data-page="multiplayer"]');
  await listen.joined;
  await settle();
  const read = town.holdRead(ids.host);
  const updates = town.holdUpdates(ids.host);
  listen();
  await read.sent;
  await joinRoom();
  await guest.click("#ready-room");
  await lamps(guest, `${town.room().round_state.hostReady ? "READY" : "WAITING"},READY`);
  return { read, updates };
}

test("the guest stays ready when the update about his arrival comes after the page has read the room", async () => {
  await hostRoom();
  const { read, updates } = await guestJoinsMeanwhile();
  read();
  await lamps(host, "WAITING,READY");
  updates(1);
  await settle();
  assert.equal(await lampsNow(host), "WAITING,READY");
  updates();
  await settle();
  assert.equal(await lampsNow(host), "WAITING,READY");
  // From here on the updates count at once again.
  await guest.click("#ready-room:enabled");
  await lamps(host, "WAITING,WAITING");
  assert.deepEqual(town.errors, []);
});

test("the round begins although the update about the guest's arrival comes late", async () => {
  await hostRoom();
  await host.click("#ready-room");
  await lamps(host, "READY,WAITING");
  await host.waitForSelector("#ready-room:enabled");
  const { read, updates } = await guestJoinsMeanwhile();
  // Before dealing the page asks who the player is. The late update comes in that moment.
  let answer;
  const wait = new Promise(resolve => { answer = resolve; });
  await host.route("**/auth/v1/user", async route => { await wait; await route.fallback(); });
  read();
  await lamps(host, "READY,READY");
  updates(1);
  await settle();
  answer();
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", patience);
  updates();
  await settle();
  assert.equal(await host.locator(".rps-game").count(), 1);
  assert.deepEqual(town.errors, []);
});

test("the guest is not ready again when the update about it comes after the answer to the host's READY UP", async () => {
  await openRoom();
  const updates = town.holdUpdates(ids.host);
  await guest.click("#ready-room");
  await lamps(guest, "WAITING,READY");
  await guest.click("#ready-room:enabled");
  await lamps(guest, "WAITING,WAITING");
  await host.click("#ready-room");
  await lamps(host, "READY,WAITING");
  await host.waitForSelector("#ready-room:enabled");
  updates(1);
  await settle();
  assert.equal(await lampsNow(host), "READY,WAITING");
  updates();
  await settle();
  assert.equal(await lampsNow(host), "READY,WAITING");
  assert.deepEqual(town.errors, []);
});

test("an update that is newer than the room the page has read counts", async () => {
  await openRoom();
  // The channel never brings this change, the page has it from its own look.
  const restore = town.cutLine(ids.host);
  await guest.click("#ready-room");
  await lamps(guest, "WAITING,READY");
  restore();
  await lamps(host, "WAITING,READY");
  await settle();
  await guest.click("#ready-room:enabled");
  await lamps(host, "WAITING,WAITING");
  await guest.click("#ready-room:enabled");
  await lamps(host, "WAITING,READY");
  assert.deepEqual(town.errors, []);
});
