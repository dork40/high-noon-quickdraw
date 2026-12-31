// In the game the space bar shoots, and it starts the next round. With the focus on another button it presses that
// one, and it never takes the turn of a player in a game that is played with something else.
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

const shared = () => town.room().round_state.round;
const focused = (player, selector) => player.evaluate(wanted => document.activeElement.matches(wanted), selector);
const heading = player => player.locator("h1").innerText();
const eyebrow = player => player.locator(".rps-game .eyebrow").first().innerText();
async function tabTo(player, selector) {
  for (let press = 0; press < 25; press++) {
    await player.keyboard.press("Tab");
    if (await focused(player, selector)) return;
  }
  assert.fail(`Tab never reached ${selector}`);
}
async function playAsh(mode) {
  host = await town.openPlayer(ids.host);
  await host.click('nav [data-page="mode-select"]');
  await host.click(`[data-mode="${mode}"]`);
  await host.click('[data-ai-difficulty="easy"]');
  await host.click("#start-ai-duel");
}
async function finishSigns() {
  await playAsh("rock-paper-scissors");
  await host.click("#shot-button");
  await host.click('[data-rps-choice="paper"]');
  await host.waitForSelector("#result-return");
}
async function playRival(mode) {
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
}
async function finishLiveSigns() {
  await playRival("rock-paper-scissors");
  for (const player of [host, guest]) await player.click('[data-rps-choice="paper"]:enabled', { timeout: 15000 });
  for (const player of [host, guest]) await player.waitForSelector("#leave-duel, .result-panel", { timeout: 5000 });
}

test("CHOOSE ANOTHER MODE is pressed with the space bar", async () => {
  await finishSigns();
  await tabTo(host, "#result-return");
  await host.keyboard.press("Space");
  assert.match(await heading(host), /Choose Your Duel/i);
});

test("a page of the menu is opened with the space bar", async () => {
  await finishSigns();
  await tabTo(host, 'nav [data-page="how-to"]');
  await host.keyboard.press("Space");
  assert.match(await heading(host), /How to Play/i);
});

test("MUTE is pressed with the space bar and taken back with it, and the round stays as it is", async () => {
  await finishSigns();
  await tabTo(host, "#sound-toggle");
  for (const label of ["UNMUTE", "MUTE"]) {
    await host.keyboard.press("Space");
    assert.equal(await host.locator("#sound-toggle").innerText(), label);
    assert.ok(await focused(host, "#sound-toggle"));
  }
  assert.match(await eyebrow(host), /ROUND 01/);
});

for (const key of ["Space", "Enter"]) test(`MUTE is pressed once while ${key} is held down`, async () => {
  await finishSigns();
  await tabTo(host, "#sound-toggle");
  for (let repeat = 0; repeat < 4; repeat++) await host.keyboard.down(key);
  await host.keyboard.up(key);
  assert.equal(await host.locator("#sound-toggle").innerText(), "UNMUTE");
});

test("FULL SCREEN is pressed with the space bar and left with it", async () => {
  await playAsh("trail-trace");
  await tabTo(host, "#fullscreen-toggle");
  for (const full of [true, false]) {
    await host.keyboard.press("Space");
    await host.waitForFunction(full => Boolean(document.fullscreenElement) === full, full, { timeout: 3000 });
  }
  assert.equal(await host.locator("#shot-button").innerText(), "START TRAIL");
});

test("after a mouse click on FULL SCREEN the space bar still starts the duel", async () => {
  await playAsh("rock-paper-scissors");
  await host.click("#fullscreen-toggle");
  await host.waitForFunction(() => document.fullscreenElement);
  await host.keyboard.press("Space");
  await host.waitForSelector('[data-rps-choice="paper"]:enabled', { timeout: 3000 });
  assert.ok(await host.evaluate(() => Boolean(document.fullscreenElement)));
});

test("the space bar starts one round with the focus on REMATCH and with the focus nowhere", async () => {
  await finishSigns();
  await tabTo(host, "#result-rematch");
  await host.keyboard.press("Space");
  assert.match(await eyebrow(host), /ROUND 02/);
  await host.click('[data-rps-choice="paper"]');
  await host.keyboard.press("Space");
  assert.match(await eyebrow(host), /ROUND 03/);
});

test("on DRAW! the space bar shoots, whatever has the focus, and before that it does nothing", async () => {
  await playAsh("original-quick-draw");
  await host.click("#shot-button");
  await tabTo(host, "#sound-toggle");
  await host.keyboard.press("Space");
  assert.equal(await heading(host), "WAIT");
  // Shoot as soon as the bell rings, before Ash does.
  await host.evaluate(() => new Promise(resolve => {
    new MutationObserver((_, observer) => {
      if (document.querySelector(".duel")?.dataset.phase !== "draw") return;
      observer.disconnect();
      setTimeout(() => { document.querySelector("#sound-toggle").focus(); document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true, cancelable: true })); resolve(); }, 30);
    }).observe(document.querySelector("#app"), { childList: true, subtree: true });
  }));
  assert.equal(await heading(host), "WIN");
  assert.equal(await host.locator("#sound-toggle").innerText(), "MUTE");
});

for (const name of ["host", "guest"]) test(`the ${name} leaves the room after a round with the space bar`, async () => {
  await finishLiveSigns();
  const player = name === "host" ? host : guest;
  await tabTo(player, "#result-return");
  await player.keyboard.press("Space");
  await player.waitForSelector(".lobby-message:text('You left the room.')", { timeout: 3000 });
});

test("the host deals the next round with the space bar, and only one", async () => {
  await finishLiveSigns();
  const first = shared().id;
  await tabTo(host, "#next-round");
  await host.keyboard.press("Space");
  await guest.waitForFunction(() => /ROUND 02/.test(document.querySelector(".rps-game .eyebrow").textContent), null, { timeout: 5000 });
  assert.notEqual(shared().id, first);
  assert.equal(shared().seriesRound, 2);
});

test("LEAVE ROOM is pressed with the space bar when the rival is gone in the middle of a round", async () => {
  await playRival("original-quick-draw");
  await guest.waitForSelector('.duel[data-phase="draw"]', { timeout: 15000 });
  await host.context().close();
  await guest.keyboard.press("Space");
  await guest.waitForSelector("#leave-duel", { timeout: 20000 });
  await tabTo(guest, "#leave-duel");
  await guest.keyboard.press("Space");
  await guest.waitForSelector(".lobby-message:text('You left the room.')", { timeout: 3000 });
});

test("the space bar does not win a live Word Duel without the word", async () => {
  await playRival("word-duel");
  await guest.waitForSelector("#word-input", { timeout: 15000 });
  await guest.waitForFunction(() => document.activeElement.id === "word-input");
  await guest.evaluate(() => document.activeElement.blur());
  await guest.keyboard.press("Space");
  await guest.waitForTimeout(500);
  assert.equal(shared().guestAction, undefined);
  // The word still counts.
  await guest.fill("#word-input", shared().word);
  await guest.keyboard.press("Enter");
  await guest.waitForFunction(() => /YOU WIN/.test(document.querySelector("h1").textContent), null, { timeout: 5000 });
});
