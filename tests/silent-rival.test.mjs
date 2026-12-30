// The rival closes his tab for good in the middle of a round, so his action never comes. The one who waits for it
// is offered to leave the room after a while. The round stays open for a rival who only takes long to come back.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { createTown, ids, startGame } from "./town.mjs";

let game, town, host, guest;

before(async () => { game = await startGame(); });
after(async () => { await game?.stop(); });
beforeEach(() => { town = createTown(game); });
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const shared = () => town.room().round_state.round;
const leave = "#leave-duel";

async function begin(mode, opened) {
  host = await town.openPlayer(ids.host);
  guest = await town.openPlayer(ids.guest);
  await host.selectOption("#room-mode", mode);
  await host.click("#create-room:enabled");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector(opened, { timeout: 15000 });
}
const skipTime = (player, ms) => player.evaluate(ms => { const now = Date.now; Date.now = () => now() + ms; }, ms);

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

// left: how long the rival could still act after the player has. Without the host nobody settles a Quick Draw or
// a Word Duel either; without the guest the host does that by himself.
const games = [
  { mode: "bottle-shot", opened: "[data-bottle-id]", act: player => skipTime(player, 31000), left: 0, who: ["host", "guest"] },
  { mode: "rock-paper-scissors", opened: "[data-rps-choice]:enabled", act: player => player.click('[data-rps-choice="paper"]'), left: 7000, who: ["host", "guest"] },
  { mode: "trail-trace", opened: "#trail-canvas:not([data-disabled])", act: trace, left: 0, who: ["host", "guest"] },
  { mode: "original-quick-draw", opened: '.duel[data-phase="draw"]', act: player => player.click("#shot-button"), left: 0, who: ["host"] },
  { mode: "word-duel", opened: '.duel[data-phase="word"]', act: async player => { await player.fill("#word-input", await player.locator(".duel h1").innerText()); await player.press("#word-input", "Enter"); }, left: 0, who: ["host"] },
];
for (const { mode, opened, act, left, who } of games) for (const gone of who) test(`${mode}: the player can leave when the ${gone} is gone for good`, async () => {
  await begin(mode, opened);
  const player = gone === "host" ? guest : host;
  const own = gone === "host" ? "guestAction" : "hostAction";
  await (gone === "host" ? host : guest).context().close();
  await act(player);
  for (let i = 0; i < 40 && !shared()[own]; i++) await player.waitForTimeout(100);
  assert.ok(shared()[own], "the own action is saved");
  // A rival who loads the page again needs a moment.
  await skipTime(player, 8000);
  await player.waitForTimeout(1500);
  assert.equal(await player.locator(leave).count(), 0);
  await skipTime(player, 8000 + left);
  await player.waitForSelector(leave, { timeout: 4000 });
  assert.match(await player.locator("#app").innerText(), /NO WORD FROM YOUR RIVAL/);
  assert.equal(shared().winner, undefined);
  await player.click(leave);
  await player.waitForSelector("#create-room:enabled", { timeout: 4000 });
  assert.equal(await player.locator(".lobby-message").innerText(), "You left the room.");
  if (gone === "host") assert.equal(town.room().guest_id, null);
  else assert.equal(town.room(), undefined);
  assert.deepEqual(town.errors, []);
});

for (const who of ["host", "guest"]) test(`the points of the ${who} still count when he only comes back after that`, async () => {
  await begin("bottle-shot", ".bottle-green");
  const [away, player] = who === "host" ? [host, guest] : [guest, host];
  await away.evaluate(() => document.querySelector(".bottle-green").click());
  await away.goto("about:blank");
  await player.waitForSelector(leave, { timeout: 60000 });
  assert.equal(shared().winner, undefined);
  await away.goto(game.url);
  await away.click('[data-page="multiplayer"]');
  for (const page of [host, guest]) await page.waitForSelector(".result-panel", { timeout: 8000 });
  assert.equal(shared()[`${who}Action`].score, 10);
  assert.equal(shared().winner, who);
  assert.doesNotMatch(await player.locator("#app").innerText(), /NO WORD FROM YOUR RIVAL/);
  assert.deepEqual(town.errors, []);
});

test("nothing is offered to a player who has not acted himself", async () => {
  await begin("trail-trace", "#trail-canvas:not([data-disabled])");
  await trace(guest);
  for (let i = 0; i < 40 && !shared().guestAction; i++) await host.waitForTimeout(100);
  await skipTime(host, 60000);
  await host.waitForTimeout(1500);
  assert.equal(await host.locator(leave).count(), 0);
  await trace(host);
  await host.waitForSelector(".result-panel", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});
