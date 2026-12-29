// The answer to the own change is still on its way while the page misses updates, because the channel is
// interrupted or another page is open. The page reads the room afterwards, and either can be the newer one.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function openRoom(options) {
  host = await town.openPlayer(ids.host, options);
  guest = await town.openPlayer(ids.guest, options);
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => !["OPEN SEAT", "GUEST CONNECTED"].includes(document.querySelectorAll(".slots b")[1]?.textContent));
}
// The page needs a second or two to connect again.
const patience = { timeout: 9000 };
const lampsNow = player => player.evaluate(() => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join());
const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, patience);
const settle = () => host.waitForTimeout(700);

// Both change the room while the host hears nothing: first the host, whose answer waits, then the guest.
async function changeBoth() {
  const release = town.holdAnswer(ids.host);
  const restore = town.cutLine(ids.host);
  await host.click("#ready-room");
  await release.ready;
  await guest.click("#ready-room");
  return { release, restore };
}

test("the guest is not ready again when he took that back before the host's answer came", async () => {
  await openRoom();
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  const { release, restore } = await changeBoth();
  await guest.waitForSelector("#ready-room:enabled");
  assert.equal(town.room().round_state.guestReady, false);
  restore();
  await lamps(host, "READY,WAITING");
  release();
  await host.waitForSelector("#ready-room:enabled");
  await settle();
  assert.equal(await lampsNow(host), "READY,WAITING");
  assert.doesNotMatch(await host.locator(".lobby-message").innerText(), /not ready any more/);
  assert.deepEqual(town.errors, []);
});

test("the round begins when the answer to the host's READY UP comes after the guest's", async () => {
  // The direct connection never comes about, so the host waits a moment for it before dealing.
  await openRoom({ direct: true, unreachable: true });
  const { release, restore } = await changeBoth();
  restore();
  await lamps(host, "READY,READY");
  release();
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", patience);
  assert.deepEqual(town.errors, []);
});

test("the own change stays when the page has read the room just before it", async () => {
  await openRoom();
  const restore = town.cutLine(ids.host);
  await guest.click("#ready-room");
  await lamps(guest, "WAITING,READY");
  const write = town.holdWrite(ids.host);
  await host.click("#ready-room");
  await write.sent;
  const listen = town.holdListening(ids.host);
  restore();
  await listen.joined;
  await lamps(host, "WAITING,READY");
  // The change arrives now, but the page does not hear of it, it only gets the answer.
  write();
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", patience);
  listen();
  assert.deepEqual(town.errors, []);
});

test("the guest is not ready again when he took that back while the host was on another page", async () => {
  await openRoom();
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  // Leaving the page ends the channel before the update about the own change has come.
  town.holdUpdates(ids.host);
  const release = town.holdAnswer(ids.host);
  await host.click("#ready-room");
  await release.ready;
  await host.click('nav [data-page="home"]');
  await lamps(guest, "READY,READY");
  await guest.click("#ready-room:enabled");
  await lamps(guest, "READY,WAITING");
  await host.click('nav [data-page="multiplayer"]');
  await lamps(host, "READY,WAITING");
  release();
  await host.waitForSelector("#ready-room:enabled");
  await settle();
  assert.equal(await lampsNow(host), "READY,WAITING");
  assert.doesNotMatch(await host.locator(".lobby-message").innerText(), /not ready any more/);
  assert.deepEqual(town.errors, []);
});
