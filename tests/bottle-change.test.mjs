// The six bottles change every 1.5 seconds. The page shows the new ones at that moment, so nobody shoots at bottles
// that are gone already, and a bottle that was there when the mouse went down counts.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); host = guest = undefined; });
afterEach(async () => {
  for (const player of [host, guest]) await player?.context().close();
  assert.deepEqual(town.errors, []);
});

const score = async player => Number.parseInt(await player.locator(".bottle-stats b").nth(1).innerText(), 10);

// Against Ash, with a clock that only moves when the test says so.
async function playAsh() {
  host = await (await game.browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await host.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await host.goto(game.url);
  await host.clock.pauseAt(new Date("2026-01-01T13:00:00Z"));
  await host.click('nav [data-page="mode-select"]');
  await host.click('[data-mode="bottle-shot"]');
  await host.click("#start-ai-duel");
  await host.click("#shot-button");
}
const wave = player => player.evaluate(() => Math.floor(Number(document.querySelector("[data-bottle-id]").dataset.bottleId) / 6));

for (const late of [1, 100, 200, 249]) test(`the bottles change on time although the page was busy ${late} ms before`, async () => {
  await playAsh();
  // Everything that was due meanwhile runs once at the end of it, as after a moment without time for the page.
  await host.clock.fastForward(250 + late);
  await host.clock.runFor(1500 - 250 - late - 1);
  assert.equal(await wave(host), 0);
  await host.clock.runFor(2);
  assert.equal(await wave(host), 1);
  await host.locator("[data-bottle-id]").first().click();
  assert.equal(Math.abs(await score(host)), 10);
  // And the ones after that.
  for (let next = 2; next < 20; next++) {
    await host.clock.runFor(1500);
    assert.equal(await wave(host), next);
  }
  await host.clock.runFor(1500);
  await host.waitForSelector(".result-panel");
});

for (const kind of ["green", "red"]) test(`a ${kind} bottle counts when the bottles change while the mouse button is down`, async () => {
  await playAsh();
  await host.clock.runFor(1450);
  await host.hover(`.bottle-${kind}`);
  await host.mouse.down();
  await host.clock.runFor(100);
  await host.mouse.up();
  assert.equal(await score(host), kind === "green" ? 10 : -10);
  assert.equal(await wave(host), 1);
  assert.equal(await host.locator("[data-bottle-id]").count(), 6);
});

test("a bottle that was gone before the mouse went down does not count", async () => {
  await playAsh();
  await host.clock.runFor(1400);
  // The page gets no time for the change.
  await host.clock.setFixedTime(new Date("2026-01-01T13:00:01.600Z"));
  assert.equal(await wave(host), 0);
  await host.locator(".bottle-green").first().click();
  assert.equal(await score(host), 0);
});

test("the bottles change on time in a room too", async () => {
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", "bottle-shot");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
  await guest.waitForSelector("[data-bottle-id]", { timeout: 12000 });
  const startAt = Date.parse(town.room().round_state.round.startAt);
  // From the lobby and back to the duel 100 ms after a change: the page looks at the clock from then on.
  await guest.click('nav [data-page="multiplayer"]');
  await guest.waitForSelector("#back-to-duel:enabled");
  const shot = await guest.evaluate(startAt => new Promise(resolve => {
    const inWave = () => (Date.now() - startAt) % 1500;
    setTimeout(() => {
      document.querySelector("#back-to-duel").click();
      setTimeout(() => {
        const points = () => Number(document.querySelectorAll(".bottle-stats b")[1].textContent);
        const before = points();
        document.querySelector("[data-bottle-id]").click();
        resolve({ points: Math.abs(points() - before), after: inWave() });
      }, 1500 - inWave() + 40);
    }, 1500 - inWave() + 100);
  }), startAt);
  assert.deepEqual(shot.points, 10, `${shot.after} ms after the change`);
});
