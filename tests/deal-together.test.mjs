// The host deals a round, decides it or starts the rematch while the guest changes the room.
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
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

async function openRoom(mode) {
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await host.click("#ready-room");
  await lamps(guest, "READY,WAITING");
}
async function startRound(mode, opened) {
  await openRoom(mode);
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(opened, { timeout: 15000 });
}
const lamps = (player, wanted) => player.waitForFunction(wanted => [...document.querySelectorAll(".slots small")].map(lamp => lamp.textContent).join() === wanted, wanted, { timeout: 4000 });
const settle = () => host.waitForTimeout(500);
const lobbyMessage = player => player.locator(".lobby-message").innerText();
const signal = '.duel[data-phase="draw"]';

function assertSeatIsOpen() {
  const { guest_id, status, round_state } = town.room();
  assert.deepEqual({ guest_id, status, guestReady: round_state.guestReady }, { guest_id: null, status: "lobby", guestReady: false });
}

test("no round begins when the guest leaves while it is dealt", async () => {
  await openRoom("rock-paper-scissors");
  const release = town.holdWrite(ids.host);
  await guest.click("#ready-room");
  await release.sent;
  await guest.click("#leave-room");
  await guest.waitForSelector("#create-room:enabled");
  release();
  await settle();
  assertSeatIsOpen();
  assert.equal(town.room().round_state.round, undefined);
  await lamps(host, "READY,WAITING");
  assert.equal(await lobbyMessage(host), "Your rival left the room.");
  assert.deepEqual(town.errors, []);
});

test("no round begins when READY UP is taken back while it is dealt, and the next READY UP starts one", async () => {
  await openRoom("rock-paper-scissors");
  const release = town.holdWrite(ids.host);
  await guest.click("#ready-room");
  await release.sent;
  await guest.click("#ready-room:enabled");
  await lamps(guest, "READY,WAITING");
  release();
  await settle();
  assert.equal(town.room().round_state.round, undefined);
  for (const player of [host, guest]) await lamps(player, "READY,WAITING");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(".rps-game", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});

test("the seat stays open when the guest leaves while the round is decided", async () => {
  await startRound("rock-paper-scissors", "[data-rps-choice]:enabled");
  await host.click('[data-rps-choice="paper"]');
  await guest.waitForFunction(() => document.querySelectorAll(".rps-choices b").length > 0);
  await settle();
  const release = town.holdWrite(ids.host);
  await guest.click('[data-rps-choice="scissors"]');
  await release.sent;
  await guest.click('[data-page="multiplayer"]');
  await guest.click("#leave-room:enabled");
  await guest.waitForSelector("#create-room:enabled");
  release();
  await settle();
  assertSeatIsOpen();
  assert.deepEqual(town.errors, []);
});

test("the faster shot wins although it is saved while the round is decided", async () => {
  await startRound("original-quick-draw", signal);
  const releaseGuest = town.holdWrite(ids.guest);
  await guest.click("#shot-button");
  await releaseGuest.sent;
  await host.waitForTimeout(300);
  await host.click("#shot-button");
  await host.waitForFunction(() => /YOU \d+ MS/.test(document.querySelector(".multiplayer-score")?.textContent ?? ""));
  // The host waits a moment for the rival's shot, then decides with only one, and does so twice:
  // after the own shot and after the update about it.
  const releaseHost = town.holdWrite(ids.host, 2);
  await releaseHost.sent;
  releaseGuest();
  await guest.waitForFunction(() => /YOU \d+ MS/.test(document.querySelector(".multiplayer-score")?.textContent ?? ""));
  releaseHost();
  await guest.waitForSelector("#leave-duel");
  await settle();
  const { round } = town.room().round_state;
  assert.ok(round.guestAction?.reactionMs < round.hostAction.reactionMs, "the guest's shot is saved and was faster");
  assert.equal(round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("no rematch begins when the guest leaves while it is started", async () => {
  await startRound("showdown-series", ".duel");
  // One more round and the series is over.
  town.room().round_state.round.seriesHostWins = 2;
  await guest.click("#shot-button");
  for (const player of [host, guest]) await player.waitForSelector(".series-champion", { timeout: 6000 });
  const release = town.holdWrite(ids.host);
  await host.click("#series-rematch");
  await release.sent;
  await guest.click("#series-return");
  await guest.waitForSelector("#create-room:enabled");
  release();
  await settle();
  assertSeatIsOpen();
  assert.deepEqual(town.errors, []);
});
