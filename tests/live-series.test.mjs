// Two pages play a live Showdown Series against each other. The rooms live in
// this file: it answers the Supabase requests and sends the room updates, so
// nothing leaves the machine.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const supabase = "https://test.supabase.co";
const ids = { host: "11111111-1111-4111-8111-111111111111", guest: "22222222-2222-4222-8222-222222222222" };
let outDir, server, browser, url, room, listeners, host, guest, errors;

before(async () => {
  process.env.VITE_SUPABASE_URL = supabase;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "test-key";
  outDir = await fs.mkdtemp(path.join(os.tmpdir(), "high-noon-"));
  await build({ root, logLevel: "error", build: { outDir, emptyOutDir: true } });
  server = await preview({ root, logLevel: "error", build: { outDir }, preview: { port: 0, host: "127.0.0.1" } });
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
});
after(async () => {
  await browser?.close();
  await server?.close();
  if (outDir) await fs.rm(outDir, { recursive: true, force: true });
});

function sendRoom() {
  const columns = Object.keys(room).map(name => ({ name, type: name === "round_state" ? "jsonb" : "text" }));
  for (const { socket, topic } of listeners) socket.send(JSON.stringify([null, null, topic, "postgres_changes", {
    ids: [1], data: { type: "UPDATE", schema: "public", table: "duel_rooms", commit_timestamp: new Date().toISOString(), columns, record: room, old_record: {}, errors: null },
  }]));
}

async function openPlayer(id) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    delete window.RTCPeerConnection;
    // Decides the drawn test: the number is its place in the series deck.
    window.nextTest = 0;
    Math.random = () => window.nextTest / 5 + 0.01;
  });
  await page.routeWebSocket(/test\.supabase\.co/, socket => socket.onMessage(message => {
    const [joinRef, ref, topic, event, payload] = JSON.parse(message);
    let response = {};
    if (event === "phx_join") {
      response = { postgres_changes: payload.config.postgres_changes.map((change, index) => ({ id: index + 1, ...change })) };
      if (topic.includes("duel-room-")) listeners.push({ socket, topic });
    }
    if (event === "phx_leave") listeners = listeners.filter(listener => listener.socket !== socket || listener.topic !== topic);
    socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response }]));
  }));
  await page.route(`${supabase}/**`, async route => {
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const { pathname } = new URL(request.url());
    const user = { id, aud: "authenticated", role: "authenticated", is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
    const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: id, exp: expires })}.${part("signature")}`;
    let json = [];
    if (pathname === "/auth/v1/signup") json = { access_token: token, refresh_token: "refresh", token_type: "bearer", expires_in: 3600, expires_at: expires, user };
    else if (pathname === "/auth/v1/user") json = user;
    else if (pathname === "/rest/v1/duel_rooms") {
      const sent = request.postDataJSON();
      if (request.method() === "POST") room = { guest_id: null, created_at: new Date().toISOString(), ...sent, code: "ABC234" };
      if (request.method() === "PATCH") { room = { ...room, ...sent }; sendRoom(); }
      json = room;
    }
    return route.fulfill({ status: 200, headers, json });
  });
  await page.goto(url);
  await page.click('[data-page="multiplayer"]');
  return page;
}

beforeEach(async () => {
  room = undefined; listeners = []; errors = [];
  host = await openPlayer(ids.host);
  guest = await openPlayer(ids.guest);
});
afterEach(async () => { await host?.context().close(); await guest?.context().close(); });

const quickDraw = 0, wordDuel = 1;
async function startSeries(firstTest) {
  for (const player of [host, guest]) await player.evaluate(value => { window.nextTest = value; }, firstTest);
  await host.selectOption("#room-mode", "showdown-series");
  await host.click("#create-room");
  await host.waitForSelector("#ready-room:enabled");
  await guest.fill("#room-code", "ABC234");
  await guest.click("#join-room");
  await guest.waitForSelector("#ready-room:enabled");
  await host.click("#ready-room");
  await guest.waitForFunction(() => document.querySelector(".slots small")?.textContent === "READY");
  await guest.click("#ready-room");
  for (const player of [host, guest]) await player.waitForSelector(".duel");
}
const wins = async player => (await player.locator(".series-hud .series-score b").allInnerTexts()).join(":");

for (const winner of ["guest", "host"]) test(`the ${winner} wins a round and deals the next one, up to three wins`, async () => {
  await startSeries(quickDraw);
  const [first, second] = winner === "guest" ? [guest, host] : [host, guest];
  for (let round = 1; round <= 3; round++) {
    // The other one draws too early and loses the round.
    await second.click("#shot-button");
    if (round === 3) break;
    await first.waitForSelector("#next-round", { timeout: 5000 });
    assert.equal(await wins(first), `${round}:0`);
    assert.equal(await wins(second), `0:${round}`);
    assert.equal(await second.locator("#next-round, #result-next").count(), 0);
    await first.click("#next-round");
    for (const player of [first, second]) await player.waitForFunction(number => document.querySelector(".series-hud")?.textContent.includes(`ROUND 0${number}`), round + 1);
  }
  for (const player of [first, second]) await player.waitForSelector(".series-champion", { timeout: 5000 });
  assert.match(await first.locator(".series-champion h1").innerText(), /CHAMPION/);
  assert.match(await second.locator(".series-champion h1").innerText(), /YOUR RIVAL/);
  assert.deepEqual(errors, []);
});

test("the word can be typed at once in a Word Duel round", async () => {
  await startSeries(wordDuel);
  for (const player of [host, guest]) {
    await player.waitForSelector("#word-input", { timeout: 12000 });
    await player.waitForFunction(() => document.activeElement?.id === "word-input", undefined, { timeout: 1000 });
  }
});

test("a half-typed word stays when the rival is done first", async () => {
  await startSeries(wordDuel);
  for (const player of [host, guest]) await player.waitForSelector("#word-input", { timeout: 12000 });
  const word = await guest.locator(".duel h1").innerText();
  await guest.fill("#word-input", word.slice(0, 2));
  await host.fill("#word-input", word);
  await host.press("#word-input", "Enter");
  await guest.waitForFunction(() => /RIVAL \d+ MS/.test(document.querySelector(".multiplayer-score")?.textContent ?? ""));
  assert.equal(await guest.inputValue("#word-input", { timeout: 500 }), word.slice(0, 2));
});
