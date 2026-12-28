// The game in headless Chrome with a stand-in for Supabase: this file keeps the
// room and the Quick Game queue, answers the requests and sends the updates, so
// nothing leaves the machine.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const supabase = "https://test.supabase.co";
export const ids = { host: "11111111-1111-4111-8111-111111111111", guest: "22222222-2222-4222-8222-222222222222" };

export async function startGame() {
  process.env.VITE_SUPABASE_URL = supabase;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "test-key";
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "high-noon-"));
  await build({ root, logLevel: "error", build: { outDir, emptyOutDir: true } });
  const server = await preview({ root, logLevel: "error", build: { outDir }, preview: { port: 0, host: "127.0.0.1" } });
  const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"] });
  return {
    browser,
    url: server.resolvedUrls.local[0],
    async stop() {
      await browser.close();
      await server.close();
      await fs.rm(outDir, { recursive: true, force: true });
    },
  };
}

// One room and one queue, shared by the players opened here.
export function createTown({ browser, url }) {
  const town = { errors: [], queue: new Map(), queueFails: false, openPlayer };
  let room, listeners = [];

  function sendRoom() {
    const columns = Object.keys(room).map(name => ({ name, type: name === "round_state" ? "jsonb" : "text" }));
    for (const { socket, topic } of listeners) socket.send(JSON.stringify([null, null, topic, "postgres_changes", {
      ids: [1], data: { type: "UPDATE", schema: "public", table: "duel_rooms", commit_timestamp: new Date().toISOString(), columns, record: room, old_record: {}, errors: null },
    }]));
  }

  async function openPlayer(id) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", error => town.errors.push(error.message));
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
      let status = 200, json = [];
      if (pathname === "/auth/v1/signup") json = { access_token: token, refresh_token: "refresh", token_type: "bearer", expires_in: 3600, expires_at: expires, user };
      else if (pathname === "/auth/v1/user") json = user;
      else if (pathname === "/rest/v1/duel_rooms") {
        const sent = request.postDataJSON();
        if (request.method() === "POST") room = { guest_id: null, created_at: new Date().toISOString(), ...sent, code: "ABC234" };
        if (request.method() === "PATCH") { room = { ...room, ...sent }; sendRoom(); }
        json = room;
      }
      else if (pathname === "/rest/v1/rpc/request_quick_match") {
        town.queue.set(id, { user_id: id, mode: request.postDataJSON().p_mode, room_code: null, created_at: new Date().toISOString(), matched_at: null });
        json = null;
      }
      else if (pathname === "/rest/v1/rpc/cancel_quick_match") { town.queue.delete(id); json = null; }
      else if (pathname === "/rest/v1/quick_match_queue") {
        if (town.queueFails) { status = 400; json = { message: "The queue is closed." }; }
        else json = town.queue.has(id) ? [town.queue.get(id)] : [];
      }
      return route.fulfill({ status, headers, contentType: "application/json", body: JSON.stringify(json) });
    });
    await page.goto(url);
    await page.click('[data-page="multiplayer"]');
    return page;
  }

  return town;
}
