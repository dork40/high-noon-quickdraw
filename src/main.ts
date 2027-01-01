import "./style.css";
import { aiBottleScore, aiRpsChoice, bottleMissPenalty, bottleRoundMs, bottleScore, bottleTargetMs, bottlesPerWave, createBottleSchedule, createRoundTiming, falseStart, ghostStarterTargetMs, randomBetween, randomDuelWord, resolveRps, resolveShot, rpsDecisionMs, settings } from "./game/rules";
import { isMuted, loadMuted, playSound, toggleMuted } from "./game/audio";
import { aiTrailScore, createTrail, isValidTrailScore, scoreTrail, type TrailPoint } from "./game/trail";
import { multiplayer, priorRound, rivalLeftNotice, roundControllerId } from "./services/multiplayer";
import { authority } from "./services/authority";
import type { AiDifficulty, DuelResult, DirectGameMode, GameMode, LocalModeStats, MultiplayerGameMode, MultiplayerRound, PlayerProfile, Room, Round, RpsChoice } from "./types";

type Page = "home" | "mode-select" | "game" | "multiplayer" | "how-to" | "profile";
const appVersion = "3.3.1";
const root = document.querySelector<HTMLDivElement>("#app")!;
const mobileViewport = window.matchMedia("(max-width: 700px)");
let page: Page = "home";
let mode: GameMode = "original-quick-draw";
let aiDifficulty: AiDifficulty = "normal";
let round: Round = { number: 0, mode: "original-quick-draw", phase: "menu" };
let drawTimer: number | undefined;
let opponentTimer: number | undefined;
let stats = readStats();
let profile = readProfile();
updateTitleAndBadges();
const recordedMultiplayerRounds = new Set<string>();
let multiplayerRoom: Room | null = null;
let multiplayerUserId: string | null = null;
// The game page shows a duel against Ash. The room may have a round of its own meanwhile.
let againstAsh = false;
// The room whose round the game page shows, if it shows one.
const liveRoom = () => multiplayerRoom?.status === "playing" && !againstAsh ? multiplayerRoom : undefined;
let multiplayerNotice = "";
let multiplayerBusy = false;
let stopRoomSubscription: (() => void) | undefined;
let quickMatchMode: MultiplayerGameMode = "original-quick-draw";
let queueKind: "casual" | "ranked" = "casual";
let quickMatchStatus: "idle" | "searching" | "matched" | "error" = "idle";
let quickMatchNotice = "";
let quickMatchStartedAt: number | undefined;
let quickMatchTimer: number | undefined;
// The match the host has closed. A late answer must not bring it back.
let closedMatch = "";
let stopQuickMatchSubscription: (() => void) | undefined;
let multiplayerActionBusy = false;
let sharedStartPending = false;
let multiplayerSession = 0;
let multiplayerSignal: { roundId: string; at: number } | undefined;
// When the bell of the last Quick Draw or Word Duel rings, on this computer's clock. The tab remembers it, so the
// time of a player who goes to the lobby or loads the page again runs on.
const bellKey = "high-noon-bell";
let bell = readBell();
let tracePoints: TrailPoint[] = [];
let traceDrawing = false;
let bottleScoreTotal = 0;
let bottleHitIds = new Set<number>();
let bottleRoundId = "";
// The points and the broken bottles of the last round in a room. The tab remembers them, so a player who loads the
// page again keeps his score and no bottle counts twice.
const bottlesKey = "high-noon-bottles";
let seriesPlayerWins = 0;
let seriesOpponentWins = 0;
// Rock Paper Scissors counts its wins in the same place, so remember whose they are.
let seriesScoreMode: GameMode | undefined;
// The finished rounds of that match, ties included. Another game may be played before it goes on.
let seriesRounds = 0;
// The game against Ash that round.number counts.
let numberedMode: GameMode | undefined;
const seriesModes: DirectGameMode[] = ["original-quick-draw", "word-duel", "trail-trace", "bottle-shot", "rock-paper-scissors"];
let seriesPresentation: "intro" | "reveal" | undefined;
let seriesNextMode: DirectGameMode | undefined;
let seriesRevealEndsAt: number | undefined;
loadMuted();

function readStats() {
  try { return JSON.parse(localStorage.getItem("high-noon-stats") ?? "{\"wins\":0,\"losses\":0,\"best\":null}") as { wins: number; losses: number; best: number | null }; }
  catch { return { wins: 0, losses: 0, best: null }; }
}
function readBell() {
  try { return JSON.parse(sessionStorage.getItem(bellKey) ?? "null") as { roundId: string; at: number } | null; }
  catch { return null; }
}
function keepBell(next: { roundId: string; at: number }) {
  bell = next;
  try { sessionStorage.setItem(bellKey, JSON.stringify(next)); } catch { /* Storage is optional. */ }
}
function readBottles(roundId: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(bottlesKey) ?? "null") as { roundId: string; score: number; broken: number[] } | null;
    return saved?.roundId === roundId ? saved : null;
  } catch { return null; }
}
function keepBottles(roundId: string) {
  try { sessionStorage.setItem(bottlesKey, JSON.stringify({ roundId, score: bottleScoreTotal, broken: [...bottleHitIds] })); } catch { /* Storage is optional. */ }
}
function saveStats() { try { localStorage.setItem("high-noon-stats", JSON.stringify(stats)); } catch { /* Storage is optional. */ } }
function readProfile(): PlayerProfile {
  const fallback: PlayerProfile = { displayName: "Unnamed Drifter", title: "Dusty Greenhorn", badges: [], winStreak: 0, bestWinStreak: 0, modes: {} };
  try {
    const saved = JSON.parse(localStorage.getItem("high-noon-profile") ?? "null") as Partial<PlayerProfile> | null;
    if (!saved) return fallback;
    return { ...fallback, ...saved, displayName: typeof saved.displayName === "string" ? saved.displayName : fallback.displayName, modes: saved.modes ?? {} };
  } catch { return fallback; }
}
function saveProfile() { try { localStorage.setItem("high-noon-profile", JSON.stringify(profile)); } catch { /* Storage is optional. */ } }
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!); }
function updateTitleAndBadges() {
  const wins = stats.wins;
  profile.title = wins >= 50 ? "High Noon Legend" : wins >= 20 ? "Bell Keeper" : wins >= 5 ? "Trail Scout" : "Dusty Greenhorn";
  profile.badges = [
    ...(wins >= 1 ? ["First Bell"] : []),
    ...(profile.bestWinStreak >= 3 ? ["Steady Hand"] : []),
    ...(stats.best !== null ? ["Fastest Draw"] : []),
    ...(wins >= 20 ? ["Town Known"] : []),
  ];
}
function recordResult(gameMode: GameMode, outcome: "win" | "loss", reactionMs?: number) {
  const current: LocalModeStats = profile.modes[gameMode] ?? { played: 0, wins: 0, losses: 0, bestReactionMs: null };
  current.played++;
  if (outcome === "win") { current.wins++; stats.wins++; profile.winStreak++; profile.bestWinStreak = Math.max(profile.bestWinStreak, profile.winStreak); }
  else { current.losses++; stats.losses++; profile.winStreak = 0; }
  if (reactionMs !== undefined && outcome === "win") { current.bestReactionMs = current.bestReactionMs === null ? reactionMs : Math.min(current.bestReactionMs, reactionMs); stats.best = stats.best === null ? reactionMs : Math.min(stats.best, reactionMs); }
  profile.modes[gameMode] = current;
  updateTitleAndBadges(); saveStats(); saveProfile();
}
function clearTimers() { window.clearTimeout(drawTimer); window.clearTimeout(opponentTimer); drawTimer = undefined; opponentTimer = undefined; }
function resetSeriesScore() { seriesPlayerWins = 0; seriesOpponentWins = 0; seriesRounds = 0; }
// A round that is left before it ends does not count.
function countSeriesRound() { if (mode === seriesScoreMode) seriesRounds = round.number; }
function nav(next: Page) {
  clearTimers();
  // Only PLAY leads to the game from here. The way into a round of the room is followRoom.
  againstAsh = next === "game";
  if (next !== "multiplayer") {
    stopRoomSubscription?.(); stopRoomSubscription = undefined;
    stopQuickMatchSubscription?.(); stopQuickMatchSubscription = undefined;
    // Queue state lives on the server; returning to Multi restores an in-progress search.
  }
  page = next;
  if (next === "game") {
    if (mode === "showdown-series" || mode === "rock-paper-scissors") {
      if (seriesScoreMode !== mode || seriesPlayerWins === 3 || seriesOpponentWins === 3) {
        resetSeriesScore();
      }
      seriesScoreMode = mode;
      round = { ...round, number: seriesRounds };
    } else if (numberedMode !== mode) round = { ...round, number: 0 };
    numberedMode = mode;
  }
  if (next === "game" && mode === "showdown-series") {
    seriesPresentation = "intro";
    seriesNextMode = undefined;
    seriesRevealEndsAt = undefined;
  }
  round = mode === "word-duel"
    ? { number: round.number, mode: "word-duel", phase: "menu" }
    : mode === "trail-trace" ? { number: round.number, mode: "trail-trace", phase: "menu", pathSeed: 0 }
    : mode === "bottle-shot" ? { number: round.number, mode: "bottle-shot", phase: "menu", targetSeed: 0 }
    : mode === "rock-paper-scissors" ? { number: round.number, mode: "rock-paper-scissors", phase: "menu" }
    : mode === "ghost-challenge" ? { number: round.number, mode: "ghost-challenge", phase: "menu" }
    : { number: round.number, mode: "original-quick-draw", phase: "menu" };
  render();
  if (next === "multiplayer") {
    if (multiplayerRoom) listenToRoom();
    else void restoreQuickMatch();
  }
}

function seriesModeName(gameMode: DirectGameMode) { return gameMode.replaceAll("-", " ").toUpperCase(); }
function seriesControllerLabel(room: Room) {
  const shared = room.roundState.round;
  if (!shared?.winner) return "HOST OPENS THE SERIES";
  if (shared.winner === "tie") return "TIE ROUND: HOST CONTROLS THE REPLAY";
  return canStartMultiplayerRound(room) ? "YOU CONTROL THE NEXT ROUND" : "PRIOR-ROUND WINNER CONTROLS NEXT";
}
function seriesHud(gameMode: DirectGameMode, playerWins: number, rivalWins: number, roundNumber: number, countdown?: number, controller?: string) {
  return `<section class="series-hud" aria-live="polite"><div><span>SHOWDOWN SERIES</span><b>FIRST TO THREE</b></div><div class="series-score"><span>YOU</span><b>${playerWins}</b><i></i><b>${rivalWins}</b><span>RIVAL</span></div><div><span>ROUND ${String(roundNumber).padStart(2, "0")}</span><b>${seriesModeName(gameMode)}</b></div>${countdown !== undefined ? `<strong>ROUND STARTS IN ${countdown}</strong>` : ""}${controller ? `<small>${controller}</small>` : ""}</section>`;
}
function showdownPresentationView() {
  const reveal = seriesPresentation === "reveal" && seriesNextMode;
  const seconds = reveal && seriesRevealEndsAt ? Math.max(0, Math.ceil((seriesRevealEndsAt - Date.now()) / 1000)) : 0;
  return layout(`<section class="series-stage" data-stage="${reveal ? "reveal" : "intro"}"><p class="eyebrow">THE FIVE-ROUND GAUNTLET</p><div class="series-stage-mark">HN</div><h1>${reveal ? seriesModeName(seriesNextMode!) : "SHOWDOWN<br>SERIES"}</h1><p>${reveal ? "The next test has been drawn from the deck. Steel yourself." : "Five frontier tests. One champion. First gunslinger to three round wins owns the street."}</p>${reveal ? `<div class="series-countdown"><b>${seconds}</b><span>ROUND ${String(seriesRounds + 1).padStart(2, "0")} BEGINS</span></div>` : `<button id="series-begin" class="primary">DEAL THE ${seriesRounds ? "NEXT" : "FIRST"} ROUND</button>`}<div class="series-stage-score"><span>YOU <b>${seriesPlayerWins}</b></span><i>FIRST TO 3</i><span>ASH <b>${seriesOpponentWins}</b></span></div></section>`);
}
function seriesChampionView(won: boolean, multiplayer = false, canRematch = true, playerWins = seriesPlayerWins, rivalWins = seriesOpponentWins) {
  const rival = multiplayer ? "YOUR RIVAL" : "ASH MERCER";
  return layout(`<section class="series-stage series-champion" data-stage="champion"><p class="eyebrow">SHOWDOWN SERIES COMPLETE</p><div class="series-stage-mark">${won ? "III" : "HN"}</div><h1>${won ? "CHAMPION<br>OF THE STREET" : `${rival}<br>TAKES THE STREET`}</h1><p>${won ? "Three round wins. The town will remember your name." : "The dust settles, but another showdown is only one bell away."}</p><div class="series-stage-score"><span>YOU <b>${playerWins}</b></span><i>FINAL</i><span>${multiplayer ? "RIVAL" : "ASH"} <b>${rivalWins}</b></span></div><div class="duel-actions">${canRematch ? `<button id="series-rematch" class="primary">REMATCH SERIES</button>` : ""}<button id="series-return" class="outline">${multiplayer ? "RETURN TO LOBBY" : "CHOOSE ANOTHER MODE"}</button></div></section>`);
}

function layout(content: string) {
  const navButton = (target: Page, label: string) => `<button data-page="${target}"${page === target ? " aria-current=\"page\"" : ""}>${label}</button>`;
  return `<main class="shell">
    <header class="masthead"><button class="brand" data-page="home" aria-label="High Noon Showdown home"><span>HN</span> HIGH NOON SHOWDOWN</button><nav aria-label="Primary navigation">${navButton("home", "HOME")}${navButton("mode-select", "PLAY")}${navButton("multiplayer", "MULTIPLAYER")}${navButton("profile", "PROFILE")}<button id="sound-toggle" aria-pressed="${isMuted()}">${isMuted() ? "UNMUTE" : "MUTE"}</button>${navButton("how-to", "HOW TO PLAY")}</nav></header>
    ${content}
    <footer><span>ORIGINAL WESTERN DUEL GAME</span><span>ONE BELL. ONE SHOT.</span><span>VERSION ${appVersion}</span></footer>
  </main>`;
}

// How long the other player keeps still before this one is offered to leave. Loading the page again takes a few seconds,
// and his action still counts after that, as long as the round is open.
const silentRivalMs = 15_000;
// From then on the rival is silent. The round waits for him and for the host, who settles it, and either may be gone.
function silentRivalAt() {
  const shared = liveRoom()?.roundState.round;
  const mine = multiplayerRoom?.hostId === multiplayerUserId ? shared?.hostAction : shared?.guestAction;
  if (!shared || !mine || shared.winner) return undefined;
  // Until the time is up he can still shoot or choose.
  const end = shared.endAt ?? shared.decisionEndsAt;
  return Math.max(Date.parse(mine.at), end ? multiplayer.localTime(end) : 0) + silentRivalMs;
}
function gameButtons() {
  const silentAt = silentRivalAt();
  const leave = silentAt !== undefined && Date.now() >= silentAt ? `<div class="silent-rival"><p class="waiting-note">NO WORD FROM YOUR RIVAL. WAIT, OR LEAVE THE ROOM.</p><button id="leave-duel" class="outline">LEAVE ROOM</button></div>` : "";
  return leave + fullscreenButton();
}
let silentRivalTimer: number | undefined;
function watchSilentRival() {
  window.clearTimeout(silentRivalTimer);
  if (page !== "game" || silentRivalAt() === undefined || root.querySelector(".silent-rival")) return;
  silentRivalTimer = window.setTimeout(() => { if (page === "game") renderCountdown(); watchSilentRival(); }, 1000);
}

function fullscreenButton() {
  const isFullscreen = document.fullscreenElement !== null;
  return `<button id="fullscreen-toggle" class="outline fullscreen-toggle" aria-pressed="${isFullscreen}">${isFullscreen ? "EXIT FULL SCREEN" : "FULL SCREEN"}</button>`;
}

function mobileQuickDrawWait() { return mobileViewport.matches; }

function mobileQuickDrawWaiting() {
  if (!mobileViewport.matches) return false;
  const shared = liveRoom()?.roundState.round;
  if (shared) return (shared.gameMode ?? multiplayerRoom!.mode) === "original-quick-draw" && Date.now() < multiplayer.localTime(shared.startAt);
  return (round.mode === "original-quick-draw" || round.mode === "ghost-challenge") && round.phase === "waiting";
}

function updateFullscreenToggle() {
  const button = root.querySelector<HTMLButtonElement>("#fullscreen-toggle");
  if (!button) return;
  const isFullscreen = document.fullscreenElement !== null;
  button.textContent = isFullscreen ? "EXIT FULL SCREEN" : "FULL SCREEN";
  button.setAttribute("aria-pressed", String(isFullscreen));
}

function toggleFullscreen() {
  if (document.fullscreenElement) {
    const exit = document.exitFullscreen;
    if (exit) void exit.call(document).catch(() => undefined);
  } else {
    const request = document.documentElement.requestFullscreen;
    if (document.fullscreenEnabled && request) void request.call(document.documentElement).catch(() => undefined);
  }
}

function homeView() {
  return layout(`<section class="hero"><div class="sun"></div><div class="mesa mesa-far"></div><div class="mesa mesa-near"></div><div class="dust"></div><div class="hero-copy"><p class="eyebrow">A QUICK-DRAW DUEL AT SUNSET</p><h1>HIGH NOON<br><i>SHOWDOWN</i></h1><div class="hero-actions"><div class="hero-primary-actions"><button class="primary" data-page="mode-select">PLAY VS AI</button><button class="primary" data-page="multiplayer">MULTIPLAYER</button></div><button class="outline hero-how-to" data-page="how-to">HOW TO PLAY</button></div></div><p class="corner-note">NO EXTERNAL ASSETS<br>ORIGINAL FRONTIER TALE</p></section>
  <section class="home-cards home-dispatch"><article><p class="eyebrow">THE BOARD</p><h2>Pick your test.</h2><p>Draw fast, type under pressure, trace a trail, break bottles, or settle it with Rock Paper Scissors.</p><button class="text-button" data-page="mode-select">VIEW AI MODES</button></article><article><p class="eyebrow">THE STREET</p><h2>Face a real rival.</h2><p>Use a private room for friends or enter Casual Quick Game to find another gunslinger.</p><button class="text-button" data-page="multiplayer">ENTER MULTIPLAYER</button></article><article><p class="eyebrow">YOUR LEGEND</p><h2>${profile.title}</h2><p>Build streaks, earn badges, and challenge the Ghost with the best draw this browser has recorded.</p><button class="text-button" data-page="profile">VIEW PROFILE</button></article></section>`);
}

function profileView() {
  const rows = Object.entries(profile.modes).map(([gameMode, value]) => {
    const modeStats = value!;
    return `<tr><th>${gameMode.replaceAll("-", " ").toUpperCase()}</th><td>${modeStats.played}</td><td>${modeStats.wins} / ${modeStats.losses}</td><td>${modeStats.bestReactionMs === null ? "--" : `${modeStats.bestReactionMs} MS`}</td></tr>`;
  }).join("") || `<tr><td colspan="4">No rounds recorded yet. Practice against Ash to build your legend.</td></tr>`;
  return layout(`<section class="page-header"><p class="eyebrow">LOCAL PLAYER PROFILE</p><h1>${profile.title}</h1><p>Your profile stays on this device. No account or personal information is required.</p></section><section class="profile-card"><form id="profile-form"><label for="display-name">DISPLAY NAME <input id="display-name" maxlength="24" value="${escapeHtml(profile.displayName)}" autocomplete="nickname" /></label><button class="primary">SAVE NAME</button></form><div class="profile-stats"><div><span>WIN STREAK</span><b>${profile.winStreak}</b></div><div><span>BEST STREAK</span><b>${profile.bestWinStreak}</b></div><div><span>CAREER</span><b>${stats.wins} W / ${stats.losses} L</b></div></div><p class="eyebrow">BADGES</p><p class="badges">${profile.badges.length ? profile.badges.map(badge => `<span>${badge}</span>`).join("") : "Earn your first win to pin a badge here."}</p></section><section class="profile-history"><h2>Mode Record</h2><table><thead><tr><th>MODE</th><th>PLAYED</th><th>W / L</th><th>BEST DRAW</th></tr></thead><tbody>${rows}</tbody></table></section>`);
}

function modeSelectView() {
  const selectedMode = (value: GameMode) => mode === value ? " data-selected=\"true\"" : "";
  const selectedDifficulty = (value: AiDifficulty) => aiDifficulty === value ? " data-selected=\"true\" aria-pressed=\"true\"" : " aria-pressed=\"false\"";
  return layout(`<section class="page-header"><p class="eyebrow">PLAY VS AI</p><h1>Choose Your Duel</h1><p>Choose an original duel and Ash Mercer's ability. Quick Draw and Word Duel retain their unpredictable wait.</p></section><section class="mode-cards"><article${selectedMode("original-quick-draw")}><p class="eyebrow">MODE 01</p><h2>Original Quick Draw</h2><p>Wait for DRAW!, then shoot once with a click, tap, or Space. Fastest reaction wins.</p><button class="outline" data-mode="original-quick-draw">${mode === "original-quick-draw" ? "SELECTED" : "SELECT QUICK DRAW"}</button></article><article${selectedMode("word-duel")}><p class="eyebrow">MODE 02</p><h2>Word Duel</h2><p>Wait for the signal, then type the one word shown: SHOOT, DRAW, or POW. Exact spelling wins the draw.</p><button class="outline" data-mode="word-duel">${mode === "word-duel" ? "SELECTED" : "SELECT WORD DUEL"}</button></article><article${selectedMode("trail-trace")}><p class="eyebrow">MODE 03</p><h2>Trail Trace</h2><p>Hold a mouse, finger, or pen on the canvas and follow the winding trail. Progress and line accuracy set your score.</p><button class="outline" data-mode="trail-trace">${mode === "trail-trace" ? "SELECTED" : "SELECT TRAIL TRACE"}</button></article></section><section class="difficulty-select" aria-labelledby="difficulty-title"><p class="eyebrow">ASH MERCER'S ABILITY</p><h2 id="difficulty-title">Choose Difficulty</h2><p>For Trail Trace, difficulty changes Ash's simulated tracing score. For the other duels, it changes reaction time.</p><div class="difficulty-options"><button data-ai-difficulty="easy"${selectedDifficulty("easy")}><b>EASY</b><span>Forgiving trail or slow draw</span></button><button data-ai-difficulty="normal"${selectedDifficulty("normal")}><b>NORMAL</b><span>Town-standard rival</span></button><button data-ai-difficulty="hard"${selectedDifficulty("hard")}><b>HARD</b><span>Precise trail or fast draw</span></button></div><button class="primary start-ai-duel" id="start-ai-duel">PLAY ${mode === "trail-trace" ? "TRAIL TRACE" : mode === "word-duel" ? "WORD DUEL" : "QUICK DRAW"} · ${aiDifficulty.toUpperCase()}</button></section>`);
}

function traceView(seed: number, title: string, prompt: string, result?: string, disabled = false, start = false) {
  return layout(`<section class="trace-game"><div class="trace-heading"><p class="eyebrow">${title}</p><h1>${result ?? "TRACE THE TRAIL"}</h1><p>${prompt}</p></div><canvas id="trail-canvas" class="trail-canvas" aria-label="Trace the glowing winding trail" data-seed="${seed}" ${disabled ? "data-disabled=true" : ""}></canvas><p class="trace-hint">PRESS, HOLD, AND FOLLOW THE GOLD LINE. RELEASE TO SUBMIT.</p>${start ? `<button id="shot-button" class="primary">START TRAIL</button>` : ""}${gameButtons()}</section>`);
}

function bottleShotView(seed: number, startAt: number | undefined, endAt: number | undefined, title: string, score: number, opponentScore?: number, result?: string, submitted = false) {
  const now = Date.now();
  const waiting = startAt !== undefined && now < startAt;
  const ended = endAt !== undefined && now >= endAt;
  const waveIndex = startAt === undefined ? -1 : Math.floor((now - startAt) / bottleTargetMs);
  const bottles = !waiting && !ended && waveIndex >= 0 ? createBottleSchedule(seed).slice(waveIndex * bottlesPerWave, (waveIndex + 1) * bottlesPerWave) : [];
  const seconds = endAt ? Math.max(0, Math.ceil((endAt - now) / 1000)) : 30;
  const seriesControl = title.startsWith("LIVE") && multiplayerRoom?.mode === "showdown-series" && result ? multiplayerRoom.roundState.round?.winner === "tie" ? " Tie round: the host retains control for the replay." : canStartMultiplayerRound() ? " You won the prior round, so you control the next round." : " The prior-round winner controls the next round." : "";
  const prompt = result ? `You scored ${score}; ${opponentScore === undefined ? "Ash" : "your rival"} scored ${opponentScore ?? 0}.${seriesControl}` : waiting ? "Get set. The shared bottle run starts together." : ended ? (submitted ? "Score sent. Waiting for the host to settle the round." : "Time is up. Sending your score.") : "Shoot green and blue bottles for +10. Red bottles and empty-range shots cost 10. Each bottle breaks after one hit.";
  const bottleButtons = bottles.filter(target => !bottleHitIds.has(target.id)).map(target => `<button class="bottle bottle-${target.kind}" data-bottle-id="${target.id}" style="left:${target.x}%;top:${target.y}%" aria-label="Shoot ${target.kind} bottle">${target.kind === "red" ? "-10" : "+10"}</button>`).join("");
  return layout(`<section class="bottle-game"><div class="bottle-heading"><p class="eyebrow">${title}</p><h1>${result ?? (waiting ? "GET READY" : ended ? "TIME" : "BOTTLE SHOT")}</h1><p>${prompt}</p></div><div class="bottle-stats"><span><b>${seconds}</b> SEC</span><span><b>${score}</b> SCORE</span><span>GREEN / BLUE <b>+10</b></span><span>RED / MISS <b>-10</b></span></div><div class="bottle-range" tabindex="-1" aria-live="polite">${bottleButtons}</div><p class="trace-hint">${waiting ? "SIX TARGETS APPEAR ON THE BELL." : "TAP OR CLICK A BOTTLE ONCE. EMPTY-RANGE SHOTS COST 10. SIX TARGETS CHANGE EVERY 1.5 SECONDS."}</p>${startAt === undefined ? `<button id="shot-button" class="primary">START BOTTLE SHOT</button>` : result ? `<div class="duel-actions">${title.startsWith("LIVE") && canStartMultiplayerRound() ? `<button id="next-round" class="primary">NEXT ROUND</button>` : ""}${title.startsWith("LIVE") ? `<button id="leave-duel" class="outline">LEAVE ROOM</button>` : ""}</div>` : ""}${gameButtons()}</section><section class="scoreboard"><div><span>YOUR SCORE</span><b>${score}</b></div><div><span>${opponentScore === undefined ? "TARGET" : "RIVAL SCORE"}</span><b>${opponentScore ?? "--"}</b></div><div><span>ROUND TIME</span><b>30 SEC</b></div><div><span>MODE</span><b>BOTTLE SHOT</b></div></section>`);
}

function gameView() {
  if (liveRoom()?.roundState.round) return multiplayerGameView();
  if (mode === "showdown-series" && (seriesPlayerWins === 3 || seriesOpponentWins === 3)) return seriesChampionView(seriesPlayerWins === 3);
  if (mode === "showdown-series" && seriesPresentation) return showdownPresentationView();
  if (round.mode === "rock-paper-scissors") return rpsView(round.playerChoice, round.opponentChoice, round.result, `ROCK PAPER SCISSORS · ${aiDifficulty.toUpperCase()}`, [seriesPlayerWins, seriesOpponentWins], round.decisionEndsAt, round.number, seriesPlayerWins === 3 || seriesOpponentWins === 3);
  if (round.mode === "trail-trace") {
    const result = round.result;
    const prompt = result ? `${result.message} You ${round.playerScore} points. Ash ${result.opponentReactionMs} points.` : "Start at the left marker, keep your pointer near the trail, and reach its far end.";
    return traceView(round.pathSeed, `TRAIL TRACE · ${aiDifficulty.toUpperCase()} · ROUND ${String(round.number || 1).padStart(2, "0")}`, prompt, result?.outcome === "win" ? "YOU WIN" : result ? "ASH TAKES IT" : undefined, Boolean(result) || round.phase === "menu", round.phase === "menu" || round.phase === "result");
  }
  if (round.mode === "bottle-shot") {
    const result = round.result;
    return bottleShotView(round.targetSeed, round.startAt, round.endAt, `BOTTLE SHOT · ${aiDifficulty.toUpperCase()} · ROUND ${String(round.number || 1).padStart(2, "0")}`, round.playerScore ?? bottleScoreTotal, result?.opponentReactionMs, result?.outcome === "win" ? "YOU WIN" : result ? "ASH TAKES IT" : undefined);
  }
  const result = round.result;
  const phase = round.phase;
  const wordMode = round.mode === "word-duel";
  const quickDrawMode = round.mode === "original-quick-draw" || round.mode === "ghost-challenge";
  const ghostMode = round.mode === "ghost-challenge";
  const ghostRecord = stats.best;
  const ghostTarget = round.opponentReactionMs ?? ghostRecord ?? ghostStarterTargetMs;
  const word = round.mode === "word-duel" ? round.word : undefined;
  const label = phase === "waiting" ? "WAIT" : wordMode && phase === "word" ? word! : quickDrawMode && phase === "draw" ? "DRAW!" : result ? result.outcome.toUpperCase().replace("-", " ") : "THE STREET IS QUIET";
  const prompt = phase === "waiting" ? ghostMode ? `Wait for DRAW!. Beat ${ghostTarget} MS; an early action loses.` : "Wait for the signal. An early action loses the round." : wordMode && phase === "word" ? "Type the word exactly, then press Enter." : quickDrawMode && phase === "draw" ? ghostMode ? `DRAW! Beat your ${ghostRecord === null ? "starter" : "personal-best"} target of ${ghostTarget} MS.` : "DRAW! Shoot once before Ash reacts." : result ? ghostMode ? result.outcome === "win" ? `NEW GHOST RECORD: ${result.reactionMs} MS. Your next target is faster.` : result.outcome === "false-start" ? "False start. Your Ghost does not draw before the bell." : `Your Ghost held at ${ghostTarget} MS. Beat it to set the next record.` : result.message : ghostMode ? ghostRecord === null ? `No Ghost record yet. Beat the approachable ${ghostStarterTargetMs} MS starter target; your first success becomes your record.` : `Your Ghost target is your ${ghostRecord} MS personal best. Beat it to set a new record.` : "Face the challenger when you are ready.";
  const button = phase === "menu" ? "START DUEL" : phase === "result" ? "REMATCH" : quickDrawMode && phase === "draw" ? "SHOOT" : "FIRE";
  const action = phase === "waiting" ? `<p class="waiting-note">${quickDrawMode && mobileQuickDrawWait() ? "WAIT FOR DRAW!" : "SIGNAL INCOMING"}</p>` : wordMode && phase === "word" ? `<form id="word-form" class="word-entry"><label for="word-input">TYPE THE SIGNAL</label><input id="word-input" autocomplete="off" autocapitalize="off" inputmode="text" spellcheck="false" enterkeyhint="done" aria-label="Type the signal word and press Enter" /></form>` : `<button id="shot-button" class="primary shot-button">${button}</button><p class="key-hint">CLICK / TAP / <kbd>SPACE</kbd></p>`;
  return layout(`<section class="duel${ghostMode ? " ghost-duel" : ""}" data-phase="${phase}" data-result="${result?.outcome ?? ""}"><div class="duel-sky"><div class="duel-sun"></div><div class="cloud cloud-one"></div><div class="cloud cloud-two"></div></div><div class="horizon"></div><div class="street"></div><div class="opponent" aria-hidden="true"><span class="hat"></span><span class="head"></span><span class="torso"></span><span class="arm"></span></div><div class="gunslinger" aria-hidden="true"><span class="player-hat"></span><span class="player-body"></span><span class="hand"><i class="revolver"><b></b></i></span><span class="holster"></span><span class="flash"></span></div><div class="duel-panel"><p class="eyebrow">${ghostMode ? "BEAT YOUR BEST · GHOST CHALLENGE" : quickDrawMode ? "ORIGINAL QUICK DRAW" : "WORD DUEL"} · ${ghostMode ? "AI ONLY" : aiDifficulty.toUpperCase()} · ROUND ${String(round.number || 1).padStart(2, "0")}</p><h1>${label}</h1><p class="duel-prompt" aria-live="assertive">${prompt}</p>${ghostMode ? `<p class="ghost-target">${ghostRecord === null ? "STARTER TARGET" : "YOUR BEST"} <b>${ghostTarget} MS</b></p>` : ""}${result ? `<div class="scoreline"><span>YOU ${result.reactionMs ? `${result.reactionMs} MS` : "EARLY"}</span><span>${ghostMode ? "GHOST TARGET" : "RIVAL"} ${result.opponentReactionMs} MS</span></div>` : ""}<div class="duel-controls">${action}${gameButtons()}</div></div></section><section class="scoreboard"><div><span>WINS</span><b>${stats.wins}</b></div><div><span>LOSSES</span><b>${stats.losses}</b></div><div><span>${ghostMode ? "GHOST RECORD" : "LOCAL BEST"}</span><b>${ghostMode ? (ghostRecord === null ? "--" : `${ghostRecord} MS`) : stats.best ? `${stats.best} MS` : "--"}</b></div><div><span>${ghostMode ? "TARGET" : "DIFFICULTY"}</span><b>${ghostMode ? `${ghostTarget} MS` : aiDifficulty.toUpperCase()}</b></div></section>`);
}

function rpsView(playerChoice?: RpsChoice, opponentChoice?: RpsChoice, result?: DuelResult, title = "ROCK PAPER SCISSORS", seriesScore = [seriesPlayerWins, seriesOpponentWins], decisionEndsAt?: number, roundNumber = round.number, matchWinner?: boolean, hostCanDeal = true, startsAt?: number) {
  const seconds = decisionEndsAt ? Math.max(0, Math.ceil((decisionEndsAt - Date.now()) / 1000)) : 0;
  const notStarted = startsAt !== undefined && Date.now() < startsAt;
  const prompt = result ? (matchWinner ? `${result.message} ${result.outcome === "win" ? "You take the match." : "Your rival takes the match."}` : `${result.message} ${title.startsWith("SHOWDOWN") ? (result.outcome === "tie" ? "Tie round: the host retains control for the replay." : hostCanDeal ? "You won the prior round, so you control the next round." : "The prior-round winner controls the next round.") : title.startsWith("LIVE") ? "The host starts the next round." : "Start the next round."}`) : notStarted ? "Hold your sign. Both hands reveal on the shared bell." : playerChoice ? "Choice locked. Waiting for your rival to reveal." : "Choose simultaneously: Rock beats Scissors, Scissors beats Paper, Paper beats Rock.";
  const live = title.startsWith("LIVE") || title.startsWith("SHOWDOWN");
  const actions = result ? (matchWinner && live ? `<button id="leave-duel" class="outline">LEAVE ROOM</button>` : live && !hostCanDeal ? `<p class="waiting-note">${title.startsWith("SHOWDOWN") ? "PRIOR-ROUND WINNER STARTS NEXT" : "HOST STARTS THE NEXT ROUND"}</p>` : `<button id="shot-button" class="primary">${matchWinner ? "PLAY NEW MATCH" : "NEXT ROUND"}</button>`) : !decisionEndsAt ? `<button id="shot-button" class="primary">START MATCH</button>` : `<div class="rps-actions">${(["rock", "paper", "scissors"] as RpsChoice[]).map(choice => `<button class="primary" data-rps-choice="${choice}" ${playerChoice || seconds === 0 || notStarted ? "disabled" : ""}>${choice.toUpperCase()}</button>`).join("")}</div>`;
  return layout(`<section class="rps-game"><p class="eyebrow">${title} · ROUND ${String(roundNumber).padStart(2, "0")}</p><h1>${result ? (result.outcome === "tie" ? "TIE" : matchWinner ? (result.outcome === "win" ? "MATCH WON" : "MATCH LOST") : result.outcome === "win" ? "ROUND WON" : "ROUND LOST") : "MAKE YOUR SIGN"}</h1><div class="rps-choices"><div><span>YOUR CHOICE</span><b>${playerChoice?.toUpperCase() ?? "HIDDEN"}</b></div><div><span>RIVAL'S CHOICE</span><b>${result ? opponentChoice?.toUpperCase() : "HIDDEN"}</b></div></div><p class="duel-prompt">${prompt}</p>${!result ? `<p class="waiting-note">DECISION TIME: ${seconds} SEC</p>` : ""}${actions}${gameButtons()}</section><section class="scoreboard"><div><span>MATCH YOU</span><b>${seriesScore[0]}</b></div><div><span>MATCH RIVAL</span><b>${seriesScore[1]}</b></div><div><span>FIRST TO</span><b>3</b></div><div><span>ROUND</span><b>${roundNumber}</b></div></section>`);
}

function multiplayerGameView() {
  const room = multiplayerRoom!;
  const shared = room.roundState.round!;
  const isHost = room.hostId === multiplayerUserId;
  const mine = isHost ? shared.hostAction : shared.guestAction;
  const opponent = isHost ? shared.guestAction : shared.hostAction;
  const wordMode = room.mode === "word-duel";
  const traceMode = room.mode === "trail-trace";
  const bottleMode = room.mode === "bottle-shot";
  const activeMode = shared.gameMode ?? room.mode;
  const ended = Boolean(shared.winner);
  const won = shared.winner === (isHost ? "host" : "guest");
  if (room.mode === "showdown-series" && shared.matchWinner) return seriesChampionView(won, true, isHost, isHost ? shared.seriesHostWins ?? 0 : shared.seriesGuestWins ?? 0, isHost ? shared.seriesGuestWins ?? 0 : shared.seriesHostWins ?? 0);
  if (activeMode === "rock-paper-scissors") {
    const title = `${room.mode === "showdown-series" ? "SHOWDOWN SERIES" : "LIVE ROCK PAPER SCISSORS"} · ROOM ${room.code}`;
    const result = ended ? { outcome: shared.winner === "tie" ? "tie" : won ? "win" : "loss", opponentReactionMs: 0, message: shared.winner === "tie" ? "Matching signs tie; the host controls the replay." : "Rock beats Scissors, Scissors beats Paper, Paper beats Rock." } as DuelResult : undefined;
    return rpsView(mine?.choice, opponent?.choice, result, title, [isHost ? shared.seriesHostWins ?? 0 : shared.seriesGuestWins ?? 0, isHost ? shared.seriesGuestWins ?? 0 : shared.seriesHostWins ?? 0], shared.decisionEndsAt ? multiplayer.localTime(shared.decisionEndsAt) : undefined, shared.seriesRound ?? 1, Boolean(shared.matchWinner), canStartMultiplayerRound(room), multiplayer.localTime(shared.startAt)).replace("id=\"shot-button\"", `id="next-round"`);
  }
  if (activeMode === "bottle-shot") {
    const mineScore = mine?.score ?? bottleScoreTotal;
    return bottleShotView(shared.targetSeed!, multiplayer.localTime(shared.startAt), multiplayer.localTime(shared.endAt!), `LIVE BOTTLE SHOT · ROOM ${room.code}`, mineScore, opponent?.score, ended ? (shared.winner === "tie" ? "TIE" : won ? "YOU WIN" : "YOU LOSE") : undefined, Boolean(mine));
  }
  if (activeMode === "trail-trace") {
    // The bell draws this page once, so the page must not ask the clock again.
    const opened = multiplayerSignal?.roundId === shared.id;
    const mineScore = mine?.score;
    const opponentScore = opponent?.score;
    const canControl = canStartMultiplayerRound(room);
    const prompt = ended ? `You scored ${mineScore ?? 0}; your rival scored ${opponentScore ?? 0}. ${room.mode === "showdown-series" ? (shared.winner === "tie" ? "Tie round: the host retains control for the replay." : canControl ? "You won the prior round, so you control the next round." : "The prior-round winner controls the next round.") : isHost ? "Start the next round when ready." : "Wait for the host to start the next round."}` : !opened ? "Hold at the marker. The shared trail opens on the bell." : mine ? "Score submitted. Waiting for your rival's trace." : "Start at the left marker, hold your pointer on the canvas, and release after reaching the far end.";
    const controls = ended ? `<div class="duel-actions">${canControl ? `<button id="next-round" class="primary">NEXT ROUND</button>` : ""}<button id="leave-duel" class="outline">LEAVE ROOM</button></div>` : "";
    return layout(`<section class="trace-game"><div class="trace-heading"><p class="eyebrow">LIVE TRAIL TRACE · ROOM ${room.code}</p><h1>${ended ? (shared.winner === "tie" ? "TIE" : won ? "YOU WIN" : "YOU LOSE") : mine ? "SCORE LOCKED" : "TRACE THE TRAIL"}</h1><p>${prompt}</p></div><canvas id="trail-canvas" class="trail-canvas" aria-label="Trace the shared winding trail" data-seed="${shared.pathSeed}" ${mine || ended || !opened ? "data-disabled=true" : ""}></canvas><p class="trace-hint">BOTH PLAYERS TRACE THIS SAME SEEDED TRAIL. HIGHEST SCORE WINS.</p>${controls}${gameButtons()}</section><section class="scoreboard"><div><span>YOUR SCORE</span><b>${mineScore ?? "--"}</b></div><div><span>RIVAL SCORE</span><b>${opponentScore ?? "--"}</b></div><div><span>YOUR PROGRESS</span><b>${mine?.progress ?? "--"}${mine ? "%" : ""}</b></div><div><span>YOUR ACCURACY</span><b>${mine?.accuracy ?? "--"}${mine ? "%" : ""}</b></div></section>`);
  }
  const waiting = !multiplayerSignal || multiplayerSignal.roundId !== shared.id;
  const label = ended ? (shared.winner === "tie" ? "TIE" : won ? "YOU WIN" : "YOU LOSE") : waiting ? "WAIT" : activeMode === "word-duel" ? shared.word! : "DRAW!";
  const canControl = canStartMultiplayerRound(room);
  const prompt = ended ? `${shared.winner === "tie" ? "Tie round." : mine?.falseStart ? "False start." : won ? "You were first on the signal." : "Your opponent was first on the signal."} ${shared.matchWinner ? "Series complete." : room.mode === "showdown-series" ? (shared.winner === "tie" ? "The host retains control for the replay." : canControl ? "You won the prior round, so you control the next round." : "The prior-round winner controls the next round.") : isHost ? "Start the next round when ready." : "Wait for the host to start the next round."}` : waiting ? "Shared signal incoming. An early action loses." : activeMode === "word-duel" ? "Type the shared word exactly, then press Enter." : "DRAW! Send your one shot.";
  const action = ended
    ? `<div class="duel-actions">${canControl ? `<button id="next-round" class="primary">NEXT ROUND</button>` : `<p class="waiting-note">${room.mode === "showdown-series" ? "PRIOR-ROUND WINNER CHOOSES NEXT" : "HOST CHOOSES THE NEXT ROUND"}</p>`}<button id="leave-duel" class="outline" ${multiplayerBusy ? "disabled" : ""}>LEAVE ROOM</button></div>`
    : waiting ? activeMode === "original-quick-draw" && mobileQuickDrawWait()
      ? `<p class="waiting-note">WAIT FOR DRAW!</p>`
      : `<button id="shot-button" class="outline mobile-wait-control" ${multiplayerActionBusy || mine ? "disabled" : ""}>FALSE START</button><p class="key-hint">EARLY ACTION LOSES</p>`
    : activeMode === "word-duel" ? `<form id="word-form" class="word-entry"><label for="word-input">TYPE THE SIGNAL</label><input id="word-input" autocomplete="off" autocapitalize="off" inputmode="text" spellcheck="false" enterkeyhint="done" ${multiplayerActionBusy || mine ? "disabled" : ""} aria-label="Type the shared signal word and press Enter" /></form>`
    : `<button id="shot-button" class="primary shot-button" ${multiplayerActionBusy || mine ? "disabled" : ""}>SHOOT</button><p class="key-hint">CLICK / TAP / <kbd>SPACE</kbd></p>`;
  const resultRows = ended || mine || opponent ? `<div class="scoreline multiplayer-score"><span>YOU ${mine?.falseStart ? "EARLY" : mine ? `${mine.reactionMs} MS` : "--"}</span><span>RIVAL ${opponent?.falseStart ? "EARLY" : opponent ? `${opponent.reactionMs} MS` : "--"}</span></div>` : "";
  return layout(`<section class="duel" data-phase="${waiting ? "waiting" : activeMode === "word-duel" ? "word" : "draw"}" data-result="${ended ? (won ? "win" : "loss") : ""}"><div class="duel-sky"><div class="duel-sun"></div><div class="cloud cloud-one"></div><div class="cloud cloud-two"></div></div><div class="horizon"></div><div class="street"></div><div class="opponent" aria-hidden="true"><span class="hat"></span><span class="head"></span><span class="torso"></span><span class="arm"></span></div><div class="gunslinger" aria-hidden="true"><span class="player-hat"></span><span class="player-body"></span><span class="hand"><i class="revolver"><b></b></i></span><span class="holster"></span><span class="flash"></span></div><div class="duel-panel"><p class="eyebrow">LIVE ${activeMode === "word-duel" ? "WORD DUEL" : "ORIGINAL QUICK DRAW"} · ROOM ${room.code}</p><h1>${label}</h1><p class="duel-prompt" aria-live="assertive">${prompt}</p>${resultRows}<div class="duel-controls">${action}${gameButtons()}</div></div></section><section class="scoreboard"><div><span>SERIES</span><b>${room.mode === "showdown-series" ? `${shared.seriesHostWins ?? 0} - ${shared.seriesGuestWins ?? 0}` : ended ? (won ? "WIN" : "LOSS") : "LIVE"}</b></div><div><span>YOUR REACTION</span><b>${mine?.falseStart ? "EARLY" : mine ? `${mine.reactionMs} MS` : "--"}</b></div><div><span>RIVAL REACTION</span><b>${opponent?.falseStart ? "EARLY" : opponent ? `${opponent.reactionMs} MS` : "--"}</b></div><div><span>ROOM</span><b>${room.code}</b></div></section>`);
}

function modeOptions(selected: MultiplayerGameMode) {
  return `<option value="original-quick-draw" ${selected === "original-quick-draw" ? "selected" : ""}>QUICK DRAW</option><option value="word-duel" ${selected === "word-duel" ? "selected" : ""}>WORD DUEL</option><option value="trail-trace" ${selected === "trail-trace" ? "selected" : ""}>TRAIL TRACE</option><option value="bottle-shot" ${selected === "bottle-shot" ? "selected" : ""}>BOTTLE SHOT</option><option value="rock-paper-scissors" ${selected === "rock-paper-scissors" ? "selected" : ""}>ROCK PAPER SCISSORS</option><option value="showdown-series" ${selected === "showdown-series" ? "selected" : ""}>SHOWDOWN SERIES</option>`;
}

function searchTime() {
  const seconds = quickMatchStartedAt ? Math.floor((Date.now() - quickMatchStartedAt) / 1000) : 0;
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
// Only the clock changes every second. A redraw would close an open list and interrupt typing below it.
function updateSearchTime() {
  const time = root.querySelector("#search-time");
  if (time) time.textContent = searchTime();
}

// In Quick Game nobody else can find the room, so an open seat would stay empty.
const canOpenSeat = () => quickMatchStatus !== "matched" && multiplayer.guestIsSilent();
function multiplayerView() {
  if (!multiplayer.isConfigured()) return layout(`<section class="page-header"><p class="eyebrow">TWO GUNSLINGERS. ONE STREET.</p><h1>Multiplayer</h1><p>Invite a friend to a live lobby, then ready up for the next duel.</p></section><section class="lobby"><div class="lobby-error" role="alert">SUPABASE CONFIGURATION REQUIRED</div><p>Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> to your environment, then redeploy. See <code>.env.example</code> and README.md for setup.</p></section>`);
  const room = multiplayerRoom;
  const isHost = room?.hostId === multiplayerUserId;
  const ownReady = isHost ? room?.roundState.hostReady : room?.roundState.guestReady;
  const disabled = multiplayerBusy ? "disabled" : "";
  const hostLabel = room ? (isHost ? `${escapeHtml(profile.displayName)} (HOST)` : escapeHtml(room.roundState.hostName ?? "HOST CONNECTED")) : "YOUR SEAT";
  const guestLabel = room?.guestId ? (isHost ? escapeHtml(room.roundState.guestName ?? "GUEST CONNECTED") : escapeHtml(profile.displayName)) : "OPEN SEAT";
  const transportLabel = multiplayer.transportStatus() === "connected" ? "PEER LINK CONNECTED" : multiplayer.transportStatus() === "connecting" ? "PEER LINK CONNECTING" : multiplayer.transportStatus() === "unavailable" ? "PEER LINK UNAVAILABLE: DATABASE FALLBACK" : "DATABASE FALLBACK";
  const turnLabel = ({ "not-configured": "TURN OFF: NO AUTHORITY URL", "invalid-url": "TURN OFF: INVALID AUTHORITY URL", "ticket-required": "TURN OFF: AUTH TICKET REQUIRED", requesting: "TURN: REQUESTING RELAY", "relay-ready": "TURN: RELAY CREDENTIALS READY", "ticket-rejected": "TURN OFF: TICKET REJECTED", unavailable: "TURN OFF: AUTHORITY UNAVAILABLE", "invalid-response": "TURN OFF: INVALID AUTHORITY RESPONSE" } as const)[multiplayer.turnStatus()];
  const duel = room?.status === "playing" ? room.roundState.round : undefined;
  const message = multiplayerNotice || (room ? (duel ? duel.winner ? "The round is over. Go back to see how it ended." : "The duel is still on." : room.status === "ready" ? `Both gunslingers are ready. ${transportLabel}.` : room.guestId ? `Both players must ready up. ${transportLabel}.` : "Share this code with your opponent, then wait for them to join.") : "Create a private room or join your friend's code. Anonymous sign-in happens automatically.");
  const quickMessage = quickMatchNotice || (quickMatchStatus === "searching" ? `Searching for a ${quickMatchMode.replaceAll("-", " ")} rival. Your place is held while this screen is open.` : quickMatchStatus === "matched" ? "Match found. Your duel room is ready." : "Choose a mode, then search the public Quick Game queue.");
  const roomControls = room
    ? `<div class="lobby-controls">${duel ? `<button class="primary" id="back-to-duel" ${disabled}>BACK TO THE DUEL</button>` : ""}${duel && !duel.winner ? "" : `<button class="${duel ? "outline" : "primary"}" id="ready-room" ${disabled}>${ownReady ? "NOT READY" : "READY UP"}</button>`}<button class="outline" id="leave-room" ${disabled}>LEAVE ROOM</button></div>${canOpenSeat() ? `<div class="silent-rival"><p class="waiting-note">NO WORD FROM YOUR RIVAL. WAIT, OR OPEN THE SEAT FOR SOMEBODY ELSE.</p><button class="outline" id="open-seat" ${disabled}>OPEN THE SEAT</button></div>` : ""}<p class="lobby-message" aria-live="polite">${message}</p>`
    : `<div class="queue-tabs" role="tablist"><button data-queue="casual" aria-selected="${queueKind === "casual"}">CASUAL</button><button data-queue="ranked" aria-selected="${queueKind === "ranked"}">RANKED</button></div>${queueKind === "ranked" ? `<section class="ranked-notice"><p class="eyebrow">AUTHORITATIVE PLAY</p><h2>RANKED IS NOT LIVE</h2><p>Ranked requires a deployed authority service, verified player identity, and server-timed action validation. This client has no configured competitive endpoint, so it will not place or simulate ranked matches.</p><small>Authority URL: ${authority.url ? "configured, but ranked client integration is intentionally disabled" : "not configured"}.</small></section>` : `<section class="quick-match" data-searching="${quickMatchStatus === "searching"}"><div><p class="eyebrow">CASUAL QUICK GAME</p><h2>${quickMatchStatus === "searching" ? "FINDING A RIVAL" : "PICK A STREET"}</h2></div><div class="quick-match-controls"><label>DUEL MODE<select id="quick-match-mode" ${disabled || quickMatchStatus === "searching" ? "disabled" : ""}>${modeOptions(quickMatchMode)}</select></label><button class="primary" id="quick-game" ${quickMatchStatus === "searching" ? "disabled" : disabled}>${quickMatchStatus === "searching" ? "SEARCHING" : "QUICK GAME"}</button><button class="outline" id="cancel-search" ${quickMatchStatus === "idle" ? "disabled" : disabled}>CANCEL SEARCH</button></div><div class="queue-readout"><span>MODE <b>${quickMatchMode.replaceAll("-", " ").toUpperCase()}</b></span><span>SEARCH TIME <b id="search-time">${searchTime()}</b></span><span>LINK <b>${transportLabel.replace("PEER LINK ", "")}</b></span></div><p class="quick-match-status" data-status="${quickMatchStatus}" aria-live="polite">${quickMatchStatus.toUpperCase()} · ${quickMessage}</p></section><section class="private-room"><p class="eyebrow">PRIVATE ROOM</p><p>Keep it practical: create a code for a friend, or join theirs.</p><div class="lobby-controls"><button class="primary" id="create-room" ${disabled}>CREATE ROOM</button><label>DUEL MODE<select id="room-mode" ${disabled}>${modeOptions("original-quick-draw")}</select></label></div><div class="lobby-controls"><label>ROOM CODE<input id="room-code" maxlength="6" autocomplete="off" placeholder="ABC123" ${disabled} /></label><button class="outline" id="join-room" ${disabled}>JOIN ROOM</button></div></section><p class="lobby-message" aria-live="polite">${message}</p>`}`;
  return layout(`<section class="page-header"><p class="eyebrow">TWO GUNSLINGERS. ONE STREET.</p><h1>Multiplayer</h1><p>Casual uses peer-assisted rooms and visible fallback status. Ranked is reserved for an authoritative service.</p></section><section class="lobby"><div class="lobby-status">${room ? `ROOM ${room.code} · ${room.status.toUpperCase()}` : queueKind === "casual" ? "CASUAL LOBBY" : "RANKED"}</div><div class="connection-badge" data-transport="${multiplayer.transportStatus()}">${transportLabel}</div><div class="authority-badge" data-turn-status="${multiplayer.turnStatus()}">${turnLabel}</div><p class="authority-note">TURN is optional for Casual connectivity. Without a valid short-lived ticket, this game uses STUN and the Supabase database fallback. Ranked is not enabled.</p><div class="slots"><div><span>PLAYER ONE</span><b>${hostLabel}</b><small>${room?.roundState.hostReady ? "READY" : "WAITING"}</small></div><div><span>PLAYER TWO</span><b>${guestLabel}</b><small>${room?.roundState.guestReady ? "READY" : "WAITING"}</small></div></div>${roomControls}</section>`);
}

function howToView() {
  return layout(`<section class="page-header"><p class="eyebrow">KNOW THE RULES</p><h1>How to Play</h1><p>Three original versus-AI duels, plus their shared-path multiplayer counterparts.</p></section><section class="rules"><article><b>01</b><h2>Original Quick Draw</h2><p>After <strong>DRAW!</strong>, click, tap, or press Space once to shoot. Your reaction time races Ash's.</p></article><article><b>02</b><h2>Word Duel</h2><p>After a random wait, type the displayed <strong>SHOOT</strong>, <strong>DRAW</strong>, or <strong>POW</strong> exactly and press Enter.</p></article><article><b>03</b><h2>Trail Trace</h2><p>Press and hold on the left marker, follow the glowing path, then release. Score blends how far you travel and how closely you stay on line.</p></article></section>`);
}

function resultPanel() {
  const shared = liveRoom()?.roundState.round;
  const isHost = multiplayerRoom?.hostId === multiplayerUserId;
  const winner = shared?.winner;
  const outcome = winner ? winner === "tie" ? "tie" : winner === (isHost ? "host" : "guest") ? "win" : "loss" : round.result?.outcome;
  if (!outcome) return "";
  const result = round.result;
  const mine = shared ? (isHost ? shared.hostAction : shared.guestAction) : undefined;
  const rival = shared ? (isHost ? shared.guestAction : shared.hostAction) : undefined;
  const mineScore = mine?.score ?? result?.reactionMs;
  const rivalScore = rival?.score ?? result?.opponentReactionMs;
  const modeName = (shared?.gameMode ?? (shared ? multiplayerRoom!.mode : round.mode)).replaceAll("-", " ").toUpperCase();
  const next = shared ? (canStartMultiplayerRound() && !shared.matchWinner ? `<button id="result-next" class="primary">NEXT ROUND</button>` : "") : `<button id="result-rematch" class="primary">REMATCH</button>`;
  const returnAction = shared ? `<button id="result-return" class="outline">RETURN TO LOBBY</button>` : `<button id="result-return" class="outline">CHOOSE ANOTHER MODE</button>`;
  const series = mode === "showdown-series" || liveRoom()?.mode === "showdown-series";
  const announcement = series ? outcome === "tie" ? "ROUND TIED. THE HOST DEALS THE REPLAY." : outcome === "win" ? "ROUND WON" : "ROUND LOST" : outcome === "win" ? "YOUR STORY GROWS" : outcome === "loss" ? "THE DUST SETTLES" : "HONORS EVEN";
  return `<section class="result-panel" data-outcome="${outcome}"><p class="eyebrow">ROUND REPORT · ${modeName}</p><h2>${announcement}</h2><p>${shared ? (outcome === "tie" ? "Neither side takes this round." : outcome === "win" ? "You take the round." : "Your rival takes the round.") : result?.message}</p><div class="result-metrics"><span>YOU <b>${mineScore === undefined ? "--" : `${mineScore}${typeof mineScore === "number" && (round.mode === "original-quick-draw" || round.mode === "word-duel" || round.mode === "ghost-challenge") ? " MS" : ""}`}</b></span><span>RIVAL <b>${rivalScore === undefined ? "--" : rivalScore}</b></span><span>STREAK <b>${profile.winStreak}</b></span><span>PROFILE <b>${profile.title}</b></span></div><div class="duel-actions">${next}${returnAction}</div></section>`;
}

// A redraw replaces the button under the pointer, and the browser drops a click whose button is gone
// before it is released. The countdowns wait for the release.
let pointerHeld = false;
let pressedAt = 0;
document.addEventListener("pointerdown", () => { pointerHeld = true; pressedAt = Date.now(); focusWaits = undefined; }, true);
// With the menu of the right button open, the release never comes.
for (const type of ["pointerup", "pointercancel", "contextmenu"]) document.addEventListener(type, letGo, true);
window.addEventListener("blur", () => { keyHeld = false; letGo(); });
// The space bar presses a focused button on release too.
let keyHeld = false;
document.addEventListener("keyup", event => { if (event.code === "Space" && keyHeld) { keyHeld = false; drawWaiting(); } }, true);
// So does what comes from the rival or is said about the channel, unless the button belongs to a room, a rival, a round or a page that is gone.
let roomWaits = false;
let drawnPlace = "";
const place = () => [page, multiplayerRoom?.code, multiplayerRoom?.guestId, multiplayerRoom?.status, multiplayerRoom?.roundState.round?.id].join();
function renderRoom() {
  // A line that is being drawn has its own rule in render.
  if ((pointerHeld || keyHeld) && !traceDrawing && place() === drawnPlace) roomWaits = true;
  else renderKeepingFocus();
}
function letGo() {
  pointerHeld = false;
  drawWaiting();
}
function drawWaiting() {
  // The click comes right after the release and still needs its button.
  if (roomWaits) window.setTimeout(() => { if (roomWaits && !pointerHeld && !keyHeld) renderKeepingFocus(); }, 50);
}
// Most ticks change nothing that the page shows, and a new button under the mouse starts its hover movement again.
let drawnView = "";
function renderCountdown() { if (!pointerHeld && gameView() !== drawnView) renderKeepingFocus(); }

// A redraw also drops the keyboard focus, so put it back on the same button. A bottle that is gone
// hands it to the next one, and an empty range keeps it until new bottles are up. The buttons of the lobby
// are off while the page waits for an answer; the focus comes back with them, unless the player has moved on.
let focusWaits: { selector: string; place: number } | undefined;
function renderKeepingFocus() {
  const focused = root.querySelector<HTMLElement>("button:focus-visible, select:focus-visible, .bottle-range:focus-visible");
  if (!focused) {
    const waiting = document.activeElement === document.body ? focusWaits : undefined;
    render();
    if (waiting) focusButton(waiting.selector, waiting.place);
    return;
  }
  const { bottleId, rpsChoice, page: target, queue } = focused.dataset;
  const inRange = focused.closest(".bottle-range") !== null;
  const selector = focused.id ? `#${focused.id}` : rpsChoice ? `[data-rps-choice="${rpsChoice}"]` : target ? `[data-page="${target}"]` : queue ? `[data-queue="${queue}"]` : "[data-bottle-id]";
  const place = Math.max(0, [...root.querySelectorAll(selector)].indexOf(focused));
  render();
  if (!inRange) { focusButton(selector, place); return; }
  const bottles = [...root.querySelectorAll<HTMLElement>(selector)];
  const next = bottles.find(bottle => bottle.dataset.bottleId === bottleId) ?? bottles[place] ?? bottles[bottles.length - 1] ?? root.querySelector<HTMLElement>(".bottle-range");
  next?.focus({ preventScroll: true });
}
function focusButton(selector: string, place: number) {
  const button = root.querySelectorAll<HTMLElement>(selector)[place];
  if (button?.matches(":disabled")) focusWaits = { selector, place };
  else button?.focus({ preventScroll: true });
}

// The private room form is filled in while searches start, fail and end, so a redraw hands it on.
function keepRoomForm() {
  const code = root.querySelector<HTMLInputElement>("#room-code");
  const roomMode = root.querySelector<HTMLSelectElement>("#room-mode");
  if (!code || !roomMode) return undefined;
  const focusedId = [code, roomMode].find(field => field === document.activeElement)?.id;
  const { selectionStart, selectionEnd } = code;
  return () => {
    const nextCode = root.querySelector<HTMLInputElement>("#room-code");
    const nextMode = root.querySelector<HTMLSelectElement>("#room-mode");
    if (!nextCode || !nextMode) return;
    nextCode.value = code.value;
    nextMode.value = roomMode.value;
    if (focusedId) root.querySelector<HTMLElement>(`#${focusedId}`)?.focus({ preventScroll: true });
    if (focusedId === nextCode.id) nextCode.setSelectionRange(selectionStart, selectionEnd);
  };
}

// The room can end a live game under the page: the rival leaves, the host closes the room or starts a
// rematch. The lobby shows what is left of it then. A game against Ash beside an open room stays.
let inLiveGame = false;
function leaveEndedGame() {
  const live = page === "game" && Boolean(liveRoom()?.roundState.round);
  if (inLiveGame && !live && page === "game") {
    clearTimers();
    page = "multiplayer";
    if (multiplayerRoom && !multiplayerRoom.guestId) multiplayerNotice = rivalLeftNotice;
  }
  inLiveGame = live;
}

// A new canvas begins with an empty line. While a player draws, the page only changes when his trail is gone from it
// or closed. Whatever else is new, such as the score of his rival, waits until he lets go.
const trailCanvas = (view: string) => view.match(/<canvas [^>]*>/)?.[0];
let trailWaits = false;

function render() {
  leaveEndedGame();
  if (traceDrawing && page === "game") {
    const trail = trailCanvas(gameView());
    if (trail && trail === trailCanvas(drawnView)) { trailWaits = true; return; }
  }
  trailWaits = false;
  roomWaits = false;
  focusWaits = undefined;
  drawnPlace = place();
  const restoreRoomForm = keepRoomForm();
  const typedWord = root.querySelector<HTMLInputElement>("#word-input")?.value;
  drawnView = page === "home" ? homeView() : page === "mode-select" ? modeSelectView() : page === "game" ? gameView() : page === "multiplayer" ? multiplayerView() : page === "profile" ? profileView() : howToView();
  root.innerHTML = drawnView;
  watchSilentRival();
  const liveSeries = liveRoom();
  if (page === "game" && (mode === "showdown-series" || liveSeries?.mode === "showdown-series")) {
    const shared = liveSeries?.roundState.round;
    const hostView = multiplayerRoom?.hostId === multiplayerUserId;
    const mine = shared ? hostView ? shared.seriesHostWins ?? 0 : shared.seriesGuestWins ?? 0 : seriesPlayerWins;
    const rival = shared ? hostView ? shared.seriesGuestWins ?? 0 : shared.seriesHostWins ?? 0 : seriesOpponentWins;
    const fallbackMode: DirectGameMode | undefined = round.mode === "word-duel" || round.mode === "trail-trace" || round.mode === "bottle-shot" || round.mode === "rock-paper-scissors" ? round.mode : undefined;
    const gameMode = shared?.gameMode ?? (round.mode === "original-quick-draw" ? seriesNextMode : fallbackMode);
    if (gameMode && !seriesPresentation && !((mine === 3 || rival === 3))) root.querySelector(".masthead")?.insertAdjacentHTML("afterend", seriesHud(gameMode, mine, rival, shared?.seriesRound ?? round.number, shared?.startAt ? Math.max(0, Math.ceil((multiplayer.localTime(shared.startAt) - Date.now()) / 1000)) : undefined, liveSeries ? seriesControllerLabel(liveSeries) : "ASH DEALS THE NEXT TEST"));
    root.querySelector(".scoreboard")?.insertAdjacentHTML("afterbegin", `<div><span>SHOWDOWN SERIES</span><b>${mine} - ${rival} / FIRST TO 3</b></div>`);
  }
  if (page === "game") root.querySelector(".scoreboard")?.insertAdjacentHTML("afterend", resultPanel());
  if (page === "mode-select") {
    root.querySelector(".mode-cards")?.insertAdjacentHTML("beforeend", `<article${mode === "bottle-shot" ? " data-selected=\"true\"" : ""}><p class="eyebrow">MODE 04</p><h2>Bottle Shot</h2><p>Thirty seconds of six-bottle waves. Green and blue add points; red bottles and empty-range shots subtract them.</p><button class="outline" data-mode="bottle-shot">${mode === "bottle-shot" ? "SELECTED" : "SELECT BOTTLE SHOT"}</button></article>`);
    root.querySelector(".mode-cards")?.insertAdjacentHTML("beforeend", `<article${mode === "rock-paper-scissors" ? " data-selected=\"true\"" : ""}><p class="eyebrow">MODE 05</p><h2>Rock Paper Scissors</h2><p>A simultaneous best-of-five showdown. First gunslinger to three round wins takes the match.</p><button class="outline" data-mode="rock-paper-scissors">${mode === "rock-paper-scissors" ? "SELECTED" : "SELECT ROCK PAPER SCISSORS"}</button></article>`);
    root.querySelector(".mode-cards")?.insertAdjacentHTML("beforeend", `<article class="ghost-card"${mode === "ghost-challenge" ? " data-selected=\"true\"" : ""}><p class="eyebrow">MODE 06 · AI ONLY</p><h2>Beat Your Best</h2><p>Ghost Challenge races your saved personal-best reaction. No record yet? Beat the clearly marked ${ghostStarterTargetMs} MS starter target to set one.</p><button class="outline" data-mode="ghost-challenge">${mode === "ghost-challenge" ? "SELECTED" : "CHALLENGE YOUR GHOST"}</button></article>`);
    root.querySelector(".mode-cards")?.insertAdjacentHTML("beforeend", `<article class="series-card"${mode === "showdown-series" ? " data-selected=\"true\"" : ""}><p class="eyebrow">SERIES · FIRST TO THREE</p><h2>Showdown Series</h2><p>A cinematic five-test gauntlet. Each round reveals a new random direct duel; first to three wins takes the street.</p><button class="outline" data-mode="showdown-series">${mode === "showdown-series" ? "SELECTED" : "START SHOWDOWN SERIES"}</button></article>`);
    const difficultyNote = root.querySelector(".difficulty-select > p:not(.eyebrow)");
    if (difficultyNote) difficultyNote.textContent = "Trail Trace and Bottle Shot change Ash's simulated score; Quick Draw and Word Duel change reaction time. Ghost Challenge always uses your saved best.";
  }
  if (page === "how-to") {
    const intro = root.querySelector(".page-header > p:last-child");
    if (intro) intro.textContent = "Six original versus-AI duels, including one personal Ghost Challenge, plus shared multiplayer counterparts.";
    root.querySelector(".rules")?.insertAdjacentHTML("beforeend", `<article><b>04</b><h2>Bottle Shot</h2><p>For 30 seconds, six bottles appear every 1.5 seconds. Green and blue are <strong>+10</strong>; red bottles and shots that miss an active bottle are <strong>-10</strong>.</p></article>`);
    root.querySelector(".rules")?.insertAdjacentHTML("beforeend", `<article><b>05</b><h2>Rock Paper Scissors</h2><p>Choose simultaneously. Rock beats Scissors, Scissors beats Paper, and Paper beats Rock. First to three round wins takes the match.</p></article>`);
    root.querySelector(".rules")?.insertAdjacentHTML("beforeend", `<article class="ghost-card"><b>06</b><h2>Beat Your Best / Ghost Challenge</h2><p>Wait for <strong>DRAW!</strong>, then shoot once. Your target is your saved fastest Ghost reaction; beat it to win and set a new record. Before your first win, beat the labeled <strong>${ghostStarterTargetMs} MS STARTER TARGET</strong>, which becomes your record after success. Early shots are false starts.</p></article>`);
    root.querySelector(".rules")?.insertAdjacentHTML("beforeend", `<article class="series-card"><b>07</b><h2>Showdown Series</h2><p>First to three wins takes the street. Each round reveals one random direct duel before the bell; in multiplayer, the prior-round winner deals next, while a tie returns that control to the host.</p></article>`);
  }
  restoreRoomForm?.();
  root.querySelectorAll<HTMLElement>("[data-page]").forEach(button => button.addEventListener("click", () => nav(button.dataset.page as Page)));
  root.querySelectorAll<HTMLElement>("[data-mode]").forEach(button => button.addEventListener("click", () => { mode = button.dataset.mode as GameMode; render(); }));
  root.querySelector("#sound-toggle")?.addEventListener("click", () => { toggleMuted(); renderKeepingFocus(); });
  root.querySelectorAll<HTMLButtonElement>("[data-rps-choice]").forEach(button => button.addEventListener("click", () => chooseRps(button.dataset.rpsChoice as RpsChoice)));
  root.querySelectorAll<HTMLElement>("[data-ai-difficulty]").forEach(button => button.addEventListener("click", () => { aiDifficulty = button.dataset.aiDifficulty as AiDifficulty; render(); }));
  root.querySelector("#start-ai-duel")?.addEventListener("click", () => nav("game"));
  root.querySelector("#shot-button")?.addEventListener("click", () => takeAction(!mobileQuickDrawWaiting()));
  root.querySelector(".bottle-range")?.addEventListener("click", event => {
    if (!(event.target instanceof Element) || !event.target.closest("[data-bottle-id]")) shootBottleMiss();
  });
  root.querySelectorAll<HTMLButtonElement>("[data-bottle-id]").forEach(button => button.addEventListener("click", event => { event.stopPropagation(); shootBottle(Number(button.dataset.bottleId), event.detail ? pressedAt : Date.now()); }));
  root.querySelector<HTMLFormElement>("#word-form")?.addEventListener("submit", event => { event.preventDefault(); submitWord(); });
  root.querySelector("#create-room")?.addEventListener("click", () => void createRoom());
  root.querySelector("#join-room")?.addEventListener("click", () => void joinRoom());
  root.querySelector("#ready-room")?.addEventListener("click", () => void toggleReady());
  root.querySelector("#back-to-duel")?.addEventListener("click", backToDuel);
  root.querySelector("#leave-room")?.addEventListener("click", () => void leaveRoom());
  root.querySelector("#open-seat")?.addEventListener("click", () => void openSeat());
  root.querySelector("#leave-duel")?.addEventListener("click", () => void leaveRoom());
  root.querySelector("#next-round")?.addEventListener("click", () => void startMultiplayerRound());
  root.querySelector("#result-next")?.addEventListener("click", () => void startMultiplayerRound());
  root.querySelector("#result-rematch")?.addEventListener("click", () => mode === "showdown-series" ? startSeriesRound() : beginRound());
  root.querySelector("#series-begin")?.addEventListener("click", startSeriesRound);
  root.querySelector("#series-rematch")?.addEventListener("click", () => liveRoom() ? void rematchMultiplayerSeries() : rematchSeries());
  root.querySelector("#series-return")?.addEventListener("click", () => liveRoom() ? void leaveRoom() : nav("mode-select"));
  root.querySelector("#result-return")?.addEventListener("click", () => liveRoom() ? void leaveRoom() : nav("mode-select"));
  root.querySelector<HTMLSelectElement>("#quick-match-mode")?.addEventListener("change", event => { quickMatchMode = (event.target as HTMLSelectElement).value as MultiplayerGameMode; });
  root.querySelector("#quick-game")?.addEventListener("click", () => void startQuickMatch());
  root.querySelector("#cancel-search")?.addEventListener("click", () => void cancelQuickMatch());
  root.querySelectorAll<HTMLButtonElement>("[data-queue]").forEach(button => button.addEventListener("click", () => { queueKind = button.dataset.queue as "casual" | "ranked"; render(); }));
  root.querySelector<HTMLFormElement>("#profile-form")?.addEventListener("submit", event => { event.preventDefault(); const input = root.querySelector<HTMLInputElement>("#display-name"); profile.displayName = input?.value.trim().replace(/\s+/g, " ").slice(0, 24) || "Unnamed Drifter"; saveProfile(); render(); });
  root.querySelector("#fullscreen-toggle")?.addEventListener("click", toggleFullscreen);
  const canvas = root.querySelector<HTMLCanvasElement>("#trail-canvas");
  if (canvas) setupTrailCanvas(canvas);
  const wordInput = root.querySelector<HTMLInputElement>("#word-input");
  if (wordInput && typedWord) wordInput.value = typedWord;
  if (wordInput) window.setTimeout(() => root.querySelector<HTMLInputElement>("#word-input")?.focus(), 0);
}

function setupTrailCanvas(canvas: HTMLCanvasElement) {
  const seed = Number(canvas.dataset.seed ?? 0);
  const trail = createTrail(seed);
  const disabled = canvas.dataset.disabled === "true";
  const context = canvas.getContext("2d");
  if (!context) return;
  // A mounted canvas always represents a fresh round, never the prior trace.
  tracePoints = [];
  traceDrawing = false;
  const resize = () => {
    const bounds = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(bounds.width * ratio));
    canvas.height = Math.max(1, Math.round(bounds.height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawTrailCanvas(context, bounds.width, bounds.height, trail, tracePoints);
  };
  resize();
  const toPoint = (event: PointerEvent): TrailPoint => {
    const bounds = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)), y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) };
  };
  canvas.onpointerdown = event => {
    if (disabled) return;
    tracePoints = [toPoint(event)]; traceDrawing = true; canvas.setPointerCapture(event.pointerId);
    drawTrailCanvas(context, canvas.clientWidth, canvas.clientHeight, trail, tracePoints);
  };
  canvas.onpointermove = event => {
    if (!traceDrawing || disabled) return;
    tracePoints.push(toPoint(event));
    drawTrailCanvas(context, canvas.clientWidth, canvas.clientHeight, trail, tracePoints);
  };
  const complete = () => {
    if (!traceDrawing || disabled) return;
    traceDrawing = false;
    const result = scoreTrail(tracePoints, trail);
    if (!isValidTrailScore(result)) { multiplayerNotice = "Trace must reach the end with at least 55% accuracy. Try again."; tracePoints = []; drawTrailCanvas(context, canvas.clientWidth, canvas.clientHeight, trail, tracePoints); if (page === "game") render(); return; }
    if (liveRoom()) void submitTrailScore(result);
    else finishTrail(result);
    if (trailWaits) render();
  };
  canvas.onpointerup = complete;
  canvas.onpointercancel = complete;
  window.addEventListener("resize", resize, { once: true });
}

function drawTrailCanvas(context: CanvasRenderingContext2D, width: number, height: number, trail: TrailPoint[], points: TrailPoint[]) {
  context.clearRect(0, 0, width, height);
  const line = (path: TrailPoint[], color: string, size: number) => {
    if (!path.length) return;
    context.beginPath(); context.moveTo(path[0]!.x * width, path[0]!.y * height);
    path.slice(1).forEach(point => context.lineTo(point.x * width, point.y * height));
    context.strokeStyle = color; context.lineWidth = size; context.lineCap = "round"; context.lineJoin = "round"; context.stroke();
  };
  line(trail, "rgba(255, 201, 92, .24)", 18);
  line(trail, "#ffc95c", 4);
  [trail[0], trail[trail.length - 1]].forEach(point => {
    context.beginPath(); context.arc(point!.x * width, point!.y * height, 9, 0, Math.PI * 2); context.fillStyle = "#f7e4b7"; context.fill();
  });
  line(points, "#df573f", 5);
}

// What the state of the room sets off: the round begins, goes on or is counted.
function followRoom(nextRoom: Room) {
  if (nextRoom.status === "ready" && canStartMultiplayerRound(nextRoom)) void startMultiplayerRound();
  if (nextRoom.status === "playing" && nextRoom.roundState.round) {
    const finished = nextRoom.roundState.round;
    if (finished.winner && finished.winner !== "tie" && !recordedMultiplayerRounds.has(finished.id)) {
      recordedMultiplayerRounds.add(finished.id);
      recordResult(finished.gameMode ?? nextRoom.mode, finished.winner === (nextRoom.hostId === multiplayerUserId ? "host" : "guest") ? "win" : "loss");
    }
    if (againstAsh) leaveAsh();
    syncMultiplayerRound(nextRoom.roundState.round);
    if (page !== "game") { mode = nextRoom.mode; page = "game"; }
    if (nextRoom.hostId === multiplayerUserId && (nextRoom.roundState.round.hostAction || nextRoom.roundState.round.guestAction) && !nextRoom.roundState.round.winner) void resolveMultiplayerRound(nextRoom.roundState.round.id);
  }
}
// A round of the room takes the place of the duel against Ash, whose timers must not count as its own.
function leaveAsh() { clearTimers(); againstAsh = false; mode = multiplayerRoom!.mode; }
function backToDuel() {
  const shared = multiplayerRoom?.roundState.round;
  if (!shared || multiplayerRoom?.status !== "playing") return;
  followRoom(multiplayerRoom);
  render();
}
// The clocks were compared after the round was dealt, so its times change on this computer's clock. A bell that has
// rung stays as it is.
function correctRound() {
  const shared = multiplayerRoom?.roundState.round;
  if (!shared || multiplayerRoom?.status !== "playing" || shared.winner || multiplayerSignal?.roundId === shared.id) return;
  if (bell?.roundId === shared.id && Date.now() < bell.at) keepBell({ roundId: shared.id, at: Math.max(multiplayer.localTime(shared.startAt), Date.now()) });
  if (page === "game" && liveRoom()) syncMultiplayerRound(shared);
}
function listenToRoom() {
  stopRoomSubscription?.();
  multiplayer.onLiveEvent(({ roundId }) => {
    const current = multiplayerRoom?.roundState.round;
    // Peer delivery prompts the host to resolve from its local hint without waiting for a DB subscription.
    if (current?.id === roundId && multiplayerRoom?.hostId === multiplayerUserId && !current.winner) void resolveMultiplayerRound(roundId);
  });
  multiplayer.onClock(correctRound);
  multiplayer.onGuestSilence(() => { if (page === "multiplayer") renderRoom(); });
  const session = multiplayerSession;
  let channelNotice = "";
  stopRoomSubscription = multiplayer.subscribeToRoom(nextRoom => {
    if (session !== multiplayerSession) return;
    const closedCode = nextRoom ? "" : multiplayerRoom?.code ?? "";
    multiplayerRoom = nextRoom;
    if (!nextRoom) { multiplayerNotice = "The host left the room."; resumeQuickMatch(closedCode); }
    else if (nextRoom.guestId && multiplayerNotice === rivalLeftNotice) multiplayerNotice = "";
    if (nextRoom) followRoom(nextRoom);
    if (page === "multiplayer" || page === "game") renderRoom();
  }, message => { if (session !== multiplayerSession) return; multiplayerNotice = channelNotice = message; if (page === "multiplayer") renderRoom(); }, () => {
    if (session !== multiplayerSession || !channelNotice || multiplayerNotice !== channelNotice) return;
    multiplayerNotice = channelNotice = "";
    if (page === "multiplayer") renderRoom();
  }, () => {
    if (session !== multiplayerSession) return;
    resetMultiplayerState();
    multiplayerNotice = "The host had no word from you and opened your seat. Type the code to take it again.";
    if (page === "game") page = "multiplayer";
    if (page === "multiplayer") render();
  });
}
async function roomAction(action: () => Promise<void>) {
  multiplayerBusy = true; multiplayerNotice = ""; renderKeepingFocus();
  try { await action(); } catch (error) { multiplayerNotice = error instanceof Error ? error.message : "Unable to update the room."; }
  finally { multiplayerBusy = false; if (page === "multiplayer" || page === "game") renderKeepingFocus(); }
}
// Nobody can wait in the Quick Game queue and sit in a private room, so the search ends first.
function enterPrivateRoom(enter: () => Promise<void>) {
  return roomAction(async () => {
    // A search from an earlier visit may still be on its way to this page.
    await restoring;
    const searching = quickMatchStatus === "searching";
    const startedAt = quickMatchStartedAt;
    if (quickMatchStatus !== "idle") {
      // After an error the queue may be out of reach. A private room does not need it.
      try { await endQuickMatch(); } catch (error) { if (searching) throw error; stopQuickMatch(); }
    }
    if (multiplayerRoom) {
      multiplayerNotice = quickMatchStatus === "matched" ? "Quick Game found a rival first. Leave this room to open or join a private one." : `You still have your seat in room ${multiplayerRoom.code}. Leave it to open or join another one.`;
      return;
    }
    try {
      await enter();
      // The button that was pressed with the keyboard is gone now. READY UP is next.
      if (focusWaits) focusWaits = { selector: "#ready-room", place: 0 };
    } catch (error) {
      if (searching && !multiplayerRoom) await searchQuickMatch(startedAt);
      if (!multiplayerRoom) throw error;
    }
  });
}
function createRoom() {
  const selectedMode = root.querySelector<HTMLSelectElement>("#room-mode")?.value as MultiplayerGameMode | undefined;
  return enterPrivateRoom(async () => { multiplayerUserId = await multiplayer.authenticate(); multiplayerRoom = await multiplayer.createRoom(selectedMode); multiplayerRoom = await multiplayer.setDisplayName(profile.displayName); multiplayerNotice = `Room ${multiplayerRoom.code} created. Share the code with your opponent.`; listenToRoom(); });
}
function joinRoom() {
  const code = root.querySelector<HTMLInputElement>("#room-code")?.value ?? "";
  return enterPrivateRoom(async () => { multiplayerUserId = await multiplayer.authenticate(); multiplayerRoom = await multiplayer.joinRoom(code); multiplayerRoom = await multiplayer.setDisplayName(profile.displayName); multiplayerNotice = multiplayerRoom.hostId === multiplayerUserId ? `You are back in your room ${multiplayerRoom.code}.` : `Joined room ${multiplayerRoom.code}. Ready up when you are set.`; listenToRoom(); returnToRound(multiplayerRoom); });
}
function toggleReady() { return roomAction(async () => {
  multiplayerRoom = await multiplayer.setReady(!(multiplayerRoom?.hostId === multiplayerUserId ? multiplayerRoom?.roundState.hostReady : multiplayerRoom?.roundState.guestReady));
  if (multiplayerRoom.status === "ready" && canStartMultiplayerRound(multiplayerRoom)) void startMultiplayerRound();
}); }
function openSeat() {
  return roomAction(async () => {
    multiplayerRoom = await multiplayer.openSeat();
    multiplayerNotice = multiplayerRoom.guestId ? "Your rival is back and keeps his seat." : "The seat is open again. Share the code to fill it.";
    // The button is gone now.
    if (focusWaits) focusWaits = { selector: "#ready-room", place: 0 };
  });
}
function resetMultiplayerState() {
  multiplayerSession++;
  clearTimers();
  stopRoomSubscription?.(); stopRoomSubscription = undefined;
  stopQuickMatchSubscription?.(); stopQuickMatchSubscription = undefined;
  multiplayerRoom = null;
  multiplayerUserId = null;
  multiplayerActionBusy = false;
  sharedStartPending = false;
  multiplayerSignal = undefined;
  quickMatchStatus = "idle";
  quickMatchStartedAt = undefined;
  window.clearInterval(quickMatchTimer);
  quickMatchNotice = "";
}
function leaveRoom() {
  if (multiplayerBusy) return;
  return roomAction(async () => {
    // Nobody who leaves goes on searching, even if the host closes the room in the same moment.
    quickMatchStatus = "idle";
    try { await multiplayer.leaveRoom(); }
    finally {
      // A failed room mutation must not trap either player on the result screen.
      resetMultiplayerState();
      multiplayerNotice = "You left the room.";
      page = "multiplayer";
    }
  });
}
function acceptQuickMatch(nextRoom: Room) {
  // The search, the regular check and the queue can all bring the match. Only the first one counts,
  // because the room has gone on since then.
  if (quickMatchStatus === "matched" || nextRoom.code === closedMatch) return;
  multiplayer.enterRoom(nextRoom, true);
  multiplayerRoom = nextRoom;
  // What it says there is about the room before this one.
  multiplayerNotice = "";
  quickMatchStatus = "matched";
  quickMatchStartedAt = undefined;
  window.clearInterval(quickMatchTimer);
  quickMatchNotice = `Matched in room ${nextRoom.code}. Ready up when you are set.`;
  stopQuickMatchSubscription?.();
  stopQuickMatchSubscription = undefined;
  listenToRoom();
}
// The host has closed the room. The queue only knows the player who waited there, and that was the host,
// so the guest asks for a rival again.
function resumeQuickMatch(code: string) {
  if (quickMatchStatus !== "matched") return;
  closedMatch = code;
  quickMatchStatus = "searching";
  quickMatchNotice = "";
  restoring = searchQuickMatch().then(() => { if (page === "multiplayer") renderRoom(); });
}
function followQuickMatch() {
  window.clearInterval(quickMatchTimer);
  quickMatchTimer = window.setInterval(() => { if (page === "multiplayer" && quickMatchStatus === "searching") updateSearchTime(); }, 1_000);
  stopQuickMatchSubscription?.();
  stopQuickMatchSubscription = multiplayer.subscribeToQuickMatch(nextRoom => { acceptQuickMatch(nextRoom); if (page === "multiplayer") renderRoom(); }, message => {
    // The queue is asked again every few seconds, and the same answer would only close a list of modes that is open.
    if (quickMatchStatus === "error" && quickMatchNotice === message) return;
    quickMatchStatus = "error"; quickMatchNotice = message;
    if (page === "multiplayer") renderRoom();
  });
}
// A search that comes back to this page or goes on by itself. Whatever ends it waits until it is under way.
let restoring = Promise.resolve();
function restoreQuickMatch() { return restoring = restoring.then(readQuickMatch); }
async function readQuickMatch() {
  const hasRoom = () => Boolean(multiplayerRoom) || quickMatchStatus === "matched";
  if (!multiplayer.isConfigured() || hasRoom()) return;
  try {
    multiplayerUserId ??= await multiplayer.authenticate();
    // The seat comes first, because a private room does not need the queue.
    const kept = await multiplayer.restoreSeat();
    if (hasRoom()) return;
    if (kept) { returnToRoom(kept.room, kept.matched); return; }
    const restored = await multiplayer.restoreQuickMatch();
    if (hasRoom()) return;
    if (restored?.room) { returnToRoom(restored.room, true); return; }
    if (!restored) return;
    quickMatchMode = restored.mode as MultiplayerGameMode;
    quickMatchStatus = "searching";
    quickMatchStartedAt ??= Date.now();
    quickMatchNotice = "Search restored. Looking for a gunslinger in your selected mode...";
    if (!stopQuickMatchSubscription) followQuickMatch();
    if (page === "multiplayer") renderRoom();
  } catch (error) {
    quickMatchStatus = "error";
    quickMatchNotice = error instanceof Error ? error.message : "Unable to restore Quick Game search.";
    if (page === "multiplayer") renderRoom();
  }
}
// The page was loaded again, perhaps in the middle of a round.
function returnToRoom(room: Room, matched: boolean) {
  if (matched) { quickMatchMode = room.mode; acceptQuickMatch(room); }
  else {
    multiplayer.enterRoom(room, false);
    multiplayerRoom = room;
    listenToRoom();
  }
  const visible = page === "multiplayer";
  if (multiplayerRoom === room) returnToRound(room);
  if (visible) render();
}
function returnToRound(room: Room) {
  const { round: shared } = room.roundState;
  // A round that is over was counted before the page was loaded again.
  if (shared?.winner) recordedMultiplayerRounds.add(shared.id);
  if (page === "multiplayer") followRoom(room);
}
function startQuickMatch() {
  const wanted = root.querySelector<HTMLSelectElement>("#quick-match-mode")?.value as MultiplayerGameMode ?? quickMatchMode;
  return roomAction(async () => {
    // The page may still be on its way back to a room.
    await restoring;
    if (multiplayerRoom) return;
    quickMatchMode = wanted;
    await searchQuickMatch();
  });
}
async function searchQuickMatch(startedAt = Date.now()) {
  try {
    multiplayerUserId = await multiplayer.authenticate();
    quickMatchStatus = "searching"; quickMatchStartedAt = startedAt; quickMatchNotice = "";
    followQuickMatch();
    const nextRoom = await multiplayer.requestQuickMatch(quickMatchMode);
    if (nextRoom) acceptQuickMatch(nextRoom);
  } catch (error) {
    quickMatchStatus = "error";
    quickMatchNotice = error instanceof Error ? error.message : "Unable to start Quick Game.";
  }
}
function stopQuickMatch() {
  stopQuickMatchSubscription?.(); stopQuickMatchSubscription = undefined;
  quickMatchStatus = "idle"; quickMatchStartedAt = undefined; quickMatchNotice = "";
  window.clearInterval(quickMatchTimer);
}
// Gives up the place in the queue. A match that was made before that counts.
async function endQuickMatch() {
  if (multiplayerRoom) return;
  const nextRoom = await multiplayer.cancelQuickMatch();
  if (nextRoom) acceptQuickMatch(nextRoom);
  else stopQuickMatch();
}
function cancelQuickMatch() {
  return roomAction(async () => {
    await restoring;
    await endQuickMatch();
    if (quickMatchStatus === "idle") quickMatchNotice = "Search cancelled.";
  });
}

function canStartMultiplayerRound(room = multiplayerRoom) {
  return Boolean(room) && roundControllerId(room!) === multiplayerUserId;
}
function sleep(ms: number) { return new Promise<void>(resolve => window.setTimeout(resolve, ms)); }

async function startMultiplayerRound() {
  const room = multiplayerRoom;
  const prior = room ? priorRound(room) : undefined;
  if (!room || !canStartMultiplayerRound(room) || !room.guestId || !room.roundState.hostReady || !room.roundState.guestReady || (room.status !== "ready" && !prior?.winner) || sharedStartPending) return;
  const session = multiplayerSession;
  sharedStartPending = true;
  multiplayerActionBusy = false;
  tracePoints = [];
  try {
    if (prior?.matchWinner) return;
    // Let an in-flight peer handshake settle briefly; database fallback still gets a padded shared start.
    const settleUntil = Date.now() + 1_200;
    while (multiplayer.transportStatus() === "connecting" && Date.now() < settleUntil) await sleep(100);
    const gameMode: DirectGameMode = room.mode === "showdown-series" ? seriesModes[Math.floor(Math.random() * seriesModes.length)]! : room.mode as DirectGameMode;
    const transportPadMs = multiplayer.transportStatus() === "connected" ? 3_000 : 4_500;
    const startsAt = Date.now() + (gameMode === "trail-trace" || gameMode === "bottle-shot" || gameMode === "rock-paper-scissors" ? transportPadMs : transportPadMs + randomBetween(settings.minWaitMs, settings.maxWaitMs));
    const shared: MultiplayerRound = {
      id: crypto.randomUUID(),
      startAt: multiplayer.sharedTime(startsAt),
      ...(room.mode === "showdown-series" || gameMode === "rock-paper-scissors" ? { ...(room.mode === "showdown-series" ? { gameMode } : {}), seriesHostWins: prior?.seriesHostWins ?? 0, seriesGuestWins: prior?.seriesGuestWins ?? 0, seriesRound: (prior?.seriesRound ?? 0) + 1 } : {}),
      ...(gameMode === "word-duel" ? { word: randomDuelWord() } : {}),
      ...(gameMode === "trail-trace" ? { pathSeed: crypto.getRandomValues(new Uint32Array(1))[0]! } : {}),
       ...(gameMode === "bottle-shot" ? { targetSeed: crypto.getRandomValues(new Uint32Array(1))[0]!, endAt: multiplayer.sharedTime(startsAt + bottleRoundMs) } : {}),
      ...(gameMode === "rock-paper-scissors" ? { decisionEndsAt: multiplayer.sharedTime(startsAt + rpsDecisionMs) } : {}),
    };
    const nextRoom = await multiplayer.startRound(shared);
    if (session !== multiplayerSession) return;
    multiplayerRoom = nextRoom;
    if (againstAsh) leaveAsh();
    // He may have opened another page while the round was on its way, and that one does not listen to the room.
    if (!stopRoomSubscription) listenToRoom();
    syncMultiplayerRound(shared);
    mode = room.mode;
    page = "game";
    render();
  } catch (error) {
    if (session !== multiplayerSession) return;
    multiplayerNotice = error instanceof Error ? error.message : "Unable to start the shared round.";
    if (page === "multiplayer" || page === "game") render();
  } finally { if (session === multiplayerSession) sharedStartPending = false; }
}

function syncMultiplayerRound(shared: MultiplayerRound) {
  // Without a timer this page was not waiting for the bell: the round is new to it, or the player was away.
  const wasWaiting = drawTimer !== undefined;
  clearTimers();
  if (multiplayerSignal?.roundId !== shared.id) multiplayerSignal = undefined;
  if ((shared.gameMode ?? multiplayerRoom?.mode) === "rock-paper-scissors" && shared.decisionEndsAt) {
    const decisionEndsAt = multiplayer.localTime(shared.decisionEndsAt);
    const refresh = () => {
      const current = multiplayerRoom?.roundState.round;
      if (!current || current.id !== shared.id || current.winner) return;
      // Nothing is sent for the player while his clock may be the one that is wrong.
      if (Date.now() >= decisionEndsAt && multiplayer.clocksCompared()) {
        const mine = multiplayerRoom?.hostId === multiplayerUserId ? current.hostAction : current.guestAction;
        if (!mine) void sendRpsChoice("rock");
        return;
      }
      if (page === "game") renderCountdown();
      drawTimer = window.setTimeout(refresh, 250);
    };
    refresh();
    return;
  }
  if ((shared.gameMode ?? multiplayerRoom?.mode) === "bottle-shot" && shared.endAt) {
    if (bottleRoundId !== shared.id) {
      const saved = readBottles(shared.id);
      bottleRoundId = shared.id; bottleScoreTotal = saved?.score ?? 0; bottleHitIds = new Set(saved?.broken);
    }
    const refresh = () => {
      if (page === "game" && !shared.winner) renderCountdown();
      if (Date.now() >= multiplayer.localTime(shared.endAt!) && multiplayer.clocksCompared()) { void submitBottleScore(); return; }
      drawTimer = window.setTimeout(refresh, untilNextLook(multiplayer.localTime(shared.startAt)));
    };
    drawTimer = window.setTimeout(refresh, Math.max(0, multiplayer.localTime(shared.startAt) - Date.now()));
    return;
  }
  // Room action updates must not restart an already rendered reaction clock.
  if (multiplayerSignal?.roundId === shared.id || shared.winner) return;
  if (bell?.roundId !== shared.id) {
    // A round that comes too late over a slow line rings when it is here.
    keepBell({ roundId: shared.id, at: Math.max(multiplayer.localTime(shared.startAt), Date.now()) });
  } else if (!wasWaiting && Date.now() > bell.at) {
    // It rang while the player was away. His time runs since then, not since he is back.
    multiplayerSignal = { roundId: shared.id, at: performance.now() - (Date.now() - bell.at) };
    return;
  }
  const activateSignal = () => {
    const current = multiplayerRoom?.roundState.round;
    if (!current || current.id !== shared.id || current.winner) return;
    // Render the local signal first; only then start this browser's reaction clock.
    multiplayerSignal = { roundId: shared.id, at: 0 };
    render();
    multiplayerSignal.at = performance.now();
    playSound("signal");
  };
  // Convert the synchronized wall-clock target to this document's monotonic clock once.
  const targetAt = performance.now() + Math.max(0, bell!.at - Date.now());
  const armSignal = () => {
    const remaining = targetAt - performance.now();
    if (remaining > 20) { drawTimer = window.setTimeout(armSignal, remaining - 12); return; }
    if (remaining > 0) { drawTimer = window.setTimeout(armSignal, remaining); return; }
    activateSignal();
  };
  armSignal();
}

async function resolveMultiplayerRound(roundId: string) {
  const session = multiplayerSession;
  try {
    const nextRoom = await multiplayer.resolveRound(roundId);
    if (session === multiplayerSession) {
      multiplayerRoom = nextRoom;
      const shared = nextRoom.roundState.round;
      const reactionRace = (shared?.gameMode ?? nextRoom.mode) === "original-quick-draw" || (shared?.gameMode ?? nextRoom.mode) === "word-duel";
      if (reactionRace && shared && !shared.winner && Boolean(shared.hostAction) !== Boolean(shared.guestAction)) scheduleReactionFallback(roundId);
    }
  } catch (error) {
    if (session === multiplayerSession) multiplayerNotice = error instanceof Error ? error.message : "Unable to resolve the round.";
  }
}
function scheduleReactionFallback(roundId: string) {
  window.setTimeout(() => {
    const current = multiplayerRoom?.roundState.round;
    if (multiplayerRoom?.hostId === multiplayerUserId && current?.id === roundId && !current.winner) {
      void multiplayer.resolveRound(roundId, true).then(next => { multiplayerRoom = next; if (page === "game") render(); }).catch(() => undefined);
    }
  }, 1200);
}

// The host may have closed the room meanwhile, and Quick Game may have found the next one already.
function showActionError(room: Room, error: unknown, fallback: string) {
  if (multiplayerRoom && multiplayerRoom.code !== room.code) return;
  multiplayerNotice = error instanceof Error ? error.message : fallback;
}
async function sendMultiplayerAction(falseStartAction = false) {
  const room = multiplayerRoom;
  const shared = room?.roundState.round;
  if (!room || !shared || multiplayerActionBusy || shared.winner) return;
  const session = multiplayerSession;
  const isHost = room.hostId === multiplayerUserId;
  if (isHost ? shared.hostAction : shared.guestAction) return;
  multiplayerActionBusy = true;
  render();
  try {
    const signal = multiplayerSignal?.roundId === shared.id ? multiplayerSignal : undefined;
    const falseStart = falseStartAction || !signal;
    const reactionMs = falseStart ? 0 : Math.max(0, Math.round(performance.now() - signal!.at));
    multiplayer.sendLiveAction({ roundId: shared.id, reactionMs, falseStart });
    const nextRoom = await multiplayer.submitRoundAction(shared.id, reactionMs, falseStart);
    if (session !== multiplayerSession) return;
    multiplayerRoom = nextRoom;
    if (isHost) await resolveMultiplayerRound(shared.id);
  } catch (error) {
    if (session === multiplayerSession) showActionError(room, error, "Unable to send your action.");
  } finally {
    if (session === multiplayerSession) {
      multiplayerActionBusy = false;
      if (page === "game") render();
    }
  }
}

async function submitTrailScore(result: { score: number; progress: number; accuracy: number; reachedEnd?: boolean }) {
  const room = multiplayerRoom;
  const shared = room?.roundState.round;
  if (!room || !shared || multiplayerActionBusy || shared.winner) return;
  const session = multiplayerSession;
  const isHost = room.hostId === multiplayerUserId;
  multiplayerActionBusy = true;
  render();
  try {
    if (!isValidTrailScore(result)) throw new Error("Finish the trail with a steady line before submitting.");
    multiplayer.sendLiveAction({ roundId: shared.id, reactionMs: 0, falseStart: false, payload: result });
    const nextRoom = await multiplayer.submitRoundAction(shared.id, 0, false, result);
    if (session !== multiplayerSession) return;
    multiplayerRoom = nextRoom;
    // Trail Trace is resolved only after both score payloads are present.
    if (isHost) await resolveMultiplayerRound(shared.id);
  } catch (error) {
    if (session === multiplayerSession) showActionError(room, error, "Unable to submit your trail score.");
  } finally {
    if (session === multiplayerSession) {
      multiplayerActionBusy = false;
      if (page === "game") render();
    }
  }
}

// The page looks at the clock four times a second, and at the moment the bottles change.
function untilNextLook(startAt: number) { return Math.min(250, Math.ceil(bottleTargetMs - (Date.now() - startAt) % bottleTargetMs)); }
// The bottles stay on the page while the mouse button is down, so the one that was up when it went down counts.
function shootBottle(id: number, aimedAt: number) {
  const live = Boolean(liveRoom());
  const seed = live ? multiplayerRoom!.roundState.round!.targetSeed! : round.mode === "bottle-shot" ? round.targetSeed : 0;
  const startAt = live ? multiplayer.localTime(multiplayerRoom!.roundState.round!.startAt) : round.mode === "bottle-shot" ? round.startAt! : 0;
  const endAt = live ? multiplayer.localTime(multiplayerRoom!.roundState.round!.endAt!) : round.mode === "bottle-shot" ? round.endAt! : 0;
  const activeWave = Math.floor((aimedAt - startAt) / bottleTargetMs);
  const firstActiveId = activeWave * bottlesPerWave;
  if (Date.now() < startAt || Date.now() >= endAt || id < firstActiveId || id >= firstActiveId + bottlesPerWave || bottleHitIds.has(id)) return;
  const target = createBottleSchedule(seed)[id];
  if (!target) return;
  bottleHitIds.add(id);
  bottleScoreTotal += bottleScore(target.kind);
  if (live) {
    keepBottles(multiplayerRoom!.roundState.round!.id);
    multiplayer.sendLiveAction({ roundId: multiplayerRoom!.roundState.round!.id, reactionMs: 0, falseStart: false, payload: { score: bottleScoreTotal } });
  }
  playSound(target.kind === "red" ? "negative" : "bottle");
  if (!live && round.mode === "bottle-shot") round = { ...round, playerScore: bottleScoreTotal };
  renderKeepingFocus();
}

function shootBottleMiss() {
  const live = Boolean(liveRoom());
  const startAt = live ? multiplayer.localTime(multiplayerRoom!.roundState.round!.startAt) : round.mode === "bottle-shot" ? round.startAt! : 0;
  const endAt = live ? multiplayer.localTime(multiplayerRoom!.roundState.round!.endAt!) : round.mode === "bottle-shot" ? round.endAt! : 0;
  if (Date.now() < startAt || Date.now() >= endAt) return;
  bottleScoreTotal += bottleMissPenalty;
  if (live) {
    keepBottles(multiplayerRoom!.roundState.round!.id);
    multiplayer.sendLiveAction({ roundId: multiplayerRoom!.roundState.round!.id, reactionMs: 0, falseStart: false, payload: { score: bottleScoreTotal } });
  }
  playSound("negative");
  if (!live && round.mode === "bottle-shot") round = { ...round, playerScore: bottleScoreTotal };
  renderKeepingFocus();
}

async function submitBottleScore() {
  const room = multiplayerRoom;
  const shared = room?.roundState.round;
  if (!room || !shared || multiplayerActionBusy || shared.winner || !shared.endAt || Date.now() < multiplayer.localTime(shared.endAt)) return;
  const isHost = room.hostId === multiplayerUserId;
  if (isHost ? shared.hostAction : shared.guestAction) return;
  const session = multiplayerSession;
  multiplayerActionBusy = true;
  try {
    multiplayer.sendLiveAction({ roundId: shared.id, reactionMs: 0, falseStart: false, payload: { score: bottleScoreTotal } });
    const nextRoom = await multiplayer.submitRoundAction(shared.id, 0, false, { score: bottleScoreTotal });
    if (session !== multiplayerSession) return;
    multiplayerRoom = nextRoom;
    if (isHost) await resolveMultiplayerRound(shared.id);
  } catch (error) { if (session === multiplayerSession) showActionError(room, error, "Unable to submit your Bottle Shot score."); }
  finally { if (session === multiplayerSession) { multiplayerActionBusy = false; if (page === "game") render(); } }
}

function beginRound() {
  tracePoints = [];
  if ((mode === "showdown-series" || mode === "rock-paper-scissors") && (seriesPlayerWins === 3 || seriesOpponentWins === 3)) {
    resetSeriesScore();
    if (mode === "rock-paper-scissors") round = { number: 0, mode: "rock-paper-scissors", phase: "menu" };
  }
  const selectedMode: DirectGameMode | "ghost-challenge" = mode === "showdown-series" ? seriesNextMode ?? seriesModes[Math.floor(Math.random() * seriesModes.length)]! : mode as DirectGameMode | "ghost-challenge";
  seriesNextMode = undefined;
  const number = round.number + 1;
  if (selectedMode === "rock-paper-scissors") {
    const decisionEndsAt = Date.now() + rpsDecisionMs;
    round = { number, mode: "rock-paper-scissors", phase: "choosing", decisionEndsAt };
    const refresh = () => {
      if (round.mode !== "rock-paper-scissors" || round.phase !== "choosing") return;
      if (Date.now() >= decisionEndsAt) { chooseRps("rock"); return; }
      renderCountdown(); drawTimer = window.setTimeout(refresh, 250);
    };
    render(); drawTimer = window.setTimeout(refresh, 250); return;
  }
  if (selectedMode === "bottle-shot") {
    const startAt = Date.now();
    bottleRoundId = ""; bottleScoreTotal = 0; bottleHitIds = new Set();
    round = { number, mode: "bottle-shot", phase: "playing", targetSeed: crypto.getRandomValues(new Uint32Array(1))[0]!, startAt, endAt: startAt + bottleRoundMs, playerScore: 0 };
    const refresh = () => {
      if (round.mode !== "bottle-shot" || round.phase !== "playing") return;
      if (Date.now() >= round.endAt!) { finishBottleRound(); return; }
      renderCountdown(); drawTimer = window.setTimeout(refresh, untilNextLook(startAt));
    };
    render(); drawTimer = window.setTimeout(refresh, 250);
    return;
  }
  if (selectedMode === "trail-trace") {
    round = { number, mode: "trail-trace", phase: "tracing", pathSeed: crypto.getRandomValues(new Uint32Array(1))[0]! };
    render();
    return;
  }
  const timing = selectedMode === "ghost-challenge" ? { waitMs: randomBetween(settings.minWaitMs, settings.maxWaitMs), opponentReactionMs: stats.best ?? ghostStarterTargetMs } : createRoundTiming(aiDifficulty);
  round = selectedMode === "word-duel"
    ? { number, mode: "word-duel", phase: "waiting", opponentReactionMs: timing.opponentReactionMs }
    : selectedMode === "ghost-challenge"
      ? { number, mode: "ghost-challenge", phase: "waiting", opponentReactionMs: timing.opponentReactionMs }
    : { number, mode: "original-quick-draw", phase: "waiting", opponentReactionMs: timing.opponentReactionMs };
  render();
  drawTimer = window.setTimeout(() => {
    if (round.mode === "word-duel") round = { ...round, phase: "word", word: randomDuelWord() };
    else if (round.mode === "original-quick-draw" || round.mode === "ghost-challenge") round = { ...round, phase: "draw" };
    render();
    // The signal is now visible and its control is interactive on this browser.
    const signalAt = performance.now();
    if (round.mode === "word-duel") round = { ...round, wordAt: signalAt };
    else if (round.mode === "original-quick-draw" || round.mode === "ghost-challenge") round = { ...round, drawAt: signalAt };
    playSound("signal");
    opponentTimer = window.setTimeout(() => finish(resolveShot(round.opponentReactionMs!, round.opponentReactionMs!)), round.opponentReactionMs);
  }, timing.waitMs);
}
function startSeriesRound() {
  if (mode !== "showdown-series" || seriesPresentation === "reveal") return;
  if (seriesPlayerWins === 3 || seriesOpponentWins === 3) { rematchSeries(); return; }
  playSound("click");
  seriesNextMode = seriesModes[Math.floor(Math.random() * seriesModes.length)]!;
  seriesPresentation = "reveal";
  seriesRevealEndsAt = Date.now() + 3_000;
  const reveal = () => {
    if (seriesPresentation !== "reveal" || !seriesRevealEndsAt) return;
    if (Date.now() < seriesRevealEndsAt) { renderCountdown(); drawTimer = window.setTimeout(reveal, 250); return; }
    seriesPresentation = undefined;
    seriesRevealEndsAt = undefined;
    beginRound();
  };
  render();
  drawTimer = window.setTimeout(reveal, 250);
}
function rematchSeries() {
  clearTimers();
  resetSeriesScore();
  round = { number: 0, mode: "original-quick-draw", phase: "menu" };
  seriesPresentation = "intro";
  seriesNextMode = undefined;
  render();
}
async function rematchMultiplayerSeries() {
  try {
    multiplayerRoom = await multiplayer.restartSeries();
    multiplayerNotice = "New series ready. The host deals round one.";
    await startMultiplayerRound();
  } catch (error) { multiplayerNotice = error instanceof Error ? error.message : "Unable to reset the series."; render(); }
}
function chooseRps(choice: RpsChoice) {
  playSound("click");
  if (liveRoom()) { void sendRpsChoice(choice); return; }
  if (round.mode !== "rock-paper-scissors" || round.phase !== "choosing") return;
  const opponentChoice = aiRpsChoice(aiDifficulty);
  round = { ...round, playerChoice: choice, opponentChoice, phase: "result" };
  finishRps(resolveRps(choice, opponentChoice));
}
function finishRps(result: DuelResult) {
  clearTimers();
  countSeriesRound();
  if (result.outcome === "win") { recordResult("rock-paper-scissors", "win"); seriesPlayerWins++; } else if (result.outcome === "loss") { recordResult("rock-paper-scissors", "loss"); seriesOpponentWins++; }
  round = { ...round, phase: "result", result } as Round;
  playSound(result.outcome === "win" ? "win" : result.outcome === "loss" ? "loss" : "click"); render();
}
async function sendRpsChoice(choice: RpsChoice) {
  const room = multiplayerRoom; const shared = room?.roundState.round;
  if (!room || !shared || multiplayerActionBusy || shared.winner) return;
  const session = multiplayerSession;
  multiplayerActionBusy = true;
  try { multiplayer.sendLiveAction({ roundId: shared.id, reactionMs: 0, falseStart: false, payload: { choice } }); const nextRoom = await multiplayer.submitRoundAction(shared.id, 0, false, { choice }); if (session !== multiplayerSession) return; multiplayerRoom = nextRoom; if (room.hostId === multiplayerUserId) await resolveMultiplayerRound(shared.id); }
  catch (error) { if (session === multiplayerSession) showActionError(room, error, "Unable to lock your choice."); }
  finally { if (session === multiplayerSession) { multiplayerActionBusy = false; render(); } }
}
function finishTrail(result: { score: number; progress: number; accuracy: number }) {
  countSeriesRound();
  const opponentScore = aiTrailScore(aiDifficulty);
  const won = result.score >= opponentScore;
  recordResult(round.mode, won ? "win" : "loss");
  if (mode === "showdown-series") { if (won) seriesPlayerWins++; else seriesOpponentWins++; }
  saveStats();
  round = { ...round, phase: "result", playerScore: result.score, playerProgress: result.progress, playerAccuracy: result.accuracy, result: { outcome: won ? "win" : "loss", opponentReactionMs: opponentScore, message: won ? "Your line held closer through the badlands." : "Ash held the steadier line." } } as Round;
  playSound(won ? "win" : "loss");
  render();
}
function finishBottleRound() {
  if (round.mode !== "bottle-shot") return;
  countSeriesRound();
  const opponentScore = aiBottleScore(aiDifficulty);
  const won = bottleScoreTotal >= opponentScore;
  recordResult("bottle-shot", won ? "win" : "loss");
  if (mode === "showdown-series") { if (won) seriesPlayerWins++; else seriesOpponentWins++; }
  saveStats();
  round = { ...round, phase: "result", playerScore: bottleScoreTotal, result: { outcome: won ? "win" : "loss", opponentReactionMs: opponentScore, message: won ? "You cleared the range." : "Ash cleared more bottles." } };
  playSound(won ? "win" : "loss");
  render();
}
function takeAction(allowFalseStart = false) {
  playSound("click");
  const room = liveRoom();
  if (room) {
    const shared = room.roundState.round;
    const early = shared && multiplayerSignal?.roundId !== shared.id;
    // The other games are played with a word, a line, a bottle or a sign.
    if (shared && (early ? allowFalseStart : (shared.gameMode ?? room.mode) === "original-quick-draw")) void sendMultiplayerAction(early);
    return;
  }
  if (round.phase === "menu" || round.phase === "result") mode === "showdown-series" ? startSeriesRound() : beginRound();
  else if (round.phase === "waiting" && allowFalseStart) finish(falseStart(round.opponentReactionMs!));
  else if ((round.mode === "original-quick-draw" || round.mode === "ghost-challenge") && round.phase === "draw") { playSound("shot"); finish(resolveShot(Math.round(performance.now() - round.drawAt!), round.opponentReactionMs!)); }
}
function submitWord() {
  const room = liveRoom();
  if (room) {
    const input = root.querySelector<HTMLInputElement>("#word-input");
    if (input?.value.trim().toUpperCase() === room.roundState.round?.word) void sendMultiplayerAction();
    else input?.focus();
    return;
  }
  if (round.mode !== "word-duel" || round.phase !== "word") return;
  const input = root.querySelector<HTMLInputElement>("#word-input");
  if (!input || input.value.trim().toUpperCase() !== round.word) { input?.focus(); return; }
  finish(resolveShot(Math.round(performance.now() - round.wordAt!), round.opponentReactionMs!));
}
function finish(result: DuelResult) {
  clearTimers();
  countSeriesRound();
  recordResult(round.mode, result.outcome === "win" ? "win" : "loss", result.outcome === "win" ? result.reactionMs : undefined);
  if (mode === "showdown-series") { if (result.outcome === "win") seriesPlayerWins++; else seriesOpponentWins++; }
  saveStats();
  round = { ...round, phase: "result", result } as Round;
  playSound(result.outcome === "win" ? "win" : result.outcome === "false-start" ? "negative" : "loss");
  render();
}

// From the wait until his shot the space bar is the player's trigger, whatever has the focus.
function drawUnderWay() {
  const shared = liveRoom()?.roundState.round;
  if (!shared) return (round.mode === "original-quick-draw" || round.mode === "ghost-challenge") && (round.phase === "waiting" || round.phase === "draw");
  const mine = multiplayerRoom!.hostId === multiplayerUserId ? shared.hostAction : shared.guestAction;
  return (shared.gameMode ?? multiplayerRoom!.mode) === "original-quick-draw" && !mine && !shared.winner;
}
// A click with the mouse leaves the focus on its button when the page is not redrawn, as FULL SCREEN does. Nobody has
// chosen that one for the space bar.
let clicked: EventTarget | null = null;
document.addEventListener("click", event => { if (event.detail) clicked = document.activeElement; }, true);
document.addEventListener("focusin", event => { if (event.target !== clicked) clicked = null; });
document.addEventListener("keydown", event => {
  const button = event.target instanceof HTMLButtonElement ? event.target : undefined;
  if (button && page === "multiplayer" && event.code === "Space" && !event.repeat) keyHeld = true;
  // The focus stays on READY UP and MUTE, and a held Enter would press them again and again.
  if (button && (page === "multiplayer" || button.id === "sound-toggle") && event.key === "Enter" && event.repeat) event.preventDefault();
  if (event.code !== "Space" || page !== "game" || document.activeElement?.tagName === "INPUT") return;
  event.preventDefault();
  if (event.repeat) return;
  // Space presses the focused button now, not on release: a redraw may come in between.
  const pressed = button?.matches("[data-rps-choice], [data-bottle-id]") || (button && button !== clicked && button.id !== "shot-button" && !drawUnderWay());
  if (pressed) button!.click(); else takeAction();
});
mobileViewport.addEventListener("change", () => { if (page === "game") render(); });
document.addEventListener("fullscreenchange", updateFullscreenToggle);
render();
