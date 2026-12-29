// A player loads the page again while he sits in a Quick Game room. The queue only knows the host, so the
// guest's tab remembers the room itself. A room he has left, or an old one, must not come back.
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
  await search(host);
  await status(host, "searching");
  await search(guest);
  for (const player of [host, guest]) await inRoom(player);
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

async function search(player) {
  await player.selectOption("#quick-match-mode", "rock-paper-scissors");
  await player.click("#quick-game");
}
const status = (player, wanted) => player.waitForSelector(`.quick-match-status[data-status="${wanted}"]`, { timeout: 4000 });
const inRoom = player => player.waitForFunction(() => document.querySelector(".lobby-status")?.textContent.includes("ROOM QCK234") && document.querySelector("#ready-room:enabled"), undefined, { timeout: 6000 });
const sign = (player, name) => player.click(`[data-rps-choice="${name}"]:enabled`, { timeout: 9000 });
const played = player => player.evaluate(() => JSON.parse(localStorage.getItem("high-noon-stats") ?? '{"wins":0,"losses":0}'));
async function reload(player) {
  await player.reload();
  await player.click('[data-page="multiplayer"]');
}
async function readyUp() {
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room:enabled");
}
async function staysOut() {
  await guest.waitForTimeout(1000);
  await status(guest, "idle");
  assert.equal(await guest.locator("#ready-room").count(), 0);
  assert.deepEqual(town.errors, []);
}

test("the guest is back in the room, and they play a round", async () => {
  await reload(guest);
  await inRoom(guest);
  await readyUp();
  await sign(host, "rock");
  await sign(guest, "paper");
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("the guest is back after loading the page twice", async () => {
  await reload(guest);
  await inRoom(guest);
  await reload(guest);
  await inRoom(guest);
  assert.deepEqual(town.errors, []);
});

for (const name of ["guest", "host"]) {
  test(`the ${name} is back in the round that is being played`, async () => {
    const [player, rival] = name === "guest" ? [guest, host] : [host, guest];
    await readyUp();
    await sign(rival, "rock");
    await reload(player);
    await sign(player, "paper");
    for (const each of [host, guest]) await each.waitForSelector(".result-panel", { timeout: 6000 });
    assert.equal(town.room().round_state.round.winner, name);
    assert.deepEqual(town.errors, []);
  });
}

test("a round that is over is shown again but not counted again", async () => {
  await readyUp();
  await sign(host, "rock");
  await sign(guest, "paper");
  await guest.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal((await played(guest)).wins, 1);
  await reload(guest);
  await guest.waitForSelector(".result-panel", { timeout: 6000 });
  await guest.waitForTimeout(500);
  assert.equal((await played(guest)).wins, 1);
  assert.deepEqual(town.errors, []);
});

test("QUICK GAME leads back to the room when the page is still looking for it", async () => {
  await guest.reload();
  const release = town.holdRead(ids.guest);
  await guest.click('[data-page="multiplayer"]');
  await Promise.race([release.sent, guest.waitForTimeout(4000).then(() => { throw new Error("The page does not look for the room."); })]);
  await search(guest);
  await guest.waitForTimeout(500);
  release();
  await inRoom(guest);
  assert.equal(town.queue.has(ids.guest), false);
  assert.equal(town.room().code, "QCK234");
  assert.deepEqual(town.errors, []);
});

test("the guest who has left does not come back", async () => {
  await guest.click("#leave-room:enabled");
  await guest.waitForSelector("#create-room:enabled");
  await reload(guest);
  await staysOut();
});

test("the guest who has left does not come back although his seat was never given back", async () => {
  // The page is gone before the request arrives.
  const release = town.holdWrite(ids.guest);
  await guest.click("#leave-room:enabled");
  await release.sent;
  await reload(guest);
  await staysOut();
  assert.equal(town.room().guest_id, ids.guest);
  release();
});

test("the guest does not come back to a room that the host has closed", async () => {
  await guest.goto("about:blank");
  await host.click("#leave-room:enabled");
  await host.waitForSelector("#create-room:enabled");
  await guest.goto(game.url);
  await guest.click('[data-page="multiplayer"]');
  await staysOut();
});

test("the guest does not come back to a seat that somebody else has taken", async () => {
  await guest.goto("about:blank");
  town.room().guest_id = ids.third;
  await guest.goto(game.url);
  await guest.click('[data-page="multiplayer"]');
  await staysOut();
});

test("a tab that the browser brings back later does not open the old room", async () => {
  await guest.addInitScript(() => {
    const saved = JSON.parse(sessionStorage.getItem("high-noon-seat"));
    sessionStorage.setItem("high-noon-seat", JSON.stringify({ ...saved, seenAt: saved.seenAt - 11 * 60_000 }));
  });
  await reload(guest);
  await staysOut();
});
