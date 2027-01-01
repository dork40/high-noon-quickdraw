import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { MultiplayerGameMode, MultiplayerRound, QuickMatchQueueEntry, Room, RoomRoundState, RoomStatus, RpsChoice } from "../types";
import { minimumTrailAccuracy, minimumTrailProgress } from "../game/trail";
import { authority, fetchTurnCredentials } from "./authority";

type RoomRow = {
  code: string;
  host_id: string;
  guest_id: string | null;
  mode: MultiplayerGameMode;
  status: RoomStatus;
  round_state: RoomRoundState | null;
  created_at: string;
};
type QuickMatchQueueRow = {
  user_id: string;
  mode: MultiplayerGameMode;
  room_code: string | null;
  created_at: string;
  matched_at: string | null;
};

export class MultiplayerError extends Error {}
class RoomClosedError extends MultiplayerError { constructor() { super("The host left the room."); } }

export interface MultiplayerService {
  isConfigured(): boolean;
  authenticate(): Promise<string>;
  createRoom(mode?: MultiplayerGameMode): Promise<Room>;
  joinRoom(code: string): Promise<Room>;
  setReady(ready: boolean): Promise<Room>;
  setDisplayName(name: string): Promise<Room>;
  leaveRoom(): Promise<void>;
  // For the host: gives the seat of a guest who is gone to whoever types the code next. A guest who answers keeps it.
  openSeat(): Promise<Room>;
  // For the host: whether the guest's page has not answered for a while.
  guestIsSilent(): boolean;
  onGuestSilence(listener: () => void): void;
  // onRestored: the channel is back after an error. onSeatLost: the host has opened the seat of this guest.
  subscribeToRoom(onRoom: (room: Room | null) => void, onError: (message: string) => void, onRestored: () => void, onSeatLost: () => void): () => void;
  // Quick Game only finds rooms. The page may have one already when an answer comes, so it decides.
  // matched: Quick Game found the room, so it is not a private one.
  enterRoom(room: Room, matched: boolean): void;
  requestQuickMatch(mode: MultiplayerGameMode): Promise<Room | null>;
  restoreQuickMatch(): Promise<{ mode: MultiplayerGameMode; room: Room | null } | null>;
  // The room in which this tab had a seat before the page was loaded again.
  restoreSeat(): Promise<{ room: Room; matched: boolean } | null>;
  cancelQuickMatch(): Promise<Room | null>;
  subscribeToQuickMatch(onMatch: (room: Room) => void, onError: (message: string) => void): () => void;
  startRound(round: MultiplayerRound): Promise<Room>;
  restartSeries(): Promise<Room>;
  submitRoundAction(roundId: string, reactionMs: number, falseStart: boolean, payload?: Partial<{ score: number; progress: number; accuracy: number; reachedEnd: boolean; choice: RpsChoice }>): Promise<Room>;
  resolveRound(roundId: string, allowSingleReaction?: boolean): Promise<Room>;
  sendLiveAction(event: { roundId: string; reactionMs: number; falseStart: boolean; payload?: Partial<{ score: number; progress: number; accuracy: number; reachedEnd: boolean; choice: RpsChoice }> }): boolean;
  onLiveEvent(listener: (event: { roundId: string }) => void): () => void;
  // The guest's page knows better than before how far the host's clock is off.
  onClock(listener: () => void): void;
  // Whether the times of the round can be trusted on this page. After a few seconds without an answer they have to be.
  clocksCompared(): boolean;
  transportStatus(): "connecting" | "connected" | "fallback" | "unavailable";
  turnStatus(): typeof authority.turnStatus;
  localTime(shared: string): number;
  sharedTime(local: number): string;
}

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
let client: SupabaseClient | null = null;
let clientLoading: Promise<SupabaseClient> | undefined;
let room: Room | null = null;
let channel: RealtimeChannel | null = null;
// The code of the room that Quick Game found.
let matchedCode = "";
let quickMatchChannel: RealtimeChannel | null = null;
let localUserId: string | null = null;
let peer: RTCPeerConnection | null = null;
// Names the current attempt to connect, so that late answers to an earlier one are ignored.
let link = "";
// How often in a row a browser has refused a step on the way to the direct connection.
let refusals = 0;
// The host's addresses that arrive while the guest still waits for the TURN credentials.
let earlyCandidates: RTCIceCandidateInit[] = [];
let dataChannel: RTCDataChannel | null = null;
let transport: "connecting" | "connected" | "fallback" | "unavailable" = typeof RTCPeerConnection === "undefined" ? "unavailable" : "fallback";
let liveListener: ((event: { roundId: string }) => void) | undefined;
let clockListener: (() => void) | undefined;
const peerActions = new Map<string, { hostAction?: MultiplayerRound["hostAction"]; guestAction?: MultiplayerRound["guestAction"] }>();
// The room as each update over the channel had it, in the order of the database.
let updates: Room[] = [];
// How many of them had come when the page last had to read the room for itself, and how it does that.
let caughtUp = 0;
let readRoom: (() => Promise<void>) | undefined;
const pastRounds = new Set<string>();
// The page has the room from an answer, and the channel has not brought it yet.
let ahead = false;
let bestClockRoundTripMs = Infinity;
let clockPingTimer: number | undefined;
// The questions about the host's clock that are on their way over the Realtime channel.
const clockQuestions = new Set<string>();
let clockAnswers = 0;
let clockWaitEndsAt = 0;

// The queue only knows the host of a Quick Game room and nobody in a private one, so the tabs of the others
// remember the code themselves. Rooms are never cleaned up, and a browser can bring a tab back days later, so
// this only counts for a while.
const seatKey = "high-noon-seat";
const seatKeptMs = 10 * 60_000;
type Seat = { code: string; matched: boolean };
let seat = readSeat();
function readSeat(): Seat | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(seatKey) ?? "null") as { code: string; seenAt: number; matched?: boolean } | null;
    // Without a word about it the seat was kept by an earlier version, which only did that for Quick Game.
    return saved && Date.now() - saved.seenAt < seatKeptMs ? { code: saved.code, matched: saved.matched ?? true } : null;
  } catch { return null; }
}
function keepSeat(next: Seat | null) {
  seat = next;
  try {
    if (next) sessionStorage.setItem(seatKey, JSON.stringify({ ...next, seenAt: Date.now() }));
    else sessionStorage.removeItem(seatKey);
  } catch { /* Storage is optional. */ }
}
// A phone may drop a tab in the background without another word.
for (const event of ["pagehide", "visibilitychange"]) window.addEventListener(event, () => { if (seat) keepSeat(seat); });

// How far the host's clock is ahead of this one. It belongs to the room, and the tab remembers it, because a page
// that was loaded again needs it before a new direct connection can measure it.
const hostClockKey = "high-noon-host-clock";
let hostClock = readHostClock();
function readHostClock() {
  try { return JSON.parse(sessionStorage.getItem(hostClockKey) ?? "null") as { code: string; offsetMs: number } | null; }
  catch { return null; }
}
function keepHostClock(next: { code: string; offsetMs: number }) {
  hostClock = next;
  try { sessionStorage.setItem(hostClockKey, JSON.stringify(next)); } catch { /* Storage is optional. */ }
}
function hostClockOffsetMs() {
  return room && room.guestId === localUserId && hostClock?.code === room.code ? hostClock.offsetMs : 0;
}

// The lowest-RTT sample is least distorted by queueing on either peer.
function takeClock(sentAt: number, hostNow: number, slowestMs = Infinity) {
  const roundTrip = Date.now() - sentAt;
  if (!room || roundTrip < 0 || roundTrip > slowestMs || roundTrip >= bestClockRoundTripMs) return;
  bestClockRoundTripMs = roundTrip;
  const known = hostClockOffsetMs();
  keepHostClock({ code: room.code, offsetMs: Math.round(hostNow - (sentAt + roundTrip / 2)) });
  if (hostClockOffsetMs() !== known) clockListener?.();
}
// The direct connection may take long or never come, and a round can be dealt before it. So the guest asks for the
// host's clock over the Realtime channel as well, until five answers have come.
function askClock(own: RealtimeChannel, attempt = 0) {
  if (channel !== own || room?.guestId !== localUserId || clockAnswers >= 5) return;
  const pingId = crypto.randomUUID();
  clockQuestions.add(pingId);
  void sendSignal({ type: "clock-ping", pingId, sentAt: Date.now() });
  window.setTimeout(() => askClock(own, attempt + 1), attempt < 5 ? 250 : attempt < 15 ? 1_000 : 5_000);
}

// A guest who closes his tab says nothing, and his seat stays taken. So the host's page asks him now and then, and
// after three questions without an answer he counts as silent.
const askGuestMs = 5_000;
let askedGuest = "";
let unanswered = 0;
let guestSilent = false;
let guestTimer: number | undefined;
let silenceListener: (() => void) | undefined;
let leaving = false;
let guestAnswered: (() => void) | undefined;
function askGuest(own: RealtimeChannel) {
  window.clearTimeout(guestTimer);
  if (channel !== own) return;
  const guest = room?.hostId === localUserId ? room.guestId ?? "" : "";
  if (guest !== askedGuest) { askedGuest = guest; unanswered = 0; guestSilent = false; }
  // While the own line is interrupted the silence says nothing about the guest.
  if (own.state !== "joined") unanswered = 0;
  else if (guest) {
    if (unanswered >= 3 && !guestSilent) { guestSilent = true; silenceListener?.(); }
    unanswered++;
    void sendSignal({ type: "guest-ping" });
  }
  guestTimer = window.setTimeout(() => askGuest(own), guestSilent ? 6 * askGuestMs : askGuestMs);
}
function heardGuest() {
  unanswered = 0;
  guestAnswered?.();
  if (!guestSilent) return;
  guestSilent = false;
  silenceListener?.();
}
// A silent guest is only asked now and then, so he may be back already. He is asked once more before he loses his seat.
function isGuestBack() {
  return new Promise<boolean>(resolve => {
    const settle = (back: boolean) => { window.clearTimeout(limit); guestAnswered = undefined; resolve(back); };
    const limit = window.setTimeout(() => settle(false), 2_000);
    guestAnswered = () => settle(true);
    void sendSignal({ type: "guest-ping" });
  });
}
function stopAskingGuest() {
  window.clearTimeout(guestTimer);
  askedGuest = ""; unanswered = 0; guestSilent = false;
}

function closePeer() {
  dataChannel?.close(); dataChannel = null;
  peer?.close(); peer = null;
  link = "";
  earlyCandidates = [];
  peerActions.clear();
  window.clearTimeout(clockPingTimer);
  clockPingTimer = undefined;
  // The next connection measures the clocks again. Until then the last difference counts.
  bestClockRoundTripMs = Infinity;
  transport = typeof RTCPeerConnection === "undefined" ? "unavailable" : "fallback";
}

function attachDataChannel(next: RTCDataChannel) {
  dataChannel = next;
  next.onopen = () => {
    transport = "connected";
    refusals = 0;
    if (room && localUserId === room.guestId) sendClockPing(0);
  };
  next.onclose = () => { if (dataChannel === next && transport === "connected") transport = "fallback"; };
  next.onerror = () => { if (dataChannel === next) transport = "fallback"; };
  next.onmessage = event => {
    try {
      const message = JSON.parse(event.data) as { type: string; event?: { roundId: string; reactionMs: number; falseStart: boolean; payload?: MultiplayerRound["hostAction"] }; pingId?: string; sentAt?: number; hostNow?: number };
      if (message.type === "clock-ping" && room && localUserId === room.hostId && message.pingId && Number.isFinite(message.sentAt)) {
        dataChannel?.send(JSON.stringify({ type: "clock-pong", pingId: message.pingId, sentAt: message.sentAt, hostNow: Date.now() }));
        return;
      }
      const sentAt = message.sentAt;
      const hostNow = message.hostNow;
      if (message.type === "clock-pong" && room && localUserId === room.guestId && message.pingId && typeof sentAt === "number" && Number.isFinite(sentAt) && typeof hostNow === "number" && Number.isFinite(hostNow)) {
        takeClock(sentAt, hostNow);
        return;
      }
      if (message.type !== "action" || !message.event || !room || message.event.roundId !== room.roundState.round?.id) return;
      const mode = room.roundState.round.gameMode ?? room.mode;
      const payload = message.event.payload;
      if (mode === "trail-trace" && (!Number.isFinite(payload?.score) || !Number.isFinite(payload?.progress) || !Number.isFinite(payload?.accuracy) || payload?.reachedEnd !== true || payload.score! < 0 || payload.score! > 108 || payload.progress! < minimumTrailProgress || payload.progress! > 100 || payload.accuracy! < minimumTrailAccuracy || payload.accuracy! > 100)) return;
      if (mode === "rock-paper-scissors" && !["rock", "paper", "scissors"].includes(payload?.choice ?? "")) return;
      const actions = peerActions.get(message.event.roundId) ?? {};
      // The receiver is the other seat. Database state remains the durable fallback record.
      const action = { at: new Date().toISOString(), reactionMs: message.event.reactionMs, ...(message.event.falseStart ? { falseStart: true } : {}), ...message.event.payload };
      if (localUserId === room.hostId) actions.guestAction = action;
      else actions.hostAction = action;
      peerActions.set(message.event.roundId, actions);
      liveListener?.({ roundId: message.event.roundId });
    } catch { /* Ignore malformed peer data. */ }
  };
}

function sendClockPing(attempt: number) {
  if (!room || localUserId !== room.guestId || dataChannel?.readyState !== "open") return;
  const sentAt = Date.now();
  try { dataChannel.send(JSON.stringify({ type: "clock-ping", pingId: crypto.randomUUID(), sentAt })); } catch { transport = "fallback"; return; }
  if (attempt < 4) clockPingTimer = window.setTimeout(() => sendClockPing(attempt + 1), 100);
}

type Signal = { type?: string; pingId?: string; sentAt?: number; hostNow?: number; from?: string; link?: string; sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };

async function sendSignal(payload: Record<string, unknown>) {
  if (channel) await channel.send({ type: "broadcast", event: "webrtc", payload });
}

// A browser can refuse a step of the handshake although nothing is wrong with it. The next attempt usually works, and
// without one the page would wait for this connection for good.
function giveUpLink(attempt: string) {
  if (link !== attempt) return;
  closePeer();
  if (++refusals > 3) return;
  window.setTimeout(() => {
    if (link || !room?.guestId) return;
    if (room.hostId === localUserId) void ensurePeer(true);
    else void sendSignal({ type: "hello" });
  }, 300);
}

async function ensurePeer(initiator: boolean, attempt: string = crypto.randomUUID()) {
  if (!room?.guestId || link || typeof RTCPeerConnection === "undefined") return;
  link = attempt;
  transport = "connecting";
  const turn = await fetchTurnCredentials();
  if (link !== attempt) return;
  // TURN credentials are optional and short-lived; public STUN preserves casual fallback.
  peer = new RTCPeerConnection({ iceServers: [...(turn?.iceServers ?? []), { urls: "stun:stun.l.google.com:19302" }] });
  peer.onicecandidate = event => { if (event.candidate) void sendSignal({ type: "ice", link: attempt, candidate: event.candidate.toJSON() }); };
  peer.onconnectionstatechange = () => { if (link === attempt && peer && ["failed", "disconnected", "closed"].includes(peer.connectionState)) transport = "fallback"; };
  peer.ondatachannel = event => attachDataChannel(event.channel);
  if (initiator) try {
    attachDataChannel(peer.createDataChannel("high-noon-actions", { ordered: true }));
    const offer = await peer.createOffer();
    if (link !== attempt) return;
    await peer.setLocalDescription(offer);
    await sendSignal({ type: "offer", link: attempt, sdp: offer });
  } catch { giveUpLink(attempt); }
}

async function handleSignal(payload: Signal) {
  if (payload.type === "clock-ping") {
    if (room && room.hostId === localUserId) void sendSignal({ type: "clock-pong", pingId: payload.pingId, sentAt: payload.sentAt, hostNow: Date.now() });
    return;
  }
  if (payload.type === "clock-pong") {
    if (room?.guestId !== localUserId || !clockQuestions.delete(payload.pingId ?? "") || !Number.isFinite(payload.sentAt) || !Number.isFinite(payload.hostNow)) return;
    clockAnswers++;
    // Half of the way there and back is how far off this can be, so a slow answer is worse than none.
    takeClock(payload.sentAt!, payload.hostNow!, 2_000);
    return;
  }
  if (payload.type === "guest-ping") {
    if (room && room.guestId === localUserId) void sendSignal({ type: "guest-pong", from: localUserId });
    return;
  }
  if (payload.type === "guest-pong") {
    if (room && room.hostId === localUserId && payload.from === room.guestId) heardGuest();
    return;
  }
  // Only a guest who has just come says hello.
  if (payload.type === "hello" && room?.hostId === localUserId) heardGuest();
  if (!room || !payload.type || typeof RTCPeerConnection === "undefined") return;
  // Asking the server for the id here would let a candidate overtake its offer.
  const initiator = room.hostId === (localUserId ?? await userId());
  if (payload.type === "hello" && initiator) {
    // The guest listens only now and has missed any earlier offer.
    closePeer();
    await ensurePeer(true);
  } else if (payload.type === "offer" && !initiator && payload.sdp) {
    closePeer();
    const attempt = payload.link ?? crypto.randomUUID();
    await ensurePeer(false, attempt); if (!peer || link !== attempt) return;
    const current = peer;
    try {
      await current.setRemoteDescription(payload.sdp);
      if (link !== attempt) return;
      for (const candidate of earlyCandidates.splice(0)) void current.addIceCandidate(candidate).catch(() => undefined);
      const answer = await current.createAnswer();
      if (link !== attempt) return;
      await current.setLocalDescription(answer); await sendSignal({ type: "answer", link: attempt, sdp: answer });
    } catch { giveUpLink(attempt); }
  } else if (payload.link && payload.link !== link) return;
  else if (payload.type === "answer" && initiator && payload.sdp && peer) { const attempt = link; await peer.setRemoteDescription(payload.sdp).catch(() => giveUpLink(attempt)); }
  else if (payload.type === "ice" && payload.candidate) {
    if (peer) await peer.addIceCandidate(payload.candidate).catch(() => undefined);
    else if (link) earlyCandidates.push(payload.candidate);
  }
}

// Most of the JavaScript is the Supabase client, so it is only downloaded for multiplayer.
async function requireClient(): Promise<SupabaseClient> {
  if (client) return client;
  if (!url || !key) throw new MultiplayerError("Multiplayer is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY.");
  clientLoading ??= import("@supabase/supabase-js").then(({ createClient }) => client = createClient(url, key)).catch(() => {
    clientLoading = undefined;
    throw new MultiplayerError("Multiplayer could not be loaded. Check your connection, then reload the page.");
  });
  return clientLoading;
}

function mapRoom(row: RoomRow): Room {
  return {
    code: row.code,
    hostId: row.host_id,
    guestId: row.guest_id,
    mode: row.mode,
    status: row.status,
    roundState: { hostReady: false, guestReady: false, ...(row.round_state ?? {}) },
    createdAt: row.created_at,
  };
}

function sameValue(first: unknown, second: unknown): boolean {
  if (typeof first !== "object" || typeof second !== "object" || !first || !second) return first === second;
  const keys = Object.keys(first);
  return keys.length === Object.keys(second).length && keys.every(key => sameValue((first as Record<string, unknown>)[key], (second as Record<string, unknown>)[key]));
}
function sameRoom(first: Room, second: Room) {
  return first.guestId === second.guestId && first.status === second.status && sameValue(first.roundState, second.roundState);
}
// A round only ever gains actions and a winner, and once another one is dealt it does not come back.
function isEarlierRound(next: Room) {
  if (!room || next.guestId !== room.guestId) return false;
  const known = room.roundState.round;
  const round = next.roundState.round;
  if (!round) return Boolean(known && !known.matchWinner);
  if (pastRounds.has(round.id)) return true;
  if (known?.id === round.id && known.over && !round.over) return true;
  return known?.id === round.id && !round.winner && Boolean(known.winner || (known.hostAction && !round.hostAction) || (known.guestAction && !round.guestAction));
}
// The room comes as an answer to an own request and as an update over the channel, and either can be
// late. Everything goes through here, so that an older room never replaces a newer one.
function takeRoom(next: Room, fromChannel = false) {
  if (isEarlierRound(next)) return false;
  if (fromChannel) ahead = false;
  else if (!room || !sameRoom(room, next)) ahead = true;
  const known = room?.roundState.round?.id;
  const round = next.roundState.round?.id;
  if (known && known !== round) pastRounds.add(known);
  if (round) pastRounds.delete(round);
  room = next;
  return true;
}
// asked: how many updates had come when the request was sent. An answer that looks like one of the
// updates before the newest is older than that one. Returns the room that counts now.
async function takeAnswer(row: RoomRow, asked: number): Promise<Room> {
  if (room?.code !== row.code) throw new RoomClosedError();
  const answer = mapRoom(row);
  // The page has missed updates since the request, so nothing tells whether the answer is older than
  // the room it has read meanwhile. Another look does.
  if (asked < caughtUp && !sameRoom(room, answer)) {
    await readRoom?.();
    if (room?.code !== row.code) throw new RoomClosedError();
  } else if (!updates.slice(Math.max(0, asked - 1), -1).some(update => sameRoom(update, answer))) takeRoom(answer);
  return room;
}

function mapQueueEntry(row: QuickMatchQueueRow): QuickMatchQueueEntry {
  return { userId: row.user_id, mode: row.mode, roomCode: row.room_code, createdAt: row.created_at, matchedAt: row.matched_at };
}

function explain(error: { message: string; code?: string }): MultiplayerError {
  if (error.code === "42P01" || /duel_rooms.*does not exist/i.test(error.message)) return new MultiplayerError("The duel_rooms table is missing. Run the SQL setup in README.md.");
  if (error.code === "42883" || /quick_match_queue|quick_match/i.test(error.message)) return new MultiplayerError("Quick Game is not set up. Run the matchmaking SQL in README.md.");
  if (error.code === "42501" || /row-level security|permission denied/i.test(error.message)) return new MultiplayerError("Supabase denied this room action. Check the duel_rooms RLS policies in README.md.");
  return new MultiplayerError(error.message);
}

async function userId() {
  const supabase = await requireClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (user) return localUserId = user.id;
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error || !data.user) throw explain(error ?? { message: "Anonymous sign-in did not return a user." });
  return localUserId = data.user.id;
}

function roomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const values = crypto.getRandomValues(new Uint32Array(6));
  return Array.from(values, value => alphabet[value % alphabet.length]).join("");
}

// READY UP, the names and the round are part of the state that every write replaces. So a change only counts
// while the state is as it was read; otherwise it is read again, with what the rival has written.
// seat: the change is about this guest, so it does not count either when somebody else has his seat by then.
async function changeRoom(change: (room: Room) => Partial<RoomRow> | null, seat?: string) {
  if (!room) throw new MultiplayerError("Create or join a room first.");
  const { code } = room;
  const supabase = await requireClient();
  for (let attempt = 0; attempt < 5; attempt++) {
    const asked = updates.length;
    const { data, error } = await supabase.from("duel_rooms").select().eq("code", code).maybeSingle<RoomRow>();
    if (error) throw explain(error);
    if (!data) throw new RoomClosedError();
    const values = change(mapRoom(data));
    if (!values) return takeAnswer(data, asked);
    const write = supabase.from("duel_rooms").update(values).eq("code", code).eq("round_state", JSON.stringify(data.round_state));
    const { data: written, error: writeError } = await (seat ? write.eq("guest_id", seat) : write).select().returns<RoomRow[]>();
    if (writeError) throw explain(writeError);
    if (written[0]) return takeAnswer(written[0], asked);
  }
  throw new MultiplayerError("Unable to update the room. Please try again.");
}

// The guest can leave or take READY UP back while the round is on its way.
function requireBothReady(current: Room) {
  if (!current.guestId) throw new MultiplayerError("Your rival left the room.");
  if (!current.roundState.hostReady || !current.roundState.guestReady) throw new MultiplayerError("Your rival is not ready any more.");
}

export const rivalLeftNotice = "Your rival left the room. Share the code again to fill the seat.";

// The last round of the match between the two players who sit in the room now.
export function priorRound(room: Room) {
  const { round } = room.roundState;
  return round?.over ? undefined : round;
}

// The host deals, except in a Showdown Series: there the winner of the last round does.
export function roundControllerId(room: Room) {
  const prior = priorRound(room);
  return room.mode === "showdown-series" && prior?.winner && prior.nextRoundHost === "guest" ? room.guestId : room.hostId;
}

export const multiplayer: MultiplayerService = {
  isConfigured: () => Boolean(url && key),
  authenticate: userId,

  async createRoom(mode = "original-quick-draw") {
    const hostId = await userId();
    const supabase = await requireClient();
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data, error } = await supabase.from("duel_rooms").insert({
        code: roomCode(), host_id: hostId, mode, status: "lobby", round_state: { hostReady: false, guestReady: false },
      }).select().single<RoomRow>();
      if (data) { keepSeat({ code: data.code, matched: false }); return room = mapRoom(data); }
      if (error?.code !== "23505") throw explain(error!);
    }
    throw new MultiplayerError("Could not find an unused room code. Please try again.");
  },

  async joinRoom(rawCode) {
    const id = await userId();
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 6) throw new MultiplayerError("Enter the six-character room code.");
    const supabase = await requireClient();
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data, error } = await supabase.from("duel_rooms").select().eq("code", code).maybeSingle<RoomRow>();
      if (error) throw explain(error);
      // His tab may have forgotten the room although he still has a seat in it, as the guest or as the host.
      if (data && (data.guest_id === id || data.host_id === id)) { keepSeat({ code, matched: false }); return room = mapRoom(data); }
      if (!data || data.guest_id) throw new MultiplayerError("Room not found or already full.");
      // The round of a guest who has left is still in the room. Its score is not for this one.
      const state = data.round_state;
      const values = state?.round ? { guest_id: id, round_state: { ...state, round: { ...state.round, over: true } } } : { guest_id: id };
      const { data: written, error: writeError } = await supabase.from("duel_rooms").update(values).eq("code", code).is("guest_id", null)
        .eq("round_state", JSON.stringify(state)).select().returns<RoomRow[]>();
      if (writeError) throw explain(writeError);
      if (written[0]) { keepSeat({ code, matched: false }); return room = mapRoom(written[0]); }
    }
    throw new MultiplayerError("Unable to join the room. Please try again.");
  },

  async setReady(ready) {
    const knownRound = room?.roundState.round?.id;
    const id = await userId();
    if (!room || (room.hostId !== id && room.guestId !== id)) throw new MultiplayerError("You are not seated in this room.");
    return changeRoom(current => {
      // READY UP is about the next round. One that is still being played, or that began before the button was
      // pressed, goes on.
      const { round } = current.roundState;
      if (current.status === "playing" && (round?.id !== knownRound || !round?.winner)) return null;
      const state = { ...current.roundState, [current.hostId === id ? "hostReady" : "guestReady"]: ready };
      return { round_state: state, status: current.guestId && state.hostReady && state.guestReady ? "ready" : "lobby" };
    });
  },
  async setDisplayName(name) {
    const id = await userId();
    if (!room || (room.hostId !== id && room.guestId !== id)) throw new MultiplayerError("You are not seated in this room.");
    const cleanName = name.trim().replace(/\s+/g, " ").slice(0, 24) || "Unnamed Drifter";
    return changeRoom(current => ({ round_state: { ...current.roundState, [current.hostId === id ? "hostName" : "guestName"]: cleanName } }));
  },

  async leaveRoom() {
    const departingRoom = room;
    leaving = true;
    keepSeat(null);
    try {
      const id = await userId();
      if (!departingRoom) return;
      const supabase = await requireClient();
      if (departingRoom.hostId === id) {
        const { error } = await supabase.from("duel_rooms").delete().eq("code", departingRoom.code);
        if (error) throw explain(error);
        // Without the room this player waits in the queue again, but he wants to leave. Somebody who was
        // faster may have been matched with him already, so that room is closed as well.
        for (let attempt = 0; departingRoom.code === matchedCode && attempt < 5; attempt++) {
          const { data } = await supabase.rpc("cancel_quick_match").maybeSingle<RoomRow>();
          if (!data) break;
          await supabase.from("duel_rooms").delete().eq("code", data.code);
        }
      } else if (departingRoom.guestId === id && room) {
        const { error } = await supabase.rpc("leave_duel_room", { p_code: departingRoom.code });
        // PGRST202: the database was set up before this function was added to the README.
        if (error && error.code !== "PGRST202") throw explain(error);
        if (error) await changeRoom(current => current.guestId === id ? { guest_id: null, status: "lobby", round_state: { ...current.roundState, guestReady: false } } : null)
          // The host was faster and has closed the room, so there is no seat to give back.
          .catch(error => { if (!(error instanceof RoomClosedError)) throw error; });
      }
    } finally {
      // Local state must not retain a departed room when the remote cleanup fails.
      leaving = false;
      room = null;
      closePeer();
    }
  },

  async openSeat() {
    const id = await userId();
    const guest = room?.guestId;
    if (!room || room.hostId !== id || !guest) throw new MultiplayerError("There is no seat to open in this room.");
    if (channel?.state !== "joined") throw new MultiplayerError("Your own line is interrupted. Try again in a moment.");
    if (await isGuestBack() && room) return room;
    return changeRoom(current => current.guestId === guest ? { guest_id: null, status: "lobby", round_state: { ...current.roundState, guestReady: false } } : null, guest);
  },
  guestIsSilent: () => guestSilent && Boolean(askedGuest) && room?.guestId === askedGuest,
  onGuestSilence(listener) { silenceListener = listener; },

  subscribeToRoom(onRoom, onError, onRestored, onSeatLost) {
    if (!room || !client) return () => undefined;
    channel?.unsubscribe();
    refusals = 0;
    clockWaitEndsAt = performance.now() + 5_000;
    const code = room.code;
    updates.push(room);
    pastRounds.clear();
    ahead = false;
    let interrupted = false;
    const isSeated = (next: Room) => next.hostId === localUserId || next.guestId === localUserId;
    // An update can be older than the seat, so the room is read before the guest hears that it is gone.
    const checkSeat = async () => {
      const { data, error } = await (await requireClient()).from("duel_rooms").select().eq("code", code).maybeSingle<RoomRow>();
      if (channel !== own || room?.code !== code || leaving || error) return;
      if (!data) { room = null; onRoom(null); return; }
      const next = mapRoom(data);
      if (isSeated(next)) { if (takeRoom(next)) show(next); return; }
      keepSeat(null);
      room = null;
      onSeatLost();
    };
    const show = (next: Room) => {
      if (!isSeated(next) && !leaving) { void checkSeat(); return; }
      onRoom(next);
      void userId().then(id => { if (room?.guestId && room.hostId === id) void ensurePeer(true); });
    };
    // The channel does not send again what happened while it was not listening, so the room is read then.
    // mustShow: an update has asked for this look.
    const catchUp = async (mustShow = false) => {
      const supabase = await requireClient();
      for (let attempt = 0; attempt < 5; attempt++) {
        const known = room;
        if (channel !== own || known?.code !== code) return;
        const { data, error } = await supabase.from("duel_rooms").select().eq("code", code).maybeSingle<RoomRow>();
        if (channel !== own || room?.code !== code) return;
        if (error) { await new Promise(resolve => window.setTimeout(resolve, 1_000)); continue; }
        // Something newer may have come in the meantime.
        if (room !== known) continue;
        if (!data) { room = null; onRoom(null); return; }
        const next = mapRoom(data);
        const changed = !sameRoom(known, next);
        if (changed) { caughtUp = updates.push(next); if (!takeRoom(next)) return; }
        // The page may have the room from an answer, but not what an update sets off, such as counting a win.
        if (changed || interrupted || mustShow) show(next);
        interrupted = false;
        return;
      }
    };
    readRoom = catchUp;
    const own = channel = client.channel(`duel-room-${code}`).on("broadcast", { event: "webrtc" }, payload => { void handleSignal(payload.payload as Signal); }).on("postgres_changes", { event: "*", schema: "public", table: "duel_rooms", filter: `code=eq.${code}` }, payload => {
      if (room?.code !== code) return;
      if (payload.eventType === "DELETE") { room = null; onRoom(null); return; }
      const update = mapRoom(payload.new as RoomRow);
      updates.push(update);
      // The channel keeps the order, so until it brings the room that the page has, an update is probably
      // older. After an interruption it can be newer as well. Another look tells.
      if (ahead && !isEarlierRound(update) && !sameRoom(room, update)) { void catchUp(true); return; }
      if (!takeRoom(update, true)) return;
      show(update);
    }).on("system", {}, payload => {
      // Joining is answered a little before the table is followed.
      if (payload.extension === "postgres_changes" && payload.status === "ok") void catchUp();
    }).subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        interrupted = true;
        onError("Realtime connection failed. Confirm Realtime is enabled for public.duel_rooms.");
      }
      if (status === "SUBSCRIBED") { onRestored(); void catchUp(); }
      if (status === "SUBSCRIBED") void userId().then(id => {
        askGuest(own);
        if (room?.guestId && room.hostId === id) window.setTimeout(() => { void ensurePeer(true); }, 300);
        // The host offers a direct connection as soon as the room is full, which is before the guest can hear it.
        if (room?.guestId === id && transport !== "connected") void sendSignal({ type: "hello" });
        // What the direct connection has measured in this room is more exact.
        if (room?.guestId === id && hostClock?.code !== code) { clockAnswers = 0; clockQuestions.clear(); askClock(own); }
      });
    });
    return () => { channel?.unsubscribe(); channel = null; closePeer(); stopAskingGuest(); };
  },

  enterRoom(next, matched) {
    room = next;
    if (matched) matchedCode = next.code;
    if (!matched || next.guestId === localUserId) keepSeat({ code: next.code, matched });
  },

  async requestQuickMatch(mode) {
    await userId();
    keepSeat(null);
    const { data, error } = await (await requireClient()).rpc("request_quick_match", { p_mode: mode }).maybeSingle<RoomRow>();
    if (error) throw explain(error);
    return data ? mapRoom(data) : null;
  },

  async restoreQuickMatch() {
    const id = await userId();
    const { data, error } = await (await requireClient()).from("quick_match_queue").select().eq("user_id", id).maybeSingle<QuickMatchQueueRow>();
    if (error) throw explain(error);
    if (!data) return null;
    const entry = mapQueueEntry(data);
    if (!entry.roomCode) return { mode: entry.mode, room: null };
    const { data: roomRow, error: roomError } = await (await requireClient()).from("duel_rooms").select().eq("code", entry.roomCode).maybeSingle<RoomRow>();
    if (roomError) throw explain(roomError);
    return { mode: entry.mode, room: roomRow ? mapRoom(roomRow) : null };
  },

  async restoreSeat() {
    if (!seat) return null;
    const { code, matched } = seat;
    const id = await userId();
    const { data, error } = await (await requireClient()).from("duel_rooms").select().eq("code", code).maybeSingle<RoomRow>();
    if (error) throw explain(error);
    if (data && (data.host_id === id || data.guest_id === id)) return { room: mapRoom(data), matched };
    keepSeat(null);
    return null;
  },

  async cancelQuickMatch() {
    await userId();
    const { data, error } = await (await requireClient()).rpc("cancel_quick_match").maybeSingle<RoomRow>();
    if (error) throw explain(error);
    return data ? mapRoom(data) : null;
  },

  subscribeToQuickMatch(onMatch, onError) {
    quickMatchChannel?.unsubscribe();
    let active = true;
    let pollTimer: number | undefined;
    let ownChannel: RealtimeChannel | null = null;
    let checking = false;
    const checkForMatch = async () => {
      if (!active || checking) return;
      checking = true;
      try {
        const restored = await multiplayer.restoreQuickMatch();
        if (active && restored?.room) onMatch(restored.room);
      } catch (error) {
        if (active) onError(error instanceof Error ? error.message : "Could not check Quick Game status.");
      } finally {
        checking = false;
        if (active) pollTimer = window.setTimeout(checkForMatch, 2_500);
      }
    };
    void Promise.all([userId(), requireClient()]).then(([id, client]) => {
      if (!active) return;
      ownChannel = client.channel(`quick-match-${id}`).on("postgres_changes", { event: "*", schema: "public", table: "quick_match_queue", filter: `user_id=eq.${id}` }, async payload => {
        if (!active) return;
        if (payload.eventType === "DELETE") return;
        const entry = mapQueueEntry(payload.new as QuickMatchQueueRow);
        if (!entry.roomCode) return;
        const { data, error } = await client.from("duel_rooms").select().eq("code", entry.roomCode).maybeSingle<RoomRow>();
        if (error) { onError(explain(error).message); return; }
        if (active && data) onMatch(mapRoom(data));
      }).subscribe(status => {
        if (active && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) onError("Quick Game updates failed. Confirm Realtime is enabled for public.quick_match_queue.");
      });
      quickMatchChannel = ownChannel;
      void checkForMatch();
    }).catch(error => { if (active) onError(error instanceof Error ? error.message : "Could not listen for Quick Game matches."); });
    return () => {
      active = false;
      window.clearTimeout(pollTimer);
      ownChannel?.unsubscribe();
      if (quickMatchChannel === ownChannel) quickMatchChannel = null;
    };
  },

  async startRound(round) {
    const id = await userId();
    const last = room?.roundState.round;
    const prior = room && priorRound(room);
    if (!room || roundControllerId(room) !== id || !room.guestId || !room.roundState.hostReady || !room.roundState.guestReady || (room.status !== "ready" && !prior?.winner) || prior?.matchWinner) throw new MultiplayerError("Both players must be ready before the designated round controller starts a round.");
    return changeRoom(current => {
      requireBothReady(current);
      if (current.roundState.round?.id !== last?.id) throw new MultiplayerError("The round has already begun.");
      return { round_state: { ...current.roundState, round }, status: "playing" };
    });
  },
  async restartSeries() {
    const id = await userId();
    if (!room || room.mode !== "showdown-series" || room.hostId !== id || !room.guestId || !room.roundState.round?.matchWinner) throw new MultiplayerError("Only the host can start a rematch after a completed Showdown Series.");
    return changeRoom(current => {
      requireBothReady(current);
      return current.roundState.round?.matchWinner ? { round_state: { ...current.roundState, round: undefined }, status: "ready" } : null;
    });
  },

  async submitRoundAction(roundId, reactionMs, falseStart, payload) {
    const id = await userId();
    if (!room || (room.hostId !== id && room.guestId !== id)) throw new MultiplayerError("You are not seated in this room.");
    const { code } = room;
    // Both players often act in the same moment, and a write replaces the whole round. So it only
    // counts while everything is as it was read; otherwise it is read again, with the rival's action or
    // with the seat that the rival has left.
    for (let attempt = 0; attempt < 5; attempt++) {
      const asked = updates.length;
      const { data, error } = await (await requireClient()).from("duel_rooms").select().eq("code", code).maybeSingle<RoomRow>();
      if (error) throw explain(error);
      if (!data) throw new RoomClosedError();
      const read = mapRoom(data);
      const current = read.roundState.round;
      const actionKey = read.hostId === id ? "hostAction" : "guestAction";
      // The host may have decided the round already with the action from the direct connection.
      if (current?.id === roundId && current.winner && current[actionKey]) return takeAnswer(data, asked);
      if (!read.guestId) throw new MultiplayerError(rivalLeftNotice);
      if (read.status !== "playing" || !current || current.id !== roundId || current.winner) throw new MultiplayerError("That round has already ended.");
      const gameMode = current.gameMode ?? read.mode;
      if (gameMode === "trail-trace" && (!Number.isFinite(payload?.score) || !Number.isFinite(payload?.progress) || !Number.isFinite(payload?.accuracy) || payload?.reachedEnd !== true || payload!.score! < 0 || payload!.score! > 108 || payload!.progress! < minimumTrailProgress || payload!.progress! > 100 || payload!.accuracy! < minimumTrailAccuracy || payload!.accuracy! > 100)) throw new MultiplayerError("Finish the trail with a steady line before submitting.");
      if (gameMode === "rock-paper-scissors" && !["rock", "paper", "scissors"].includes(payload?.choice ?? "")) throw new MultiplayerError("Choose rock, paper, or scissors.");
      if (gameMode === "bottle-shot" && (!current.endAt || Date.now() < multiplayer.localTime(current.endAt))) throw new MultiplayerError("Bottle Shot scores unlock when the 30-second round ends.");
      if (current[actionKey]) throw new MultiplayerError("You already acted this round.");
      const round = { ...current, [actionKey]: { at: new Date().toISOString(), reactionMs, ...(falseStart ? { falseStart: true } : {}), ...payload } };
      const { data: written, error: writeError } = await (await requireClient()).from("duel_rooms").update({ round_state: { ...read.roundState, round } }).eq("code", read.code)
        .eq("round_state", JSON.stringify(data.round_state)).select().returns<RoomRow[]>();
      if (writeError) throw explain(writeError);
      if (written[0]) return takeAnswer(written[0], asked);
    }
    throw new MultiplayerError("Unable to save your action. Please try again.");
  },

  async resolveRound(roundId, allowSingleReaction = false) {
    const id = await userId();
    if (!room || room.hostId !== id) throw new MultiplayerError("Only the host can resolve a round.");
    return changeRoom(latest => {
      const current = latest.roundState.round;
      if (latest.status !== "playing" || !current || current.id !== roundId || current.winner) return null;
      const gameMode = current.gameMode ?? latest.mode;
      if (gameMode === "bottle-shot" && (!current.endAt || Date.now() < multiplayer.localTime(current.endAt))) return null;
      const host = current.hostAction;
      const guest = current.guestAction;
      if (!host && !guest) return null;
      const hinted = peerActions.get(roundId);
      const hostAction = host ?? hinted?.hostAction;
      const guestAction = guest ?? hinted?.guestAction;
      if ((gameMode === "trail-trace" || gameMode === "bottle-shot" || gameMode === "rock-paper-scissors") && (!hostAction || !guestAction)) return null;
      const reactionRace = gameMode === "original-quick-draw" || gameMode === "word-duel";
      if (reactionRace && (!hostAction || !guestAction) && !allowSingleReaction) return null;
      const tieToleranceMs = 3;
      const winner = gameMode === "trail-trace" || gameMode === "bottle-shot"
        ? (hostAction!.score ?? 0) === (guestAction!.score ?? 0) ? "tie" : (hostAction!.score ?? 0) > (guestAction!.score ?? 0) ? "host" : "guest"
        : gameMode === "rock-paper-scissors"
          ? resolveRpsWinner(hostAction!.choice!, guestAction!.choice!)
          : hostAction?.falseStart && guestAction?.falseStart ? "tie"
            : hostAction?.falseStart ? "guest"
            : guestAction?.falseStart ? "host"
            : !guestAction ? "host"
            : !hostAction ? "guest"
            : Math.abs(hostAction.reactionMs - guestAction.reactionMs) <= tieToleranceMs ? "tie"
            : hostAction.reactionMs < guestAction.reactionMs ? "host" : "guest";
      const hostWins = (current.seriesHostWins ?? 0) + (winner === "host" ? 1 : 0);
      const guestWins = (current.seriesGuestWins ?? 0) + (winner === "guest" ? 1 : 0);
      const isSeries = latest.mode === "showdown-series" || gameMode === "rock-paper-scissors";
      const nextRoundHost = latest.mode === "showdown-series" ? winner === "tie" ? "host" : winner : undefined;
      return { round_state: { ...latest.roundState, round: { ...current, hostAction, guestAction, winner, resolvedAt: new Date().toISOString(), ...(isSeries ? { seriesHostWins: hostWins, seriesGuestWins: guestWins, matchWinner: hostWins === 3 ? "host" : guestWins === 3 ? "guest" : undefined } : {}), ...(nextRoundHost ? { nextRoundHost } : {}) } } };
    });
  },
  sendLiveAction(event) { if (transport !== "connected" || !dataChannel) return false; try { dataChannel.send(JSON.stringify({ type: "action", event })); return true; } catch { transport = "fallback"; return false; } },
  onLiveEvent(listener) { liveListener = listener; return () => { if (liveListener === listener) liveListener = undefined; }; },
  onClock(listener) { clockListener = listener; },
  clocksCompared: () => !room || room.guestId !== localUserId || hostClock?.code === room.code || performance.now() > clockWaitEndsAt,
  transportStatus: () => transport,
  turnStatus: () => authority.turnStatus,
  // The times of a round are on the host's clock. The guest converts them when reading and writing.
  localTime: shared => Date.parse(shared) - hostClockOffsetMs(),
  sharedTime: local => new Date(local + hostClockOffsetMs()).toISOString(),
};

function resolveRpsWinner(host: RpsChoice, guest: RpsChoice) {
  const beats: Record<RpsChoice, RpsChoice> = { rock: "scissors", paper: "rock", scissors: "paper" };
  return host === guest ? "tie" : beats[host] === guest ? "host" : "guest";
}
