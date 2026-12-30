// The countdown of a live Rock Paper Scissors round redraws the page. The signs under the mouse must hold still
// meanwhile: a new button starts its hover movement from the beginning.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

test("a sign under the mouse is only redrawn when the countdown shows another second", async () => {
  town = createTown(game);
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", "rock-paper-scissors");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY");
  await guest.click("#ready-room:enabled");
  await guest.waitForSelector("[data-rps-choice]:enabled", { timeout: 9000 });
  await guest.hover('[data-rps-choice="paper"]');
  const seen = await guest.evaluate(() => new Promise(resolve => {
    const signs = new Set(), notes = new Set();
    const timer = setInterval(() => {
      signs.add(document.querySelector('[data-rps-choice="paper"]'));
      notes.add(document.querySelector(".rps-game .waiting-note").textContent);
    }, 10);
    setTimeout(() => { clearInterval(timer); resolve({ signs: signs.size, notes: notes.size }); }, 3000);
  }));
  assert.ok(seen.notes >= 3, `the countdown runs: ${seen.notes}`);
  assert.ok(seen.signs <= seen.notes, `${seen.signs} buttons for ${seen.notes} seconds`);
  await guest.click('[data-rps-choice="paper"]');
  await host.click('[data-rps-choice="rock"]');
  for (const player of [host, guest]) await player.waitForSelector(".result-panel", { timeout: 6000 });
  assert.equal(town.room().round_state.round.winner, "guest");
  assert.deepEqual(town.errors, []);
});
