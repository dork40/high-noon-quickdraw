// A player in a room with a live round chooses PLAY and a duel against Ash. He gets that duel, and the round in the
// room waits for him behind BACK TO THE DUEL.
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

const shared = () => town.room().round_state.round;
const text = player => player.locator("#app").innerText();
const sign = (player, name) => player.click(`[data-rps-choice="${name}"]:enabled`, { timeout: 9000 });
async function sitDown(mode) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
}
async function begin(mode) {
  await sitDown(mode);
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForFunction(() => !document.querySelector(".lobby"));
}
async function playAsh(player, mode) {
  await player.click('nav [data-page="mode-select"]');
  await player.click(`[data-mode="${mode}"]`);
  await player.click('[data-ai-difficulty="easy"]');
  await player.click("#start-ai-duel");
}

for (const name of ["host", "guest"]) {
  test(`the ${name} plays a round against Ash and is back in time for the bell`, async () => {
    await begin("original-quick-draw");
    const player = name === "host" ? host : guest;
    await playAsh(player, "rock-paper-scissors");
    await player.click("#shot-button:text('START MATCH')", { timeout: 3000 });
    await sign(player, "paper");
    await player.waitForSelector("#result-rematch");
    assert.doesNotMatch(await text(player), /LIVE|ROOM ABC234/);
    // Nothing of it goes to the room.
    assert.equal(shared()[`${name}Action`], undefined);
    await player.click('nav [data-page="multiplayer"]');
    await player.click("#back-to-duel:enabled", { timeout: 3000 });
    await player.waitForSelector('.duel[data-phase="draw"]', { timeout: 12000 });
    await player.click("#shot-button:enabled");
    for (const each of [host, guest]) await each.waitForSelector(".result-panel", { timeout: 6000 });
    assert.equal(shared().winner, name);
    assert.equal(shared()[`${name}Action`].falseStart, undefined);
    assert.deepEqual(town.errors, []);
  });

  test(`the ${name} shoots at Ash and not in the room`, async () => {
    await begin("original-quick-draw");
    const player = name === "host" ? host : guest;
    await playAsh(player, "original-quick-draw");
    await player.click("#shot-button:text('START DUEL')", { timeout: 3000 });
    await player.waitForSelector('.duel[data-phase="draw"]', { timeout: 12000 });
    await player.keyboard.press("Space");
    await player.waitForSelector("#result-rematch");
    assert.match(await text(player), /EASY · ROUND 01/);
    await player.waitForTimeout(300);
    assert.equal(shared()[`${name}Action`], undefined);
    assert.deepEqual(town.errors, []);
  });
}

test("after a live round Ash deals a new game and does not show the old result", async () => {
  await begin("rock-paper-scissors");
  await sign(host, "rock");
  await sign(guest, "paper");
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  for (const player of [host, guest]) {
    await playAsh(player, "rock-paper-scissors");
    await player.waitForSelector("#shot-button:text('START MATCH')", { timeout: 3000 });
    assert.equal(await player.locator(".result-panel").count(), 0);
    assert.deepEqual(await player.locator(".scoreboard b").allInnerTexts(), ["0", "0", "3", "0"]);
  }
  assert.deepEqual(town.errors, []);
});

test("the score of a live series does not stand above a duel against Ash", async () => {
  await begin("showdown-series");
  shared().seriesGuestWins = 2;
  await playAsh(guest, "rock-paper-scissors");
  await guest.waitForSelector("#shot-button:text('START MATCH')", { timeout: 3000 });
  assert.equal(await guest.locator(".series-hud").count(), 0);
  assert.doesNotMatch(await text(guest), /SHOWDOWN SERIES/);
  assert.deepEqual(town.errors, []);
});

test("a round that is dealt while the host opens PLAY still hears from the guest", async () => {
  await sitDown("rock-paper-scissors");
  // The guest is ready last, so the next change by the host is the deal.
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "WAITING");
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  const release = town.holdWrite(ids.host);
  await guest.click("#ready-room:enabled");
  await release.sent;
  await host.click('nav [data-page="mode-select"]');
  release();
  await sign(host, "rock");
  await host.waitForFunction(() => document.querySelector(".rps-choices b").textContent === "ROCK");
  await sign(guest, "paper");
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(shared().winner, "guest");
  assert.deepEqual(town.errors, []);
});
