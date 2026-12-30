// A player still draws his line in Trail Trace when something comes from the rival, such as his score. The page waits
// with that until the player lets go, because a new canvas begins with an empty line.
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
  await host.selectOption("#room-mode", "trail-trace");
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector(open, { timeout: 15000 });
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const open = "#trail-canvas:not([data-disabled])";
const shared = () => town.room().round_state.round;
const score = (player, place) => player.locator(".scoreboard b").nth(place).innerText();

// The trail is drawn in one colour, so it can be followed without knowing the seed.
async function findTrail(player) {
  await player.locator(open).scrollIntoViewIfNeeded();
  return player.locator(open).evaluate(canvas => {
    const box = canvas.getBoundingClientRect(), points = [];
    const { data, width, height } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    for (let x = 0; x < width; x += 8) {
      const rows = [];
      for (let y = 0; y < height; y++) if (data[(y * width + x) * 4 + 3] > 200) rows.push(y);
      if (rows.length) points.push([box.left + x / width * box.width, box.top + (rows[0] + rows[rows.length - 1]) / 2 / height * box.height]);
    }
    return points;
  });
}
async function follow(player, points) { for (const point of points) await player.mouse.move(...point); }
async function begin(player) {
  const points = await findTrail(player), half = Math.floor(points.length / 2);
  await player.mouse.move(...points[0]);
  await player.mouse.down();
  await follow(player, points.slice(0, half));
  return points.slice(half);
}
async function trace(player) {
  await follow(player, await begin(player));
  await player.mouse.up();
}
// How much of the canvas has the colour of the player's own line.
const drawn = player => player.locator("#trail-canvas").evaluate(canvas => {
  const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let at = 0; at < data.length; at += 4) if (data[at] === 223 && data[at + 1] === 87 && data[at + 2] === 63 && data[at + 3] === 255) count++;
  return count;
});
const action = async who => { for (let wait = 0; !shared()[`${who}Action`] && wait < 50; wait++) await host.waitForTimeout(100); return shared()[`${who}Action`]; };

for (const who of ["guest", "host"]) test(`the line of the ${who} stays when his rival finishes first, and the next round begins without one`, async () => {
  const [player, rival] = who === "guest" ? [guest, host] : [host, guest];
  const rest = await begin(player);
  const before = await drawn(player);
  assert.ok(before > 100, `${before} pixels drawn`);
  await trace(rival);
  assert.ok(await action(who === "guest" ? "host" : "guest"));
  await player.waitForTimeout(700);
  assert.equal(await drawn(player), before);
  await follow(player, rest);
  await player.mouse.up();
  assert.ok((await action(who))?.score > 95, `score ${shared()[`${who}Action`]?.score}`);
  for (const page of [host, guest]) await page.waitForSelector("#result-return");
  assert.notEqual(await score(player, 1), "--");

  const last = shared().id;
  await host.click("#next-round");
  for (const page of [host, guest]) await page.waitForSelector(".trace-game h1:text-is('TRACE THE TRAIL')");
  assert.notEqual(shared().id, last);
  for (const page of [host, guest]) assert.equal(await page.locator(open).count(), 0);
  for (const page of [host, guest]) {
    await page.waitForSelector(open, { timeout: 15000 });
    assert.equal(await drawn(page), 0);
    assert.equal(await page.locator(".trace-game h1").innerText(), "TRACE THE TRAIL");
  }
  await trace(host);
  // His score draws the page of the guest again, and that must not happen between looking for the trail and pressing.
  await guest.waitForFunction(() => document.querySelectorAll(".scoreboard b")[1].textContent !== "--");
  await trace(guest);
  for (const page of [host, guest]) await page.waitForSelector("#result-return");
  assert.deepEqual(town.errors, []);
});

test("the score of the rival shows up when a player lets go too early, and he can begin again", async () => {
  await begin(guest);
  await trace(host);
  assert.ok(await action("host"));
  await guest.waitForTimeout(700);
  assert.ok(await drawn(guest) > 100);
  await guest.mouse.up();
  assert.equal(await score(guest, 1), String(shared().hostAction.score));
  assert.equal(await drawn(guest), 0);
  assert.equal(shared().guestAction, undefined);
  await trace(guest);
  for (const page of [host, guest]) await page.waitForSelector("#result-return");
  assert.deepEqual(town.errors, []);
});

test("a player who is drawing still sees at once that the host has closed the room", async () => {
  await begin(guest);
  await host.click('[data-page="multiplayer"]');
  await host.click("#leave-room:enabled");
  await guest.waitForSelector("#create-room", { timeout: 3000 });
  assert.match(await guest.locator(".lobby").innerText(), /The host left the room/);
  await guest.mouse.up();
  await guest.click('[data-page="how-to"]');
  await guest.waitForSelector(".rules");
  assert.deepEqual(town.errors, []);
});
