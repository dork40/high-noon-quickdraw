// The guest of a private room is gone without a word, and his seat stays taken. The host can open it for somebody else
// after a while. A guest who is only away for a moment keeps it, and one who comes back too late is told.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest, third;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
});
afterEach(async () => { for (const player of [host, guest, third]) await player?.context().close(); third = undefined; });

const openSeat = "#open-seat:enabled";
const offered = player => player.waitForSelector(openSeat, { timeout: 25000 });
const isOffered = player => player.locator("#open-seat").count().then(Boolean);
const message = player => player.locator(".lobby-message").innerText();
const seatIsOpen = player => player.waitForFunction(() => document.querySelectorAll(".slots b")[1]?.textContent === "OPEN SEAT", undefined, { timeout: 4000 });
const sign = (player, name) => player.click(`[data-rps-choice="${name}"]:enabled`, { timeout: 9000 });
async function join(player) {
  await player.fill("#room-code", "ABC234");
  await player.click("#join-room:enabled");
  await player.waitForSelector("#ready-room:enabled", { timeout: 6000 });
}
async function sitDown() {
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await join(guest);
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
}
async function begin(player) {
  await player.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
  await sign(player, "paper");
}

test("the host opens the seat of a guest who has closed his tab, and somebody else plays", async () => {
  await sitDown();
  await guest.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await guest.context().close();
  // Loading the page again takes a few seconds.
  await host.waitForTimeout(8000);
  assert.equal(await isOffered(host), false);
  await offered(host);
  assert.match(await host.locator(".lobby").innerText(), /NO WORD FROM YOUR RIVAL/);
  await host.click(openSeat);
  await seatIsOpen(host);
  assert.equal(await message(host), "The seat is open again. Share the code to fill it.");
  assert.equal(await isOffered(host), false);
  assert.equal(town.room().guest_id, null);
  assert.equal(town.room().round_state.guestReady, false);
  third = await town.openPlayer(ids.third);
  await join(third);
  await begin(third);
  await sign(host, "rock");
  for (const player of [host, third]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("the seat of a guest who is gone in the middle of a round can be opened too", async () => {
  await sitDown();
  await begin(guest);
  await guest.context().close();
  await host.click('nav [data-page="multiplayer"]');
  await offered(host);
  await host.click(openSeat);
  await seatIsOpen(host);
  assert.equal(town.room().status, "lobby");
  await host.waitForSelector("#ready-room:enabled");
  assert.equal(await host.locator("#back-to-duel").count(), 0);
  assert.deepEqual(town.errors, []);
});

test("a guest who is there keeps his seat", async () => {
  await sitDown();
  await host.waitForTimeout(22000);
  assert.equal(await isOffered(host), false);
  assert.equal(town.room().guest_id, ids.guest);
  assert.deepEqual(town.errors, []);
});

test("nothing is offered any more when the guest is back", async () => {
  await sitDown();
  await guest.goto("about:blank");
  await offered(host);
  await guest.goto(game.url);
  await guest.click('[data-page="multiplayer"]');
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForSelector("#open-seat", { state: "detached", timeout: 4000 });
  assert.equal(town.room().guest_id, ids.guest);
  assert.deepEqual(town.errors, []);
});

test("a guest who comes back too late is told and can type the code again", async () => {
  await sitDown();
  // The page of the room is not open there, so it does not answer.
  await guest.click('nav [data-page="mode-select"]');
  await offered(host);
  await host.click(openSeat);
  await seatIsOpen(host);
  await guest.click('nav [data-page="multiplayer"]');
  await guest.waitForSelector("#create-room:enabled", { timeout: 6000 });
  assert.equal(await message(guest), "The host had no word from you and opened your seat. Type the code to take it again.");
  await join(guest);
  await begin(guest);
  await sign(host, "rock");
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("the silence says nothing while the host's own line is interrupted", async () => {
  await sitDown();
  const restore = town.cutLine(ids.host);
  await host.waitForTimeout(20000);
  assert.equal(await isOffered(host), false);
  restore();
  await host.waitForTimeout(12000);
  assert.equal(await isOffered(host), false);
  assert.deepEqual(town.errors, []);
});

test("a guest who is back when the host opens the seat keeps it", async () => {
  await sitDown();
  const unmute = town.mute(ids.guest);
  await offered(host);
  await host.waitForTimeout(500);
  unmute();
  await host.click(openSeat);
  await host.waitForSelector("#open-seat", { state: "detached", timeout: 4000 });
  await host.waitForSelector("#ready-room:enabled");
  assert.equal(await message(host), "Your rival is back and keeps his seat.");
  assert.equal(town.room().guest_id, ids.guest);
  await begin(guest);
  assert.deepEqual(town.errors, []);
});

test("the host cannot open the seat while his own line is interrupted", async () => {
  await sitDown();
  town.mute(ids.guest);
  await offered(host);
  town.cutLine(ids.host);
  await host.waitForFunction(() => /Realtime connection failed/.test(document.querySelector(".lobby-message").textContent));
  await host.click(openSeat);
  await host.waitForSelector("#leave-room:enabled");
  assert.equal(await message(host), "Your own line is interrupted. Try again in a moment.");
  assert.equal(town.room().guest_id, ids.guest);
  assert.deepEqual(town.errors, []);
});

test("somebody who has taken the seat in the same moment keeps it", async () => {
  await sitDown();
  await guest.context().close();
  await offered(host);
  const release = town.holdWrite(ids.host);
  await host.click(openSeat);
  await release.sent;
  town.room().guest_id = ids.third;
  release();
  await host.waitForSelector("#leave-room:enabled");
  assert.equal(town.room().guest_id, ids.third);
  assert.equal(await isOffered(host), false);
  assert.deepEqual(town.errors, []);
});

test("a guest who leaves by himself hears nothing about the host", async () => {
  await sitDown();
  const release = town.holdAnswer(ids.guest);
  await guest.click("#leave-room:enabled");
  await release.ready;
  await guest.waitForTimeout(500);
  release();
  await guest.waitForSelector("#create-room:enabled");
  assert.equal(await message(guest), "You left the room.");
  assert.deepEqual(town.errors, []);
});

test("in Quick Game no seat is opened, because nobody else could find the room", async () => {
  for (const player of [host, guest]) {
    await player.selectOption("#quick-match-mode", "rock-paper-scissors");
    await player.click("#quick-game:enabled");
    await player.waitForTimeout(500);
  }
  for (const player of [host, guest]) await player.waitForSelector("#ready-room:enabled", { timeout: 6000 });
  await guest.context().close();
  await host.waitForTimeout(20000);
  assert.equal(await isOffered(host), false);
  assert.deepEqual(town.errors, []);
});
