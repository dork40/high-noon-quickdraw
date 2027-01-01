// The game in headless Chrome with a stand-in for Supabase: this file keeps the
// room and the Quick Game queue, answers the requests and sends the updates, so
// nothing leaves the machine.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const supabase = "https://test.supabase.co";
export const ids = { host: "11111111-1111-4111-8111-111111111111", guest: "22222222-2222-4222-8222-222222222222", third: "33333333-3333-4333-8333-333333333333" };

export const authority = "https://authority.test";

// relay: with an address for the TURN credentials, which openPlayer answers.
export async function startGame({ relay = false } = {}) {
  if (relay) process.env.VITE_AUTHORITY_URL = authority;
  process.env.VITE_SUPABASE_URL = supabase;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "test-key";
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "high-noon-"));
  await build({ root, logLevel: "error", build: { outDir, emptyOutDir: true } });
  const server = await preview({ root, logLevel: "error", build: { outDir }, preview: { port: 0, host: "127.0.0.1" } });
  const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio", "--disable-features=WebRtcHideLocalIpsWithMdns", "--allow-loopback-in-peer-connection"] });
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

// The Supabase client packs a broadcast: seven bytes (the kind, five lengths, the
// encoding), then the texts with these lengths, then the payload as JSON.
function readBroadcast(message) {
  let place = 7;
  const [joinRef, ref, topic, event] = [...message.subarray(1, 6)].map(length => message.toString("utf8", place, place += length));
  return [joinRef, ref, topic, "broadcast", { type: "broadcast", event, payload: JSON.parse(message.toString("utf8", place)) }];
}

// One room and one queue, shared by the players opened here.
export function createTown({ browser, url }) {
  const town = { errors: [], queue: new Map(), queueFails: false, readTogether: false, writeTogether: false, holdWrite, holdJoin, holdRead, holdSearch, holdCancel, holdAnswer, holdUpdates, cutLine, holdListening, mute, openPlayer, room: () => room };
  let room, listeners = [], readers = [], writers = [], heldAnswer, heldUpdates, heldListening, lines = [], matchCount = 0;
  const held = new Map(), cut = new Set(), muted = new Set();

  // Whether the request is about the room there is, and not about one that is gone or has another guest.
  function isAsked(query) {
    return Boolean(room) && ["code", "guest_id"].every(name => !query.get(name)?.startsWith("eq.") || query.get(name) === `eq.${room[name]}`);
  }
  // The filters on the round, such as round_state->round->winner=is.null, or on the whole state.
  function matches(query) {
    if (!isAsked(query)) return false;
    const state = query.get("round_state");
    if (state && !isDeepStrictEqual(JSON.parse(state.replace(/^eq\./, "")), room.round_state)) return false;
    return [...query].filter(([name]) => name.startsWith("round_state->")).every(([name, wanted]) => {
      const value = name.split(/->>?/).slice(1).reduce((part, key) => part?.[key], room.round_state);
      return wanted === "is.null" ? value === undefined : wanted === `eq.${value}`;
    });
  }
  // Holds the next read of the room until the other player reads it too.
  function readTogether() {
    if (!town.readTogether) return;
    return new Promise(resolve => {
      readers.push(resolve);
      if (readers.length < 2) return;
      town.readTogether = false;
      for (const release of readers.splice(0)) release();
    });
  }

  // Holds the next change of the room until the other player sends one too.
  function writeTogether() {
    if (!town.writeTogether) return;
    return new Promise(resolve => {
      writers.push(resolve);
      if (writers.length < 2) return;
      town.writeTogether = false;
      for (const release of writers.splice(0)) release();
    });
  }

  // Keeps the next change by this player, or the next few, on its way until the returned function is called.
  // Its "sent" is done as soon as the player has sent the first one.
  function holdWrite(id, count = 1) { return holdRequest(id, "change", count); }
  // The same for the next attempt to take the open seat.
  function holdJoin(id) { return holdRequest(id, "join", 1); }
  // The same for the next look at the room, which then shows the room as it is when the function is called.
  function holdRead(id) { return holdRequest(id, "read", 1); }
  // The same for the next request for a Quick Game, and for the next attempt to leave the queue.
  function holdSearch(id) { return holdRequest(id, "search", 1); }
  function holdCancel(id) { return holdRequest(id, "cancel", 1); }
  function holdRequest(id, kind, count) {
    let release, onSent;
    const wait = new Promise(resolve => { release = resolve; });
    release.sent = new Promise(resolve => { onSent = resolve; });
    held.set(`${kind} ${id}`, { wait, onSent, count });
    return release;
  }
  function delivery(id, kind = "change") {
    const request = held.get(`${kind} ${id}`);
    if (!request) return;
    if (!--request.count) held.delete(`${kind} ${id}`);
    request.onSent();
    return request.wait;
  }

  // Makes the next change by this player at once, but keeps the answer to it until the returned function is called.
  // The same goes for the next "read" of the room, the next look at the own place in the "queue" or the next
  // "match", the request for a Quick Game.
  // Its "ready" is done as soon as the answer waits.
  function holdAnswer(id, kind = "change") {
    let release, onReady;
    const wait = new Promise(resolve => { release = resolve; });
    release.ready = new Promise(resolve => { onReady = resolve; });
    heldAnswer = { id, kind, wait, onReady };
    return release;
  }
  function answer(id, kind = "change") {
    if (heldAnswer?.id !== id || heldAnswer.kind !== kind) return;
    const { wait, onReady } = heldAnswer;
    heldAnswer = undefined;
    onReady();
    return wait;
  }

  // Keeps the updates for this player, who still gets the answers. The returned function sends them on, in order;
  // with a number only so many of them.
  function holdUpdates(id) {
    const waiting = [];
    heldUpdates = { id, waiting };
    return (count = Infinity) => {
      if (count === Infinity) heldUpdates = undefined;
      for (const send of waiting.splice(0, count)) send();
    };
  }

  // Interrupts the channel of this player, who still reaches the database, until the returned function is called.
  // The page tries again by itself, first after a second. What changes until then is not sent later either.
  function cutLine(id) {
    cut.add(id);
    const own = lines.filter(line => line.id === id);
    lines = lines.filter(line => line.id !== id);
    listeners = listeners.filter(listener => listener.id !== id);
    for (const { socket } of own) void socket.close({ code: 3000, reason: "interrupted" });
    return () => { cut.delete(id); };
  }

  // The rival hears nothing from this player over the channel, until the returned function is called.
  function mute(id) {
    muted.add(id);
    return () => { muted.delete(id); };
  }

  // Supabase answers a join before it follows the table. This keeps the player's next channel in between
  // until the returned function is called. Its "joined" is done as soon as the join is answered.
  function holdListening(id) {
    let release, onJoined;
    const wait = new Promise(resolve => { release = resolve; });
    release.joined = new Promise(resolve => { onJoined = resolve; });
    heldListening = { id, wait, onJoined };
    return release;
  }
  async function listen(socket, topic, id) {
    if (heldListening?.id === id) {
      const { wait, onJoined } = heldListening;
      heldListening = undefined;
      onJoined();
      await wait;
    }
    listeners.push({ socket, topic, id });
    socket.send(JSON.stringify([null, null, topic, "system", { channel: topic, extension: "postgres_changes", message: "Subscribed to PostgreSQL", status: "ok" }]));
  }

  function sendRoom(type) { send("duel_rooms", room, listeners.filter(({ topic }) => topic.includes("duel-room-")), type); }
  function send(table, record, to, type = "UPDATE") {
    const columns = Object.keys(record).map(name => ({ name, type: name === "round_state" ? "jsonb" : "text" }));
    for (const { socket, topic, id } of to) {
      const update = JSON.stringify([null, null, topic, "postgres_changes", {
        ids: [1], data: { type, schema: "public", table, commit_timestamp: new Date().toISOString(), columns, record, old_record: {}, errors: null },
      }]);
      if (heldUpdates?.id === id) heldUpdates.waiting.push(() => socket.send(update));
      else socket.send(update);
    }
  }

  // Like request_quick_match in the README: whoever waits for the same game gets a room with this player.
  // Only the one who waited has a place in the queue then, the other one never gets one.
  function matchPlayers(id, mode) {
    const own = town.queue.get(id);
    if (own?.room_code) return room;
    if (own?.mode === mode) return null;
    town.queue.delete(id);
    const created_at = new Date().toISOString();
    const rival = [...town.queue.values()].find(entry => entry.mode === mode && !entry.room_code);
    if (!rival) { town.queue.set(id, { user_id: id, mode, room_code: null, created_at, matched_at: null }); return null; }
    room = { code: `QCK${234 + matchCount++}`, host_id: rival.user_id, guest_id: id, mode, status: "lobby", round_state: { hostReady: false, guestReady: false }, created_at };
    changeEntry(rival.user_id, { room_code: room.code, matched_at: created_at });
    return room;
  }
  // Like cancel_quick_match: it is too late for a player who has been matched already.
  function cancelMatch(id) {
    if (town.queue.get(id)?.room_code) return room;
    town.queue.delete(id);
    return null;
  }
  function changeEntry(id, values) {
    const entry = { ...town.queue.get(id), ...values };
    town.queue.set(id, entry);
    send("quick_match_queue", entry, listeners.filter(({ topic }) => topic.endsWith(`quick-match-${id}`)));
  }
  // The queue refers to the room with "on delete set null", so the one who had waited for the match waits again.
  function closeRoom() {
    sendRoom("DELETE");
    for (const entry of [...town.queue.values()]) if (entry.room_code === room.code) changeEntry(entry.user_id, { room_code: null });
    room = undefined;
  }

  // direct: with the direct connection between the browsers, but without a server outside.
  // clockAhead: how many milliseconds the clock of this player is ahead.
  // relayDelay: the player has a ticket for the TURN server and gets the credentials after so many milliseconds.
  // unreachable: the rival never hears the addresses of this player.
  // unanswered: nobody answers when this player asks for the host's clock over the channel, as with a host whose page
  // is from before that.
  async function openPlayer(id, { direct = false, clockAhead = 0, relayDelay, unreachable = false, unanswered = false } = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", error => town.errors.push(error.message));
    await page.addInitScript(({ direct, clockAhead }) => {
      if (direct) {
        const Connection = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Connection { constructor() { super({ iceServers: [] }); } };
      } else delete window.RTCPeerConnection;
      const RealDate = Date;
      window.Date = class extends RealDate {
        constructor(...values) { if (values.length) super(...values); else super(RealDate.now() + clockAhead); }
        static now() { return RealDate.now() + clockAhead; }
      };
      // Decides the drawn test: the number is its place in the series deck.
      window.nextTest = 0;
      Math.random = () => window.nextTest / 5 + 0.01;
    }, { direct, clockAhead });
    if (relayDelay !== undefined) {
      await page.addInitScript(() => sessionStorage.setItem("high-noon-turn-ticket", "ticket"));
      await page.route(`${authority}/**`, async route => {
        const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
        if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        await new Promise(resolve => setTimeout(resolve, relayDelay));
        return route.fulfill({ headers, json: { iceServers: [{ urls: "stun:127.0.0.1:9" }], expiresAt: new Date(Date.now() + 60000).toISOString() } });
      });
    }
    await page.routeWebSocket(/test\.supabase\.co/, socket => {
      if (cut.has(id)) { void socket.close({ code: 3000, reason: "interrupted" }); return; }
      lines.push({ socket, id });
      socket.onMessage(message => {
        const [joinRef, ref, topic, event, payload] = typeof message === "string" ? JSON.parse(message) : readBroadcast(message);
        if (event === "broadcast" && !muted.has(id) && !(unreachable && payload.payload.type === "ice") && !(unanswered && payload.payload.type === "clock-ping")) {
          for (const listener of listeners) if (listener.socket !== socket && listener.topic === topic) listener.socket.send(JSON.stringify([null, null, topic, event, payload]));
        }
        let response = {};
        if (event === "phx_join") {
          response = { postgres_changes: payload.config.postgres_changes.map((change, index) => ({ id: index + 1, ...change })) };
        }
        if (event === "phx_leave") listeners = listeners.filter(listener => listener.socket !== socket || listener.topic !== topic);
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response }]));
        if (event === "phx_join") void listen(socket, topic, id);
      });
    });
    await page.route(`${supabase}/**`, async route => {
      const request = route.request();
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      const { pathname, searchParams } = new URL(request.url());
      const user = { id, aud: "authenticated", role: "authenticated", is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
      const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
      const expires = Math.floor(Date.now() / 1000) + 3600;
      const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: id, exp: expires })}.${part("signature")}`;
      let status = 200, json = [];
      if (pathname === "/auth/v1/signup") json = { access_token: token, refresh_token: "refresh", token_type: "bearer", expires_in: 3600, expires_at: expires, user };
      else if (pathname === "/auth/v1/user") json = user;
      else if (pathname === "/rest/v1/duel_rooms") {
        const sent = request.postDataJSON();
        if (request.method() === "PATCH") { await writeTogether(); await delivery(id, sent.guest_id ? "join" : "change"); }
        if (request.method() === "GET") await delivery(id, "read");
        if (request.method() === "POST") room = { guest_id: null, created_at: new Date().toISOString(), ...sent, code: "ABC234" };
        const found = request.method() === "PATCH" ? matches(searchParams) : isAsked(searchParams);
        if (request.method() === "PATCH" && found) { room = { ...room, ...sent }; sendRoom(); }
        if (request.method() === "DELETE" && found) closeRoom();
        json = found ? [room] : [];
        if (request.headers().accept?.includes("pgrst.object")) {
          if (found) json = room;
          else { status = 406; json = { code: "PGRST116", message: "Cannot coerce the result to a single JSON object" }; }
        }
        if (request.method() === "GET") { await readTogether(); await answer(id, "read"); }
        if (request.method() === "PATCH" && found) await answer(id);
      }
      else if (pathname === "/rest/v1/rpc/leave_duel_room") {
        if (town.oldDatabase) { status = 404; json = { code: "PGRST202", message: "Could not find the function" }; }
        else {
          await writeTogether(); await delivery(id);
          if (room?.guest_id === id && room.code === request.postDataJSON().p_code) {
            room = { ...room, guest_id: null, status: "lobby", round_state: { ...room.round_state, guestReady: false } };
            sendRoom();
          }
          json = null;
          await answer(id);
        }
      }
      else if (pathname === "/rest/v1/rpc/request_quick_match") {
        await delivery(id, "search");
        json = matchPlayers(id, request.postDataJSON().p_mode);
        await answer(id, "match");
      }
      else if (pathname === "/rest/v1/rpc/cancel_quick_match") { await delivery(id, "cancel"); json = cancelMatch(id); }
      else if (pathname === "/rest/v1/quick_match_queue") {
        if (town.queueFails) { status = 400; json = { message: "The queue is closed." }; }
        else json = town.queue.has(id) ? [town.queue.get(id)] : [];
        await answer(id, "queue");
      }
      return route.fulfill({ status, headers, contentType: "application/json", body: JSON.stringify(json) });
    });
    await page.goto(url);
    await page.click('[data-page="multiplayer"]');
    return page;
  }

  return town;
}
