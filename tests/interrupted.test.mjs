// The channel that brings the updates is interrupted for a moment. What happened in the room
// meanwhile is not sent again, so the page has to look for itself.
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
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await seat(host, "GUEST CONNECTED", false);
});
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

// The page needs a second or two to connect again.
const patience = { timeout: 9000 };
const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, patience);
const seat = (player, name, wanted = true) => player.waitForFunction(([name, wanted]) => { const text = document.querySelectorAll(".slots b")[1]?.textContent; return text !== "OPEN SEAT" && (text === name) === wanted; }, [name, wanted], patience);
const message = player => player.locator(".lobby-message").innerText();
const wins = player => player.evaluate(() => JSON.parse(localStorage.getItem("high-noon-stats"))?.wins ?? 0);
const signs = "[data-rps-choice]:enabled";

async function startRound() {
  await host.click("#ready-room");
  await lamps(guest, "READY,WAITING");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(signs, { timeout: 15000 });
}

test("the round begins although the host has missed the guest's READY UP", async () => {
  await host.click("#ready-room");
  await lamps(guest, "READY,WAITING");
  const restore = town.cutLine(ids.host);
  await guest.click("#ready-room");
  await lamps(guest, "READY,READY");
  restore();
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", patience);
  assert.deepEqual(town.errors, []);
});

test("the guest comes to the round whose beginning was missed", async () => {
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  const restore = town.cutLine(ids.guest);
  await host.click("#ready-room");
  await host.waitForSelector(".rps-game", patience);
  restore();
  await guest.waitForSelector(".rps-game", patience);
  assert.deepEqual(town.errors, []);
});

test("the round is decided although the host has missed the guest's sign", async () => {
  await startRound();
  await host.click('[data-rps-choice="paper"]');
  await host.waitForFunction(() => document.querySelector(".rps-choices b")?.textContent === "PAPER");
  const restore = town.cutLine(ids.host);
  await guest.click('[data-rps-choice="scissors"]');
  await guest.waitForFunction(() => document.querySelector(".rps-choices b")?.textContent === "SCISSORS");
  restore();
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", patience);
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("a win counts in the profile although the update with the result was missed", async () => {
  await startRound();
  await guest.click('[data-rps-choice="scissors"]');
  await guest.waitForFunction(() => document.querySelector(".rps-choices b")?.textContent === "SCISSORS");
  await host.waitForTimeout(500);
  const restore = town.cutLine(ids.host);
  await host.click('[data-rps-choice="rock"]');
  await host.waitForSelector(".result-panel", patience);
  assert.equal(await wins(host), 0);
  restore();
  await host.waitForFunction(() => JSON.parse(localStorage.getItem("high-noon-stats"))?.wins > 0, undefined, patience);
  await host.waitForTimeout(500);
  assert.equal(await wins(host), 1);
  assert.deepEqual(town.errors, []);
});

test("the guest hears that the host has closed the room", async () => {
  const restore = town.cutLine(ids.guest);
  await host.click("#leave-room");
  await host.waitForSelector("#create-room:enabled");
  restore();
  await guest.waitForSelector("#create-room:enabled", patience);
  assert.equal(await message(guest), "The host left the room.");
  assert.deepEqual(town.errors, []);
});

test("updates are heard again after the interruption", async () => {
  const listen = town.holdListening(ids.host);
  town.cutLine(ids.host)();
  await listen.joined;
  listen();
  await guest.click("#ready-room");
  await lamps(host, "WAITING,READY");
  assert.deepEqual(town.errors, []);
});

test("nothing is missed between joining the channel again and hearing the updates", async () => {
  const listen = town.holdListening(ids.host);
  town.cutLine(ids.host)();
  await listen.joined;
  await host.waitForTimeout(500);
  await guest.click("#ready-room");
  await lamps(guest, "WAITING,READY");
  listen();
  await lamps(host, "WAITING,READY");
  assert.deepEqual(town.errors, []);
});

test("the lobby stops reporting the interruption when it is over", async () => {
  const restore = town.cutLine(ids.host);
  await host.waitForFunction(() => document.querySelector(".lobby-message").textContent.startsWith("Realtime connection failed"));
  restore();
  await host.waitForFunction(() => document.querySelector(".lobby-message").textContent.startsWith("Both players must ready up"), undefined, patience);
  assert.deepEqual(town.errors, []);
});
