// Builds the game with a made-up Supabase project and opens it in headless
// Chrome. Nothing leaves the machine: every Supabase request is answered here.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, afterEach, test } from "node:test";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const supabase = "https://test.supabase.co";
const userId = "11111111-1111-4111-8111-111111111111";
let outDir, server, browser, page, url, scripts, calls, errors;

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

beforeEach(async () => {
  page = await browser.newPage();
  scripts = []; calls = []; errors = [];
  page.on("request", request => { if (request.resourceType() === "script") scripts.push(request.url()); });
  page.on("pageerror", error => errors.push(error.message));
  await page.routeWebSocket(/test\.supabase\.co/, () => undefined);
  await page.route(`${supabase}/**`, async route => {
    const request = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const { pathname } = new URL(request.url());
    calls.push(`${request.method()} ${pathname}`);
    const user = { id: userId, aud: "authenticated", role: "authenticated", is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
    const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: userId, exp: expires })}.${part("signature")}`;
    let json = [];
    if (pathname === "/auth/v1/signup") json = { access_token: token, refresh_token: "refresh", token_type: "bearer", expires_in: 3600, expires_at: expires, user };
    else if (pathname === "/auth/v1/user") json = user;
    else if (pathname === "/rest/v1/duel_rooms") {
      const sent = request.postDataJSON() ?? {};
      json = { code: "ABC234", host_id: userId, guest_id: null, mode: "original-quick-draw", status: "lobby", round_state: sent.round_state ?? {}, created_at: new Date().toISOString() };
    }
    return route.fulfill({ status: 200, headers, json });
  });
});
afterEach(() => page.close());

test("the menu and solo games do not download the multiplayer client", async () => {
  await page.goto(url);
  await page.click('[data-page="mode-select"]');
  await page.click("#start-ai-duel");
  await page.waitForSelector(".duel");
  assert.equal(scripts.length, 1, scripts.join("\n"));
  const size = (await (await fetch(scripts[0])).text()).length;
  assert.ok(size < 120_000, `the first script is ${size} bytes, is the Supabase client back in it?`);
  assert.deepEqual(calls, []);
  assert.deepEqual(errors, []);
});

test("multiplayer downloads it once, signs in and opens a room", async () => {
  await page.goto(url);
  await page.click('[data-page="multiplayer"]');
  await page.click("#create-room");
  await page.waitForFunction(() => document.body.textContent.includes("ABC234"));
  assert.equal(scripts.length, 2, scripts.join("\n"));
  assert.ok(calls.includes("POST /auth/v1/signup"), calls.join("\n"));
  assert.ok(calls.includes("POST /rest/v1/duel_rooms"), calls.join("\n"));
  assert.deepEqual(errors, []);
});

test("a failed download is explained and solo play still works", async () => {
  await page.goto(url);
  await page.route("**/assets/*.js", route => route.abort());
  await page.click('[data-page="multiplayer"]');
  await page.waitForFunction(() => document.body.textContent.includes("Multiplayer could not be loaded"));
  await page.click('[data-page="mode-select"]');
  await page.click("#start-ai-duel");
  await page.waitForSelector(".duel");
  assert.deepEqual(errors, []);
});
