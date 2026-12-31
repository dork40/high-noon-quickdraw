// Something comes from the rival, or the channel is interrupted, while a player holds a button down. The page may only draw the button again after the
// release, or the browser drops the click.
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
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room:enabled");
  await guest.waitForSelector("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots b")[1].textContent !== "OPEN SEAT");
});
afterEach(async () => { for (const player of [host, guest]) await player?.context().close(); });

const shared = () => town.room().round_state.round;
const sign = name => `[data-rps-choice="${name}"]:enabled`;
const named = name => name === "guest" ? [guest, host] : [host, guest];
async function begin() {
  await guest.click("#ready-room:enabled");
  await host.waitForFunction(() => document.querySelectorAll(".slots small")[1].textContent === "READY");
  await host.click("#ready-room:enabled");
  for (const player of [host, guest]) await player.waitForSelector(sign("paper"), { timeout: 15000 });
}
async function hold(player, selector, options) {
  await player.hover(selector);
  await player.mouse.down(options);
}

for (const name of ["guest", "host"]) test(`the sign of the ${name} counts although his rival chooses during the click`, async () => {
  await begin();
  const [player, rival] = named(name);
  await hold(player, sign("paper"));
  await rival.click(sign("rock"));
  await player.waitForTimeout(500);
  await player.mouse.up();
  for (const page of [host, guest]) await page.waitForSelector(".result-panel", { timeout: 3000 });
  assert.equal(shared()[`${name}Action`].choice, "paper");
  assert.equal(shared().winner, name);
  assert.deepEqual(town.errors, []);
});

for (const name of ["guest", "host"]) test(`READY UP of the ${name} counts although his rival is ready during the click`, async () => {
  const [player, rival] = named(name);
  await hold(player, "#ready-room:enabled");
  await rival.click("#ready-room:enabled");
  await player.waitForTimeout(500);
  await player.mouse.up();
  for (const page of [host, guest]) await page.waitForSelector(".rps-game", { timeout: 6000 });
  assert.deepEqual(town.errors, []);
});

test("what the rival did shows up after a release beside the button", async () => {
  await hold(guest, "#ready-room:enabled");
  await host.click("#ready-room:enabled");
  await guest.waitForTimeout(500);
  await guest.mouse.move(5, 5);
  await guest.mouse.up();
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY", undefined, { timeout: 2000 });
  assert.equal(town.room().round_state.guestReady, false);
});

for (const name of ["guest", "host"]) test(`the duel is gone at once when the rival of the ${name} leaves during the click`, async () => {
  await begin();
  const [player, rival] = named(name);
  await hold(player, sign("paper"));
  await rival.click('[data-page="multiplayer"]');
  await rival.click("#leave-room:enabled");
  await player.waitForSelector(".lobby", { timeout: 3000 });
  await player.mouse.up();
  await player.waitForTimeout(300);
  assert.match(await player.locator(".lobby").innerText(), name === "guest" ? /The host left the room/ : /Your rival left the room/);
  assert.deepEqual(town.errors, []);
});

test("the page goes on after a click with the right button", async () => {
  await guest.evaluate(() => { for (const type of ["pointerup", "mouseup"]) window.addEventListener(type, event => event.stopImmediatePropagation(), true); });
  await hold(guest, "#ready-room:enabled", { button: "right" });
  await host.click("#ready-room:enabled");
  await guest.waitForFunction(() => document.querySelector(".slots small").textContent === "READY", undefined, { timeout: 2000 });
});

const reported = player => player.waitForFunction(() => document.querySelector(".lobby-message").textContent.startsWith("Realtime connection failed"), undefined, { timeout: 2000 });
async function counted(name) {
  await named(name)[0].waitForFunction(() => document.querySelector("#ready-room")?.textContent === "NOT READY", undefined, { timeout: 3000 });
  assert.equal(town.room().round_state[`${name}Ready`], true);
  assert.deepEqual(town.errors, []);
}

for (const name of ["guest", "host"]) test(`READY UP of the ${name} counts although the channel is interrupted during the click`, async () => {
  const [player] = named(name);
  await hold(player, "#ready-room:enabled");
  town.cutLine(ids[name]);
  await player.waitForTimeout(500);
  await player.mouse.up();
  await counted(name);
});

for (const name of ["guest", "host"]) test(`READY UP of the ${name} counts although the interruption ends during the click`, async () => {
  const [player] = named(name);
  const restore = town.cutLine(ids[name]);
  await reported(player);
  const listen = town.holdListening(ids[name]);
  await hold(player, "#ready-room:enabled");
  restore();
  await listen.joined;
  listen();
  await player.waitForTimeout(500);
  await player.mouse.up();
  await counted(name);
});

test("the interruption is reported after a release beside the button", async () => {
  await hold(guest, "#ready-room:enabled");
  town.cutLine(ids.guest);
  await guest.waitForTimeout(500);
  await guest.mouse.move(5, 5);
  await guest.mouse.up();
  await reported(guest);
  assert.equal(town.room().round_state.guestReady, false);
});
