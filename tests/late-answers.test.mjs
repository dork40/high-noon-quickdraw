// The room reaches a page in two ways: as the answer to its own request and as an update over the
// channel. Either can be late, and then it must not replace what came after it.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function openRoom(mode) {
  town = createTown(game);
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
}
async function startRound(mode, opened) {
  await openRoom(mode);
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  await host.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(opened, { timeout: 15000 });
}
const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, { timeout: 4000 });
const settle = () => guest.waitForTimeout(500);

async function trace(player) {
  // In one go, because the page can be redrawn in between when something comes from the rival.
  await player.evaluate(() => {
    // The line is drawn in one colour, so it can be followed without knowing the seed.
    const canvas = document.querySelector("#trail-canvas"), box = canvas.getBoundingClientRect();
    const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const send = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: box.left + x / width * box.width, clientY: box.top + y / height * box.height }));
    canvas.setPointerCapture = () => {};
    const points = [];
    for (let x = 0; x < width; x += 2) {
      const rows = [];
      for (let y = 0; y < height; y++) { const at = (y * width + x) * 4; if (data[at + 3] > 200) rows.push(y); }
      if (rows.length) points.push([x, (rows[0] + rows[rows.length - 1]) / 2]);
    }
    send("pointerdown", ...points[0]);
    for (const point of points) send("pointermove", ...point);
    send("pointerup", ...points[points.length - 1]);
  });
}
// The end of the thirty seconds, without waiting for it.
const endBottles = player => player.evaluate(() => { const now = Date.now; Date.now = () => now() + 31000; });

const games = [
  { mode: "bottle-shot", opened: "[data-bottle-id]", act: endBottles },
  { mode: "rock-paper-scissors", opened: "[data-rps-choice]:enabled", act: (player, sign) => player.click(`[data-rps-choice="${sign}"]`) },
  { mode: "original-quick-draw", opened: '.duel[data-phase="draw"]', act: player => player.click("#shot-button") },
  { mode: "word-duel", opened: '.duel[data-phase="word"]', act: async player => { await player.fill("#word-input", await player.locator(".duel h1").innerText()); await player.press("#word-input", "Enter"); } },
  { mode: "trail-trace", opened: "#trail-canvas:not([data-disabled])", act: trace },
];
for (const { mode, opened, act } of games) test(`the result stays when the answer to the guest's own ${mode} action is late`, async () => {
  await startRound(mode, opened);
  await act(host, "paper");
  // The guest has seen the host's action before acting.
  await settle();
  const release = town.holdAnswer(ids.guest);
  await act(guest, "scissors");
  await guest.waitForSelector(".result-panel", { timeout: 6000 });
  release();
  await settle();
  assert.equal(await guest.locator(".result-panel").count(), 1);
  assert.deepEqual(town.errors, []);
});

test("the round stays when the answer to the guest's READY UP is late", async () => {
  await openRoom("rock-paper-scissors");
  const release = town.holdAnswer(ids.guest);
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  await host.click("#ready-room");
  await guest.waitForSelector(".rps-game", { timeout: 6000 });
  release();
  await settle();
  await guest.click('[data-rps-choice="scissors"]', { timeout: 8000 });
  await host.click('[data-rps-choice="paper"]');
  await guest.waitForSelector(".rps-game h1:text-is('ROUND WON')", { timeout: 4000 });
  assert.deepEqual(town.errors, []);
});

test("the rival's READY UP stays when the answer to the own one is late", async () => {
  await openRoom("rock-paper-scissors");
  const release = town.holdAnswer(ids.host);
  await host.click("#ready-room");
  await lamps(guest, "READY,WAITING");
  await host.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
  release();
  await settle();
  for (const player of [host, guest]) assert.equal(await player.locator(".rps-game").count(), 1);
  assert.deepEqual(town.errors, []);
});

test("a late answer does not bring back a room that the host has closed", async () => {
  await openRoom("rock-paper-scissors");
  const release = town.holdAnswer(ids.guest);
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  await host.click("#leave-room");
  await guest.waitForSelector("#create-room");
  release();
  await settle();
  assert.equal(await guest.locator("#create-room").count(), 1);
  assert.match(await guest.locator(".lobby-message").innerText(), /host left/);
});

test("the round is dealt once when the update about READY UP comes after it has begun", async () => {
  await openRoom("rock-paper-scissors");
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  const release = town.holdUpdates(ids.host);
  await host.click("#ready-room");
  await host.waitForSelector(".rps-game", { timeout: 6000 });
  const dealt = town.room().round_state.round.id;
  release(1);
  await settle();
  release();
  await settle();
  assert.equal(town.room().round_state.round.id, dealt);
  assert.deepEqual(town.errors, []);
});

test("the own sign stays locked when the update about the rival's sign is late", async () => {
  await startRound("rock-paper-scissors", "[data-rps-choice]:enabled");
  const release = town.holdUpdates(ids.guest);
  await host.click('[data-rps-choice="paper"]');
  await settle();
  await guest.click('[data-rps-choice="scissors"]');
  await guest.waitForSelector(".rps-choices b:text-is('SCISSORS')");
  release(1);
  await settle();
  assert.equal(await guest.locator("[data-rps-choice]:enabled").count(), 0);
  release();
  await guest.waitForSelector(".rps-game h1:text-is('ROUND WON')", { timeout: 4000 });
  assert.deepEqual(town.errors, []);
});
