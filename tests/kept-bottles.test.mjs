// A player who loads the page again during Bottle Shot keeps his points, and a bottle he has broken stays broken.
// Another round, another room and the game against Ash begin at 0.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const shared = () => town.room().round_state.round;
const score = async player => Number.parseInt(await player.locator(".bottle-stats b").nth(1).innerText(), 10);

async function deal() {
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector("[data-bottle-id]", { timeout: 12000 });
}
async function begin() {
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", "bottle-shot");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
  await deal();
}
// The six bottles change every 1.5 seconds, and the page draws them up to 0.25 seconds later. Begin with six new ones.
async function freshBottles(player) {
  const since = Date.now() - Date.parse(shared().startAt);
  await player.waitForTimeout(1500 - since % 1500 + 350);
}
// The bottles are drawn anew four times a second, so shoot from inside the page.
const shoot = (player, selector) => player.evaluate(selector => {
  const bottle = document.querySelector(selector);
  bottle.click();
  return bottle.dataset.bottleId;
}, selector);
const miss = player => player.evaluate(() => document.querySelector(".bottle-range").click());
async function reload(player) {
  await player.reload();
  await player.click('[data-page="multiplayer"]');
  await player.waitForSelector(".bottle-game");
}
const over = player => player.waitForFunction(() => /YOU WIN|YOU LOSE|TIE/.test(document.querySelector(".bottle-game h1")?.textContent ?? ""), null, { timeout: 40000 });

for (const who of ["host", "guest"]) test(`the ${who} keeps his points when he loads the page again, and they are sent at the end`, async () => {
  await begin();
  const player = who === "host" ? host : guest;
  await freshBottles(player);
  await shoot(player, ".bottle-green");
  await shoot(player, ".bottle-blue");
  await shoot(player, ".bottle-red");
  await miss(player);
  await shoot(player, ".bottle-green");
  assert.equal(await score(player), 10);
  await reload(player);
  assert.equal(await score(player), 10);
  // He goes on from there, and again after another time.
  await freshBottles(player);
  await shoot(player, ".bottle-green");
  await reload(player);
  assert.equal(await score(player), 20);
  await over(host);
  assert.equal(shared()[`${who}Action`].score, 20);
  assert.equal(shared().winner, who);
  assert.deepEqual(town.errors, []);
});

test("a broken bottle stays broken after loading the page again", async () => {
  await begin();
  // Loading the page takes a moment, so try again when the six bottles have changed meanwhile.
  for (let attempt = 0; ; attempt++) {
    await freshBottles(guest);
    const id = await shoot(guest, ".bottle-green");
    const wave = Math.floor(id / 6);
    await reload(guest);
    const left = await guest.locator("[data-bottle-id]").evaluateAll(all => all.map(bottle => Number(bottle.dataset.bottleId)));
    if (left.some(other => Math.floor(other / 6) === wave)) {
      assert.equal(left.length, 5);
      assert.ok(!left.includes(Number(id)), `${id} is back`);
      break;
    }
    assert.ok(attempt < 5, "the page never came back in time");
  }
  assert.deepEqual(town.errors, []);
});

test("points of a player who is only back after the end still count", async () => {
  await begin();
  await freshBottles(guest);
  await shoot(guest, ".bottle-green");
  await guest.goto("about:blank");
  await host.waitForTimeout(Math.max(0, Date.parse(shared().endAt) - Date.now()) + 500);
  await guest.goto(game.url);
  await guest.click('[data-page="multiplayer"]');
  await over(host);
  assert.equal(shared().guestAction.score, 10);
  assert.deepEqual(town.errors, []);
});

test("the next round begins at 0 with all its bottles, also after loading the page again", async () => {
  await begin();
  await freshBottles(guest);
  await shoot(guest, ".bottle-green");
  await over(host);
  const first = shared().id;
  await host.click("#next-round:enabled");
  await guest.waitForFunction(() => document.querySelector(".bottle-game h1")?.textContent === "BOTTLE SHOT", null, { timeout: 12000 });
  assert.notEqual(shared().id, first);
  for (const again of [false, true]) {
    if (again) await reload(guest);
    assert.equal(await score(guest), 0);
    assert.equal(await guest.locator("[data-bottle-id]").count(), 6);
  }
  assert.deepEqual(town.errors, []);
});

test("a game against Ash in between has its own points", async () => {
  await begin();
  await freshBottles(guest);
  await shoot(guest, ".bottle-green");
  // The page only finds the room again when Multiplayer is opened.
  await guest.reload();
  await guest.click('[data-page="mode-select"]');
  await guest.click('[data-mode="bottle-shot"]');
  await guest.click("#start-ai-duel");
  await guest.click("#shot-button");
  await guest.waitForSelector("[data-bottle-id]");
  assert.equal(await score(guest), 0);
  assert.equal(await guest.locator("[data-bottle-id]").count(), 6);
  await miss(guest);
  assert.equal(await score(guest), -10);
  await guest.click('[data-page="multiplayer"]');
  await guest.waitForSelector(".bottle-game .eyebrow:text('LIVE')");
  assert.equal(await score(guest), 10);
  assert.deepEqual(town.errors, []);
});

test("a round in another room begins at 0", async () => {
  await begin();
  await freshBottles(guest);
  await shoot(guest, ".bottle-green");
  // The host is gone with his room.
  await host.context().close();
  town = createTown(game);
  host = await town.openPlayer(ids.third);
  // The guest's page still belongs to the first town, so a new one gets what his tab remembers.
  const kept = await guest.evaluate(() => sessionStorage.getItem("high-noon-bottles"));
  await guest.context().close();
  guest = await town.openPlayer(ids.guest);
  await guest.evaluate(kept => { if (kept) sessionStorage.setItem("high-noon-bottles", kept); }, kept);
  for (const player of [host, guest]) {
    await player.selectOption("#quick-match-mode", "bottle-shot");
    await player.click("#quick-game:enabled");
  }
  for (const player of [host, guest]) await player.click("#ready-room:enabled");
  await guest.waitForSelector("[data-bottle-id]", { timeout: 12000 });
  assert.equal(await score(guest), 0);
  assert.equal(await guest.locator("[data-bottle-id]").count(), 6);
  await reload(guest);
  assert.equal(await score(guest), 0);
  assert.deepEqual(town.errors, []);
});
