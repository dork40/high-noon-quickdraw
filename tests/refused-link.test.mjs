// A browser sometimes refuses a step of the handshake for the direct connection. The pages try again then, a few
// times, and otherwise the game goes on over the database.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host, { direct: true });
  guest = await town.openPlayer(ids.guest, { direct: true });
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

// Refuses this step the next few times, in the words of the browser on the build server.
const refuse = (player, step, times) => player.evaluate(({ step, times }) => {
  window.refused = 0;
  const own = RTCPeerConnection.prototype[step];
  RTCPeerConnection.prototype[step] = function (...values) {
    if (window.refused >= times) return own.apply(this, values);
    window.refused++;
    return Promise.reject(new DOMException("Fingerprint provided but no identity available.", "OperationError"));
  };
}, { step, times });
const refusals = player => player.evaluate(() => window.refused);

async function meet() {
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
}
// The badge is only redrawn with the page, and READY UP does that on both.
async function badges() {
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
  return Promise.all([host, guest].map(player => player.locator(".connection-badge").innerText()));
}

for (const [who, step] of [["host", "setLocalDescription"], ["host", "setRemoteDescription"], ["guest", "setLocalDescription"], ["guest", "setRemoteDescription"]]) test(`the direct connection comes about when the ${who}'s browser refuses ${step} once`, async () => {
  const player = who === "host" ? host : guest;
  await refuse(player, step, 1);
  await meet();
  await guest.waitForTimeout(3000);
  assert.equal(await refusals(player), 1);
  assert.deepEqual(await badges(), ["PEER LINK CONNECTED", "PEER LINK CONNECTED"]);
  assert.deepEqual(town.errors, []);
});

for (const who of ["host", "guest"]) test(`the round is played over the database when the ${who}'s browser always refuses`, async () => {
  const player = who === "host" ? host : guest;
  await refuse(player, "setLocalDescription", Infinity);
  await meet();
  await guest.waitForTimeout(4000);
  const tried = await refusals(player);
  assert.ok(tried > 1 && tried < 8, `${tried} attempts`);
  // Nothing goes on trying by itself.
  await guest.waitForTimeout(2000);
  assert.equal(await refusals(player), tried);
  for (const each of [guest, host]) await each.click("#ready-room:enabled");
  await host.click('[data-rps-choice="paper"]:enabled', { timeout: 9000 });
  await guest.click('[data-rps-choice="scissors"]:enabled');
  await guest.waitForSelector(".rps-game h1:text-is('ROUND WON')", { timeout: 4000 });
  assert.deepEqual(town.errors, []);
});
