// The clocks of the two players differ. The guest's page has measured by how much, and it still has to know that
// when it was loaded again or while a new direct connection is on its way, or a running round looks over to him.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame({ relay: true }); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

async function meet(mode, clockAhead, options, compared = true) {
  host = await town.openPlayer(ids.host, { direct: true });
  guest = await town.openPlayer(ids.guest, { direct: true, clockAhead, ...options });
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
  // The pages need a moment to compare their clocks.
  if (compared) await host.waitForTimeout(options?.relayDelay ? options.relayDelay + 1500 : 1500);
}
async function begin(...values) {
  await meet(...values);
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
}
// connected: whether the direct connection, and with it the measurement, comes back as well.
async function reload(player, connected) {
  if (!connected) await player.addInitScript(() => { delete window.RTCPeerConnection; });
  await player.reload();
  await player.click('[data-page="multiplayer"]');
}
const shared = () => town.room().round_state.round;
const bottles = player => player.locator("[data-bottle-id]").evaluateAll(all => all.map(bottle => bottle.dataset.bottleId).join());
const seconds = async player => Number.parseInt(await player.locator(".bottle-stats b").first().innerText(), 10);
async function sameBottles() {
  // The six bottles change every 1.5 seconds, so look in the middle of that time.
  const since = Date.now() - Date.parse(shared().startAt);
  await host.waitForTimeout(1500 - since % 1500 + 600);
  const [first, second] = await Promise.all([bottles(host), bottles(guest)]);
  assert.notEqual(first, "");
  assert.equal(second, first);
  const [left, right] = await Promise.all([seconds(host), seconds(guest)]);
  assert.ok(Math.abs(left - right) <= 1, `${left} and ${right} seconds left`);
}

for (const connected of [true, false]) {
  const how = connected ? "" : ", without a new direct connection";

  test(`Rock Paper Scissors: the guest still chooses for himself after loading the page again${how}`, async () => {
    await begin("rock-paper-scissors", 12000);
    await guest.waitForSelector("[data-rps-choice]:enabled", { timeout: 9000 });
    await reload(guest, connected);
    await guest.waitForSelector(".rps-game");
    await guest.waitForTimeout(700);
    assert.equal(shared().guestAction, undefined);
    await guest.click('[data-rps-choice="paper"]:enabled', { timeout: 3000 });
    await host.waitForSelector(".rps-game h1:text-is('ROUND LOST')", { timeout: 12000 });
    assert.equal(shared().guestAction.choice, "paper");
    assert.deepEqual(town.errors, []);
  });

  test(`Bottle Shot is not over for the guest who loads the page again${how}`, async () => {
    await begin("bottle-shot", 40000);
    await guest.waitForSelector("[data-bottle-id]", { timeout: 9000 });
    await reload(guest, connected);
    await guest.waitForSelector(".bottle-game");
    await guest.waitForTimeout(700);
    assert.equal(shared().guestAction, undefined);
    await sameBottles();
    assert.deepEqual(town.errors, []);
  });
}

for (const guestAhead of [6000, -4000]) test(`Bottle Shot shows both the same bottles after the guest has loaded the page again, his clock ${guestAhead} ms ahead`, async () => {
  await begin("bottle-shot", guestAhead);
  await guest.waitForSelector("[data-bottle-id]", { timeout: 9000 });
  await host.waitForTimeout(3000);
  await reload(guest, false);
  await guest.waitForSelector(".bottle-game");
  await sameBottles();
  assert.deepEqual(town.errors, []);
});

test("Bottle Shot goes on for the guest while the host, who has loaded his page again, connects anew", async () => {
  // It takes the guest a while to get the credentials for the TURN server.
  await begin("bottle-shot", 40000, { relayDelay: 1500 });
  await guest.waitForSelector("[data-bottle-id]", { timeout: 9000 });
  await reload(host, true);
  await host.waitForSelector("[data-bottle-id]");
  await host.waitForTimeout(1000);
  assert.equal(shared().guestAction, undefined);
  await sameBottles();
  assert.deepEqual(town.errors, []);
});

test("the difference to one host does not count for the next", async () => {
  await meet("rock-paper-scissors", 12000);
  await guest.click("#leave-room:enabled");
  await guest.waitForSelector("#quick-game:enabled");
  await host.context().close();
  // This one's clock is as far ahead as the guest's, and there is no direct connection to measure it.
  host = await town.openPlayer(ids.third, { clockAhead: 12000 });
  for (const player of [host, guest]) {
    await player.selectOption("#quick-match-mode", "rock-paper-scissors");
    await player.click("#quick-game:enabled");
  }
  for (const player of [host, guest]) await player.click("#ready-room:enabled");
  const moments = await Promise.all([host, guest].map(player => player.waitForSelector("[data-rps-choice]:enabled", { timeout: 12000 }).then(() => Date.now())));
  assert.ok(Math.abs(moments[0] - moments[1]) < 700, `guest ${moments[1] - moments[0]} ms after the host`);
  assert.deepEqual(town.errors, []);
});

// The clocks can also be compared only after the round was dealt. Then the bell moves to its right moment.
const opens = {
  "original-quick-draw": '.duel[data-phase="draw"]',
  "trail-trace": "#trail-canvas:not([data-disabled])",
  "bottle-shot": "[data-bottle-id]",
  "rock-paper-scissors": "[data-rps-choice]:enabled",
};
for (const [mode, selector] of Object.entries(opens)) test(`${mode} opens for both at once although the clocks are compared after the deal`, async () => {
  await meet(mode, -4000, { relayDelay: 3500, unanswered: true }, false);
  await guest.click("#ready-room:enabled");
  await host.click("#ready-room:enabled");
  await guest.waitForSelector(mode === "bottle-shot" ? ".bottle-game" : mode === "rock-paper-scissors" ? ".rps-game" : ".duel, .trace-game", { timeout: 6000 });
  assert.equal(await guest.evaluate(() => sessionStorage.getItem("high-noon-host-clock")), null, "not compared yet");
  const moments = await Promise.all([host, guest].map(player => player.waitForSelector(selector, { timeout: 15000 }).then(() => Date.now())));
  assert.ok(Math.abs(moments[0] - moments[1]) < 700, `guest ${moments[1] - moments[0]} ms after the host`);
  // Nobody chooses, so both hands fall to Rock after seven seconds.
  if (mode === "rock-paper-scissors") await host.waitForSelector(".rps-game h1:text-is('TIE')", { timeout: 8500 });
  assert.deepEqual(town.errors, []);
});
