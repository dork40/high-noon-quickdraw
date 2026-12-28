// Two pages whose clocks differ play live rounds. They measure the difference over
// the direct connection, so a round has to start and end at the same moment for both.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

const quickDraw = 0, trailTrace = 2, bottleShot = 3, rockPaperScissors = 4;
async function startRoom(mode, guestAhead, seriesTest = quickDraw) {
  town = createTown(game);
  host = await town.openPlayer(ids.host, { direct: true });
  guest = await town.openPlayer(ids.guest, { direct: true, clockAhead: guestAhead });
  await deal(seriesTest);
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await host.click("#ready-room");
  await guest.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
  // The badge is only redrawn with the page, so give the connection its moment.
  await guest.waitForTimeout(1500);
  await guest.click("#ready-room");
}
async function deal(seriesTest) {
  for (const player of [host, guest]) await player.evaluate(value => { window.nextTest = value; }, seriesTest);
}
// The real moment at which something appears on a page.
const moment = (player, selector, timeout = 15000) => player.waitForSelector(selector, { timeout }).then(() => Date.now());
async function together(selector, timeout) {
  const [first, second] = await Promise.all([moment(host, selector, timeout), moment(guest, selector, timeout)]);
  assert.ok(Math.abs(first - second) < 700, `${selector}: guest ${second - first} ms after the host`);
  return first;
}

for (const guestAhead of [12000, -4000]) test(`Rock Paper Scissors opens for both at once, guest clock ${guestAhead} ms ahead`, async () => {
  await startRoom("rock-paper-scissors", guestAhead);
  const opened = await together("[data-rps-choice]:enabled");
  for (const player of [host, guest]) assert.match(await player.locator(".rps-game .waiting-note").innerText(), /: [67] SEC/);
  // Nobody chooses: both hands fall to Rock when the seven seconds are over.
  const closed = await together(".rps-game h1:text-is('TIE')");
  assert.ok(Math.abs(closed - opened - 7000) < 1200, `open for ${closed - opened} ms`);
  assert.deepEqual(town.errors, []);
});

for (const guestAhead of [6000, -4000]) test(`Bottle Shot runs thirty seconds for both, guest clock ${guestAhead} ms ahead`, async () => {
  await startRoom("bottle-shot", guestAhead);
  const opened = await together("[data-bottle-id]");
  const bottles = player => player.locator("[data-bottle-id]").evaluateAll(all => all.map(bottle => bottle.dataset.bottleId).join());
  await host.waitForTimeout(600);
  assert.equal(await bottles(guest), await bottles(host));
  await guest.click(".bottle-green, .bottle-blue");
  assert.equal(await guest.locator(".bottle-stats span").nth(1).innerText(), "10 SCORE");
  const closed = await together("#result-return", 40000);
  assert.ok(Math.abs(closed - opened - 30000) < 1500, `ran for ${closed - opened} ms`);
  assert.equal(await guest.locator(".bottle-game h1").innerText(), "YOU WIN");
  assert.equal(await host.locator(".bottle-game h1").innerText(), "YOU LOSE");
  assert.deepEqual(town.errors, []);
});

for (const guestAhead of [8000, -8000]) test(`a series round dealt by the guest opens on time, guest clock ${guestAhead} ms ahead`, async () => {
  await startRoom("showdown-series", guestAhead);
  await host.waitForSelector("#shot-button");
  await deal(rockPaperScissors);
  await host.click("#shot-button");
  await guest.waitForSelector("#next-round");
  const dealt = Date.now();
  await guest.click("#next-round");
  const opened = await together("[data-rps-choice]:enabled", 20000);
  assert.ok(opened - dealt > 2500 && opened - dealt < 5500, `opened after ${opened - dealt} ms`);
});

test("Trail Trace opens for both at once", async () => {
  await startRoom("trail-trace", -4000);
  await together("#trail-canvas:not([data-disabled])");
});

test("Trail Trace opens although a clock is set back a little during the wait", async () => {
  await startRoom("trail-trace", 0);
  for (const player of [host, guest]) await player.waitForSelector("#trail-canvas[data-disabled]");
  await guest.evaluate(() => { const now = Date.now; Date.now = () => now() - 300; });
  await together("#trail-canvas:not([data-disabled])");
});

// This one had the correction all along: it shows that the pages here do measure it.
test("Quick Draw signals to both at once", async () => {
  await startRoom("original-quick-draw", 6000);
  await together('.duel[data-phase="draw"]');
});
