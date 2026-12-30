// The clocks of the two players differ, and the direct connection that compares them comes late or not at all. The guest
// asks for the host's clock over the Realtime channel then, so nothing opens or ends for him before its time.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame({ relay: true }); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const shared = () => town.room().round_state.round;

async function begin(mode, options) {
  host = await town.openPlayer(ids.host, { direct: options.direct });
  guest = await town.openPlayer(ids.guest, options);
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
}
async function together(selector) {
  const moments = await Promise.all([host, guest].map(player => player.waitForSelector(selector, { timeout: 15000 }).then(() => Date.now())));
  assert.ok(Math.abs(moments[0] - moments[1]) < 700, `guest ${moments[1] - moments[0]} ms after the host`);
}

const opens = {
  "original-quick-draw": '.duel[data-phase="draw"]',
  "trail-trace": "#trail-canvas:not([data-disabled])",
  "bottle-shot": "[data-bottle-id]",
  "rock-paper-scissors": "[data-rps-choice]:enabled",
};
// Without a direct connection, or with one that comes long after the bell.
for (const options of [{ direct: false }, { direct: true, relayDelay: 30000 }]) for (const [mode, selector] of Object.entries(opens)) {
  test(`${mode} opens for both at once, the guest's clock 40 s ahead, direct connection ${options.direct ? "late" : "missing"}`, async () => {
    await begin(mode, { ...options, clockAhead: 40000 });
    await together(selector);
    assert.equal(shared().guestAction, undefined);
    if (mode === "bottle-shot") {
      const bottles = player => player.locator("[data-bottle-id]").evaluateAll(all => all.map(bottle => bottle.dataset.bottleId).join());
      await host.waitForTimeout(600);
      assert.equal(await bottles(guest), await bottles(host));
    }
    assert.deepEqual(town.errors, []);
  });
}

test("a guest whose clock is behind hears the bell with the host, without a direct connection", async () => {
  await begin("rock-paper-scissors", { direct: false, clockAhead: -4000 });
  await together(opens["rock-paper-scissors"]);
  await host.waitForSelector(".rps-game h1:text-is('TIE')", { timeout: 8500 });
  assert.deepEqual(town.errors, []);
});

for (const mode of ["bottle-shot", "rock-paper-scissors"]) test(`${mode}: nothing is sent for a guest who comes back in a new tab before the clocks are compared`, async () => {
  await begin(mode, { direct: false, clockAhead: 40000 });
  await together(opens[mode]);
  await guest.context().close();
  // The new tab has never heard of the difference, and the round looks over on its clock.
  guest = await town.openPlayer(ids.guest, { clockAhead: 40000 });
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector(opens[mode], { timeout: 3000 });
  assert.equal(shared().guestAction, undefined);
  assert.deepEqual(town.errors, []);
});

test("a guest who gets no answer about the host's clock still sends his sign when the time is up", async () => {
  await begin("rock-paper-scissors", { direct: false, unanswered: true });
  await together(opens["rock-paper-scissors"]);
  await guest.waitForSelector(".rps-game h1:text-is('TIE')", { timeout: 9000 });
  assert.equal(shared().guestAction.choice, "rock");
  assert.deepEqual(town.errors, []);
});
