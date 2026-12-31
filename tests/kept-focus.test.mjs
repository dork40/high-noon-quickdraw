// Somebody who plays with the keyboard keeps his place on the page when it is redrawn because of his rival, the
// queue or his own click, and a button he is pressing with the space bar still counts.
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
afterEach(async () => {
  for (const player of [host, guest]) await player?.context().close();
  assert.deepEqual(town.errors, []);
});

const named = name => name === "guest" ? [guest, host, 0] : [host, guest, 1];
const focused = (player, selector) => player.evaluate(wanted => document.activeElement.matches(wanted), selector);
const lamp = (player, seat, text) => player.waitForFunction(([seat, text]) => document.querySelectorAll(".slots small")[seat].textContent === text, [seat, text], { timeout: 3000 });
const label = (player, text) => player.waitForFunction(text => document.querySelector("#ready-room:enabled")?.textContent === text, text, { timeout: 3000 });
async function tabTo(player, selector) {
  for (let press = 0; press < 25; press++) {
    await player.keyboard.press("Tab");
    if (await focused(player, selector)) return;
  }
  assert.fail(`Tab never reached ${selector}`);
}
async function meet() {
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
}

for (const name of ["guest", "host"]) test(`the focus of the ${name} stays on READY UP when his rival is ready`, async () => {
  await meet();
  const [player, rival, seat] = named(name);
  await tabTo(player, "#ready-room");
  await rival.click("#ready-room:enabled");
  await lamp(player, seat, "READY");
  assert.ok(await focused(player, "#ready-room"));
});

for (const name of ["guest", "host"]) test(`READY UP of the ${name} counts although his rival is ready while the space bar is down`, async () => {
  await meet();
  const [player, rival] = named(name);
  await tabTo(player, "#ready-room");
  await player.keyboard.down("Space");
  await rival.click("#ready-room:enabled");
  await player.waitForTimeout(500);
  await player.keyboard.up("Space");
  for (const page of [host, guest]) await page.waitForSelector(".rps-game", { timeout: 6000 });
});

test("what the rival did shows up after the space bar is released on another button", async () => {
  await meet();
  await tabTo(guest, "#ready-room");
  await guest.keyboard.down("Space");
  await host.click("#ready-room:enabled");
  await guest.waitForTimeout(500);
  await guest.keyboard.press("Tab");
  await guest.keyboard.up("Space");
  await lamp(guest, 0, "READY");
  assert.ok(await focused(guest, "#leave-room"));
  assert.equal(town.room().round_state.guestReady, false);
});

for (const key of ["Enter", "Space"]) test(`READY UP is pressed with ${key} and taken back with it, without looking for the button again`, async () => {
  await meet();
  await tabTo(guest, "#ready-room");
  await guest.keyboard.press(key);
  await label(guest, "NOT READY");
  await guest.keyboard.press(key);
  await label(guest, "READY UP");
  assert.equal(town.room().round_state.guestReady, false);
  assert.ok(await focused(guest, "#ready-room"));
});

for (const key of ["Enter", "Space"]) test(`after CREATE ROOM and JOIN ROOM with ${key} the focus is on READY UP`, async () => {
  await tabTo(host, "#create-room");
  await host.keyboard.press(key);
  await host.waitForSelector("#ready-room:enabled");
  assert.ok(await focused(host, "#ready-room"));
  await guest.fill("#room-code", "ABC234");
  await tabTo(guest, "#join-room");
  await guest.keyboard.press(key);
  await guest.waitForSelector("#ready-room:enabled");
  assert.ok(await focused(guest, "#ready-room"));
  assert.equal(town.room().round_state.guestReady, false);
});

test("after a mouse click on CREATE ROOM, or for a player who has moved on meanwhile, the focus is not put on READY UP", async () => {
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  assert.ok(await focused(host, "body"));
  const release = town.holdJoin(ids.guest);
  await guest.fill("#room-code", "ABC234");
  await tabTo(guest, "#join-room");
  await guest.keyboard.press("Enter");
  await release.sent;
  await guest.focus('nav [data-page="profile"]');
  release();
  await guest.waitForSelector("#ready-room:enabled");
  assert.ok(await focused(guest, 'nav [data-page="profile"]'));
});

test("READY UP is pressed once while Enter is held down", async () => {
  await meet();
  await tabTo(guest, "#ready-room");
  await guest.keyboard.down("Enter");
  await label(guest, "NOT READY");
  for (let repeat = 0; repeat < 5; repeat++) { await guest.keyboard.down("Enter"); await guest.waitForTimeout(100); }
  await guest.keyboard.up("Enter");
  await label(guest, "NOT READY");
  assert.equal(town.room().round_state.guestReady, true);
});

test("the focus does not come back to READY UP when the player has moved on meanwhile", async () => {
  await meet();
  await tabTo(guest, "#ready-room");
  const release = town.holdAnswer(ids.guest);
  await guest.keyboard.press("Enter");
  await release.ready;
  await guest.focus('nav [data-page="profile"]');
  release();
  await label(guest, "NOT READY");
  assert.ok(await focused(guest, 'nav [data-page="profile"]'));
});

for (const name of ["guest", "host"]) test(`the focus of the ${name} stays on his sign when his rival has chosen`, async () => {
  await meet();
  await guest.click("#ready-room:enabled");
  await lamp(host, 1, "READY");
  await host.click("#ready-room:enabled");
  const [player, rival] = named(name);
  for (const page of [host, guest]) await page.waitForSelector('[data-rps-choice="paper"]:enabled', { timeout: 15000 });
  await tabTo(player, '[data-rps-choice="paper"]');
  await rival.click('[data-rps-choice="rock"]:enabled');
  await player.waitForTimeout(700);
  assert.ok(await focused(player, '[data-rps-choice="paper"]'));
  await player.keyboard.press("Enter");
  await player.waitForSelector(".result-panel", { timeout: 3000 });
  assert.equal(town.room().round_state.round.winner, name);
});

// The queue is asked every 2.5 seconds.
async function search() {
  await host.click("#quick-game:enabled");
  await host.waitForSelector('.quick-match[data-searching="true"] #cancel-search:enabled');
}
const failed = () => host.waitForSelector('.quick-match-status[data-status="error"]', { timeout: 5000 });

for (const way of ["mouse", "space bar"]) test(`CREATE ROOM counts although the search fails while it is pressed with the ${way}`, async () => {
  await search();
  if (way === "mouse") { await host.hover("#create-room"); await host.mouse.down(); }
  else { await tabTo(host, "#create-room"); await host.keyboard.down("Space"); }
  town.queueFails = true;
  await host.waitForTimeout(3200);
  assert.equal(await host.locator('.quick-match-status[data-status="error"]').count(), 0);
  if (way === "mouse") await host.mouse.up(); else await host.keyboard.up("Space");
  await host.waitForSelector("#ready-room:enabled", { timeout: 3000 });
});

test("the error of the search shows after a release beside the button", async () => {
  await search();
  await host.hover("#create-room");
  await host.mouse.down();
  town.queueFails = true;
  await host.waitForTimeout(3200);
  await host.mouse.move(5, 5);
  await host.mouse.up();
  await failed();
  assert.equal(town.room(), undefined);
});

test("another duel mode can be picked while the queue is out of reach", async () => {
  await search();
  town.queueFails = true;
  await failed();
  await host.focus("#quick-match-mode");
  await host.selectOption("#quick-match-mode", "bottle-shot");
  await host.waitForTimeout(3200);
  assert.equal(await host.inputValue("#quick-match-mode"), "bottle-shot");
  assert.ok(await focused(host, "#quick-match-mode"));
  town.queueFails = false;
  await host.click("#quick-game:enabled");
  await host.waitForSelector('.quick-match[data-searching="true"]');
  assert.equal(town.queue.get(ids.host).mode, "bottle-shot");
});
