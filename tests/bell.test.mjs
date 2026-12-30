// In Quick Draw and Word Duel the time runs since the bell for a player who knew of the round and was away when
// it rang. A round that only reaches his page late starts a fresh clock.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

async function readyUp(mode, options) {
  host = await town.openPlayer(ids.host, options);
  guest = await town.openPlayer(ids.guest, options && { ...options, clockAhead: 6000 });
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  // The pages need a moment to compare their clocks.
  if (options) await host.waitForTimeout(1500);
}
async function begin(mode, options) {
  await readyUp(mode, options);
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector(".duel", { timeout: 6000 });
}
const sinceBell = () => Date.now() - Date.parse(town.room().round_state.round.startAt);
const untilBell = (player, later) => player.waitForTimeout(Math.max(0, later - sinceBell()));
async function act(player) {
  const word = town.room().round_state.round.word;
  if (!word) return player.click("#shot-button:enabled", { timeout: 9000 });
  await player.fill("#word-input:enabled", word, { timeout: 9000 });
  await player.press("#word-input", "Enter");
}
async function action(name) {
  const key = `${name}Action`;
  for (let wait = 0; wait < 60 && !town.room().round_state.round[key]; wait++) await new Promise(resolve => setTimeout(resolve, 50));
  const own = town.room().round_state.round[key];
  assert.ok(own, `${name} has acted`);
  assert.equal(own.falseStart, undefined);
  assert.deepEqual(town.errors, []);
  return own.reactionMs;
}

for (const mode of ["original-quick-draw", "word-duel"]) for (const name of ["host", "guest"]) {
  test(`${mode}: the time runs on for the ${name} who loads the page again across the bell`, async () => {
    await begin(mode);
    const player = name === "host" ? host : guest;
    await player.reload();
    await untilBell(player, 1500);
    await player.click('[data-page="multiplayer"]');
    await act(player);
    const time = await action(name);
    assert.ok(time >= 1400, `${time} ms`);
  });
}

test("loading the page again after the bell does not stop the time either", async () => {
  await begin("original-quick-draw");
  await guest.waitForSelector('.duel[data-phase="draw"]', { timeout: 12000 });
  await guest.reload();
  await untilBell(guest, 1500);
  await guest.click('[data-page="multiplayer"]');
  await act(guest);
  const time = await action("guest");
  assert.ok(time >= 1300, `${time} ms`);
});

test("the time runs on for a player whom the rival's shot brings back from the lobby", async () => {
  await begin("original-quick-draw");
  await guest.click('nav [data-page="multiplayer"]');
  await untilBell(host, 1500);
  await act(host);
  await act(guest);
  const time = await action("guest");
  assert.ok(time >= 1400, `${time} ms`);
});

test("the bell rings on time for a guest who is back before it, although his clock is ahead", async () => {
  await begin("original-quick-draw", { direct: true });
  await guest.reload();
  await guest.click('[data-page="multiplayer"]');
  await guest.waitForSelector(".duel");
  assert.ok(sinceBell() < -500, "back before the bell");
  await guest.waitForSelector('.duel[data-phase="draw"]', { timeout: 12000 });
  const late = sinceBell();
  assert.ok(Math.abs(late) < 700, `${late} ms after the bell`);
  await act(guest);
  const time = await action("guest");
  assert.ok(time < 1000, `${time} ms`);
});

test("a round that reaches the page after the bell starts a fresh clock", async () => {
  await readyUp("original-quick-draw");
  const release = town.holdUpdates(ids.guest);
  await host.click("#ready-room:enabled");
  await host.waitForSelector(".duel", { timeout: 6000 });
  await untilBell(guest, 1500);
  release();
  await act(guest);
  const time = await action("guest");
  assert.ok(time < 1000, `${time} ms`);
});

test("so does a round that was dealt while the page was loading", async () => {
  await readyUp("original-quick-draw");
  await guest.reload();
  await host.click("#ready-room:enabled");
  await host.waitForSelector(".duel", { timeout: 6000 });
  await untilBell(guest, 1500);
  await guest.click('[data-page="multiplayer"]');
  await act(guest);
  const time = await action("guest");
  assert.ok(time < 1000, `${time} ms`);
});
