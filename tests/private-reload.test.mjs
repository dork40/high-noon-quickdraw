// A player loads the page again while he sits in a private room. The tab remembers the room for the host and for
// the guest. A room he has left, or an old one, must not come back, and nobody ends up in Quick Game.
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
  await host.click("#create-room:enabled");
  await inRoom(host);
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const inRoom = player => player.waitForFunction(() => document.querySelector(".lobby-status")?.textContent.includes("ROOM ABC234") && document.querySelector("#ready-room:enabled"), undefined, { timeout: 6000 });
const inLobby = player => player.waitForSelector("#create-room:enabled", { timeout: 6000 });
const sign = (player, name) => player.click(`[data-rps-choice="${name}"]:enabled`, { timeout: 9000 });
const played = player => player.evaluate(() => JSON.parse(localStorage.getItem("high-noon-stats") ?? '{"wins":0,"losses":0}'));
const named = name => name === "guest" ? [guest, host] : [host, guest];
async function typeCode(player = guest) {
  await player.fill("#room-code", "ABC234");
  await player.click("#join-room:enabled");
}
async function join() {
  await typeCode();
  await inRoom(guest);
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
}
async function reload(player) {
  await player.reload();
  await player.click('[data-page="multiplayer"]');
}
async function readyUp() {
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room:enabled");
}
async function playRound() {
  await sign(host, "rock");
  await sign(guest, "paper");
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
}
async function staysOut(player) {
  await player.waitForTimeout(1000);
  await inLobby(player);
  assert.equal(await player.locator("#ready-room").count(), 0);
  assert.equal(await player.locator('.quick-match-status[data-status="idle"]').count(), 1);
  assert.deepEqual(town.errors, []);
}

test("the host who still waits for somebody is back in his room", async () => {
  await reload(host);
  await inRoom(host);
  await join();
  await readyUp();
  await playRound();
  assert.deepEqual(town.errors, []);
});

for (const name of ["host", "guest"]) {
  test(`the ${name} is back in the room, twice, and they play a round`, async () => {
    await join();
    const [player] = named(name);
    await reload(player);
    await inRoom(player);
    await reload(player);
    await inRoom(player);
    await readyUp();
    await playRound();
    assert.deepEqual(town.errors, []);
  });

  test(`the ${name} is back in the round that is being played`, async () => {
    await join();
    const [player, rival] = named(name);
    await readyUp();
    await sign(rival, "rock");
    await reload(player);
    await sign(player, "paper");
    for (const each of [host, guest]) await each.waitForSelector(".result-panel", { timeout: 6000 });
    assert.equal(town.room().round_state.round.winner, name);
    assert.deepEqual(town.errors, []);
  });

  test(`a round that is over is shown to the ${name} again but not counted again`, async () => {
    await join();
    const [player] = named(name);
    await readyUp();
    await playRound();
    const before = await played(player);
    assert.equal(before.wins + before.losses, 1);
    await reload(player);
    await player.waitForSelector(".result-panel", { timeout: 6000 });
    await player.waitForTimeout(500);
    assert.deepEqual(await played(player), before);
    assert.deepEqual(town.errors, []);
  });

  test(`the ${name} who has left does not come back although the request never arrived`, async () => {
    await join();
    const [player] = named(name);
    const room = town.room();
    // Both leave, one with a request to change the room and one with a request to delete it.
    await player.route(/leave_duel_room|duel_rooms/, route => ["DELETE", "POST"].includes(route.request().method()) ? route.abort() : route.fallback());
    await player.click("#leave-room:enabled");
    await inLobby(player);
    await reload(player);
    await staysOut(player);
    assert.equal(town.room().code, room.code);
    assert.equal(town.room().guest_id, ids.guest);
  });

  test(`a tab that the browser brings back later does not open the old room of the ${name}`, async () => {
    await join();
    const [player] = named(name);
    await player.addInitScript(() => {
      const saved = JSON.parse(sessionStorage.getItem("high-noon-seat"));
      if (saved) sessionStorage.setItem("high-noon-seat", JSON.stringify({ ...saved, seenAt: saved.seenAt - 11 * 60_000 }));
    });
    await reload(player);
    await staysOut(player);
  });

  test(`the ${name} does not come back to a seat that is not his any more`, async () => {
    await join();
    const [player] = named(name);
    await player.goto("about:blank");
    town.room()[`${name}_id`] = ids.third;
    await player.goto(game.url);
    await player.click('[data-page="multiplayer"]');
    await staysOut(player);
  });
}

test("the guest who types the code again gets his own seat back", async () => {
  await join();
  await guest.addInitScript(() => sessionStorage.clear());
  await reload(guest);
  await inLobby(guest);
  await typeCode();
  await inRoom(guest);
  await readyUp();
  await playRound();
  assert.deepEqual(town.errors, []);
});

test("the guest who types the code again is back in the round that is being played", async () => {
  await join();
  await readyUp();
  await sign(host, "rock");
  await guest.addInitScript(() => sessionStorage.clear());
  await reload(guest);
  await inLobby(guest);
  await typeCode();
  await sign(guest, "paper");
  for (const each of [host, guest]) await each.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("the host whose tab has forgotten the room gets back in with the code", async () => {
  await join();
  await host.addInitScript(() => sessionStorage.clear());
  await reload(host);
  await inLobby(host);
  await typeCode(host);
  await inRoom(host);
  assert.equal(await host.locator(".lobby-message").innerText(), "You are back in your room ABC234.");
  assert.deepEqual([town.room().host_id, town.room().guest_id], [ids.host, ids.guest]);
  await readyUp();
  await playRound();
  assert.deepEqual(town.errors, []);
});

test("the host who types his code before anybody has joined does not take the other seat", async () => {
  await host.addInitScript(() => sessionStorage.clear());
  await reload(host);
  await inLobby(host);
  await typeCode(host);
  await inRoom(host);
  assert.equal(town.room().guest_id, null);
  await join();
  await readyUp();
  await playRound();
  assert.deepEqual(town.errors, []);
});

test("the host who types the code again is back in the round that is being played", async () => {
  await join();
  await readyUp();
  await sign(guest, "paper");
  await host.addInitScript(() => sessionStorage.clear());
  await reload(host);
  await inLobby(host);
  await typeCode(host);
  await sign(host, "rock");
  for (const each of [host, guest]) await each.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});

test("somebody else still finds the room full", async () => {
  await join();
  const third = await town.openPlayer(ids.third);
  await third.fill("#room-code", "ABC234");
  await third.click("#join-room:enabled");
  await third.waitForFunction(() => document.querySelector(".lobby-message")?.textContent.includes("already full"));
  assert.equal(town.room().guest_id, ids.guest);
  await third.context().close();
});

test("the guest who is back does not search in Quick Game when the host closes the room", async () => {
  await join();
  await reload(guest);
  await inRoom(guest);
  await host.click("#leave-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".lobby-message")?.textContent === "The host left the room.");
  await staysOut(guest);
  assert.equal(town.queue.size, 0);
});

test("CREATE ROOM leads back to the room when the page is still looking for it", async () => {
  await join();
  await host.reload();
  const release = town.holdRead(ids.host);
  await host.click('[data-page="multiplayer"]');
  await Promise.race([release.sent, host.waitForTimeout(4000).then(() => { throw new Error("The page does not look for the room."); })]);
  await host.click("#create-room:enabled");
  await host.waitForTimeout(300);
  release();
  await inRoom(host);
  assert.equal(town.room().guest_id, ids.guest);
  assert.equal(await host.locator(".lobby-message").innerText(), "You still have your seat in room ABC234. Leave it to open or join another one.");
  assert.deepEqual(town.errors, []);
});

test("the way back does not need the Quick Game queue", async () => {
  await join();
  town.queueFails = true;
  for (const player of [host, guest]) {
    await reload(player);
    await inRoom(player);
  }
  assert.deepEqual(town.errors, []);
});
