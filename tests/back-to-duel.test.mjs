// A player opens the lobby while a round is being played. BACK TO THE DUEL brings him into the round again.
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
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const sign = (player, name) => player.click(`[data-rps-choice="${name}"]:enabled`, { timeout: 9000 });
const back = player => player.click("#back-to-duel:enabled", { timeout: 3000 });
const played = player => player.evaluate(() => JSON.parse(localStorage.getItem("high-noon-stats") ?? '{"wins":0,"losses":0}'));
const message = player => player.locator(".lobby-message").innerText();
async function toLobby(player) {
  await player.click('nav [data-page="multiplayer"]');
  await player.waitForSelector("#leave-room:enabled");
}
async function sitDown(mode) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
}
async function begin(mode) {
  await sitDown(mode);
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForFunction(() => !document.querySelector(".lobby"));
}
// How long ago the bell has rung, for both players.
const sinceBell = () => Date.now() - Date.parse(town.room().round_state.round.startAt);

for (const name of ["host", "guest"]) {
  test(`the ${name} goes back and finishes the round`, async () => {
    const [player, rival] = name === "guest" ? [guest, host] : [host, guest];
    await begin("rock-paper-scissors");
    await toLobby(player);
    assert.match(await message(player), /^The duel is still on\./);
    await back(player);
    await sign(player, "paper");
    await sign(rival, "rock");
    for (const each of [host, guest]) await each.waitForSelector(".result-panel", { timeout: 6000 });
    assert.equal(town.room().round_state.round.winner, name);
    assert.deepEqual(town.errors, []);
  });
}

test("the bell still rings for a player who is back in time", async () => {
  await begin("original-quick-draw");
  await toLobby(guest);
  await back(guest);
  await guest.waitForSelector('.duel[data-phase="waiting"]');
  await guest.waitForSelector('.duel[data-phase="draw"]', { timeout: 12000 });
  await guest.click("#shot-button:enabled");
  await guest.waitForSelector(".result-panel", { timeout: 6000 });
  const { winner, guestAction } = town.room().round_state.round;
  assert.equal(winner, "guest");
  assert.equal(guestAction.falseStart, undefined);
  assert.deepEqual(town.errors, []);
});

test("the time in the lobby counts when the bell has rung meanwhile", async () => {
  await begin("original-quick-draw");
  await toLobby(guest);
  await guest.waitForTimeout(Math.max(0, -sinceBell()) + 1500);
  await back(guest);
  await guest.waitForSelector('.duel[data-phase="draw"]');
  await guest.click("#shot-button:enabled");
  await guest.waitForSelector(".result-panel", { timeout: 6000 });
  const { guestAction } = town.room().round_state.round;
  assert.equal(guestAction.falseStart, undefined);
  assert.ok(guestAction.reactionMs >= 1500, `${guestAction.reactionMs} ms`);
  assert.deepEqual(town.errors, []);
});

test("the bottles that were hit before still count", async () => {
  await begin("bottle-shot");
  await guest.click(".bottle-green, .bottle-blue", { timeout: 9000 });
  const score = () => guest.locator(".bottle-stats span:nth-child(2) b").innerText();
  assert.equal(await score(), "10");
  await toLobby(guest);
  await back(guest);
  await guest.waitForSelector(".bottle");
  assert.equal(await score(), "10");
  assert.deepEqual(town.errors, []);
});

test("the host goes back to a round that is over and deals the next one", async () => {
  await begin("rock-paper-scissors");
  await sign(host, "rock");
  await sign(guest, "scissors");
  await host.waitForSelector(".result-panel", { timeout: 6000 });
  const { id } = town.room().round_state.round;
  await toLobby(host);
  assert.match(await message(host), /^The round is over\./);
  await back(host);
  await host.waitForSelector(".result-panel");
  assert.deepEqual(await played(host).then(({ wins, losses }) => [wins, losses]), [1, 0]);
  await host.click("#next-round");
  await host.waitForFunction(() => !document.querySelector(".result-panel"), undefined, { timeout: 6000 });
  assert.notEqual(town.room().round_state.round.id, id);
  assert.deepEqual(town.errors, []);
});

test("there is no way back without a round", async () => {
  await sitDown("rock-paper-scissors");
  assert.equal(await guest.locator("#back-to-duel").count(), 0);
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room:enabled");
  await guest.waitForFunction(() => !document.querySelector(".lobby"));
  await toLobby(guest);
  await guest.waitForSelector("#back-to-duel");
  await host.click('nav [data-page="multiplayer"]');
  await host.click("#leave-room:enabled");
  await guest.waitForSelector("#create-room:enabled");
  assert.equal(await guest.locator("#back-to-duel").count(), 0);
  assert.deepEqual(town.errors, []);
});

test("the buttons fit on a phone", async () => {
  await begin("rock-paper-scissors");
  // All three buttons are there when the round is over.
  await sign(host, "rock");
  await sign(guest, "scissors");
  await guest.waitForSelector(".result-panel", { timeout: 6000 });
  await guest.setViewportSize({ width: 360, height: 740 });
  await toLobby(guest);
  await guest.waitForSelector("#back-to-duel");
  const boxes = await guest.locator(".lobby-controls button").evaluateAll(buttons => buttons.map(button => { const { left, right, top, bottom } = button.getBoundingClientRect(); return { left, right, top, bottom, cut: button.scrollWidth > button.clientWidth }; }));
  assert.equal(boxes.length, 3);
  for (const [index, box] of boxes.entries()) {
    assert.ok(box.left >= 0 && box.right <= 360 && !box.cut, JSON.stringify(boxes));
    for (const other of boxes.slice(index + 1)) assert.ok(box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top, JSON.stringify(boxes));
  }
});
