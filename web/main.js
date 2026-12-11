// CLVR ARENA — Main Entrypoint (Fixed 60 Hz Loop + Option B Rollback + puter.peer Lobby)

import {
  CleverSim,
  ARENA_W,
  ARENA_H,
  FP,
  H_MODE,
  H_PLAYER_COUNT,
  H_WAVE,
  H_TEAM_SCORE,
  H_PVP_TARGET,
  PLAYERS_BASE,
  PLAYER_STRIDE,
  P_ALIVE,
  P_X,
  P_Y,
  P_HP,
  P_KILLS,
  P_DEATHS,
  KEY_UP,
  KEY_DOWN,
  KEY_LEFT,
  KEY_RIGHT,
  KEY_FIRE,
  KEY_DASH,
} from "./sim.js";
import { RollbackEngine } from "./rollback.js";
import { PuterPeerNet } from "./net.js";
import { SoundFX } from "./audio.js";
import { ArenaRenderer, PLAYER_COLORS } from "./renderer.js";

const TICK_MS = 1000 / 60;

// Deterministic AI bot for Solo PvP mode (reads only Wasm state + tick)
function soloPvpBot(sim, botId, tick) {
  const v = sim.view;
  const bBase = PLAYERS_BASE + botId * PLAYER_STRIDE;
  const tBase = PLAYERS_BASE + 0 * PLAYER_STRIDE;
  if (v[bBase + P_ALIVE] !== 1 || v[tBase + P_ALIVE] !== 1) {
    return { keys: 0, aimX: 480, aimY: 320 };
  }
  const bx = v[bBase + P_X] / FP;
  const by = v[bBase + P_Y] / FP;
  const tx = v[tBase + P_X] / FP;
  const ty = v[tBase + P_Y] / FP;
  const dx = tx - bx;
  const dy = ty - by;
  const dist = Math.hypot(dx, dy);

  let keys = 0;
  // Strafe & approach
  const strafeDir = ((tick >> 6) & 1) === 0 ? 1 : -1;
  if (dist > 220) {
    if (dx > 20) keys |= KEY_RIGHT;
    if (dx < -20) keys |= KEY_LEFT;
    if (dy > 20) keys |= KEY_DOWN;
    if (dy < -20) keys |= KEY_UP;
  } else {
    if (-dy * strafeDir > 15) keys |= KEY_RIGHT;
    if (-dy * strafeDir < -15) keys |= KEY_LEFT;
    if (dx * strafeDir > 15) keys |= KEY_DOWN;
    if (dx * strafeDir < -15) keys |= KEY_UP;
  }
  if (dist < 420 && (tick % 16) < 10) {
    keys |= KEY_FIRE;
  }
  if ((tick % 170) === 0) {
    keys |= KEY_DASH;
  }
  return { keys, aimX: Math.round(tx), aimY: Math.round(ty) };
}

// DOM refs
const canvas = document.getElementById("arena");
const lobbyEl = document.getElementById("lobby");
const hudScoresEl = document.getElementById("hud-scores");
const hudModeEl = document.getElementById("hud-mode");
const hudHashEl = document.getElementById("hud-hash");
const hudRollbackEl = document.getElementById("hud-rollback");
const hudPingEl = document.getElementById("hud-ping");
const hudSyncEl = document.getElementById("hud-sync");
const statusEl = document.getElementById("net-status");
const inviteBoxEl = document.getElementById("invite-box");
const inviteCodeEl = document.getElementById("invite-code");
const rosterEl = document.getElementById("roster-list");
const btnStartOnline = document.getElementById("btn-start-online");
const nameInput = document.getElementById("player-name");
const joinInput = document.getElementById("join-code");
const delaySelect = document.getElementById("input-delay");

let selectedMode = 1; // 0 = PvP, 1 = Co-op
let sim = null;
let rollback = null;
let sfx = new SoundFX();
let renderer = new ArenaRenderer(canvas, sfx);
let running = false;
let isOnline = false;
let currentSeed = 0x1337c1a5;
let accumulator = 0;
let lastFrameTime = 0;

// Input state
const held = new Set();
let mouseDown = false;
let aimX = ARENA_W / 2;
let aimY = ARENA_H / 2;

const net = new PuterPeerNet({
  onStatus(msg) {
    statusEl.textContent = msg;
  },
  onRoster(roster, inviteCode) {
    if (inviteCode) {
      inviteBoxEl.classList.remove("hidden");
      inviteCodeEl.textContent = inviteCode;
    }
    rosterEl.innerHTML = roster
      .map(
        (p, idx) =>
          `<div class="roster-item"><span class="dot" style="background:${PLAYER_COLORS[idx]}"></span>${escapeHtml(p.name)}${
            p.id === net.localPlayerId ? " <em>(you)</em>" : ""
          }</div>`
      )
      .join("");
    btnStartOnline.disabled = !(net.role === "host" && roster.length >= 1);
  },
  onStart(msg) {
    const names = (msg.roster || []).map((p) => p.name);
    startGame({
      seed: msg.seed,
      mode: msg.mode,
      playerCount: msg.playerCount,
      localPlayerId: net.localPlayerId,
      online: true,
      names,
    });
  },
  onInput(playerId, tick, keys, ax, ay) {
    if (rollback && running) {
      rollback.receiveRemoteInput(playerId, tick, keys, ax, ay);
    }
  },
  onChecksum(_playerId, tick, remoteHash) {
    if (rollback && running) {
      rollback.verifyRemoteChecksum(tick, remoteHash);
    }
  },
  onRtt(ms) {
    hudPingEl.textContent = `${ms} ms`;
  },
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

function getLocalKeyMask() {
  let k = 0;
  if (held.has("KeyW") || held.has("ArrowUp")) k |= KEY_UP;
  if (held.has("KeyS") || held.has("ArrowDown")) k |= KEY_DOWN;
  if (held.has("KeyA") || held.has("ArrowLeft")) k |= KEY_LEFT;
  if (held.has("KeyD") || held.has("ArrowRight")) k |= KEY_RIGHT;
  if (mouseDown) k |= KEY_FIRE;
  if (held.has("Space") || held.has("ShiftLeft") || held.has("ShiftRight")) k |= KEY_DASH;
  return k;
}

function startGame({ seed, mode, playerCount, localPlayerId, online, names }) {
  sfx.unlock();
  currentSeed = seed >>> 0;
  isOnline = online;
  const delay = online ? parseInt(delaySelect.value, 10) || 2 : 0;
  const bot = !online && mode === 0 ? soloPvpBot : null;

  rollback.reset(currentSeed, mode, playerCount, localPlayerId, delay, bot);
  renderer.resetFX();
  renderer.localPlayerId = localPlayerId;
  renderer.playerNames = [0, 1, 2, 3].map((i) => names[i] || (bot && i === 1 ? "BOT" : `P${i + 1}`));

  lobbyEl.classList.add("hidden");
  running = true;
  accumulator = 0;
  lastFrameTime = performance.now();
}

function updateHud() {
  const v = sim.view;
  const mode = v[H_MODE];
  const pc = v[H_PLAYER_COUNT];

  hudModeEl.textContent =
    mode === 0
      ? `PvP DEATHMATCH · FIRST TO ${v[H_PVP_TARGET]}`
      : `CO-OP SURVIVAL · WAVE ${v[H_WAVE]} · SCORE ${v[H_TEAM_SCORE]}`;

  let scoreHtml = "";
  for (let p = 0; p < pc; p++) {
    const base = PLAYERS_BASE + p * PLAYER_STRIDE;
    const hp = v[base + P_HP];
    const kills = v[base + P_KILLS];
    const deaths = v[base + P_DEATHS];
    const name = renderer.playerNames[p] || `P${p + 1}`;
    scoreHtml += `<span class="pill" style="border-color:${PLAYER_COLORS[p]}">
      <b style="color:${PLAYER_COLORS[p]}">${escapeHtml(name)}</b>
      HP:${hp} · K:${kills}${mode === 0 ? `/D:${deaths}` : ""}
    </span>`;
  }
  hudScoresEl.innerHTML = scoreHtml;

  hudHashEl.textContent = `0x${sim.lastHash.toString(16).padStart(8, "0")}`;
  hudRollbackEl.textContent = `${rollback.rollbackCount} (max ${rollback.maxRollbackDepth}f)`;
  if (rollback.desyncCount === 0) {
    hudSyncEl.textContent = "SYNCED";
    hudSyncEl.className = "badge-ok";
  } else {
    hudSyncEl.textContent = `DESYNC (${rollback.desyncCount})`;
    hudSyncEl.className = "badge-err";
  }
}

function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  if (!sim || !running) return;

  const dt = Math.min(100, now - lastFrameTime);
  lastFrameTime = now;
  accumulator += dt;

  let steps = 0;
  while (accumulator >= TICK_MS && steps < 4) {
    const keys = getLocalKeyMask();
    const pkt = rollback.recordLocalInput(keys, aimX, aimY);
    if (isOnline) {
      net.sendInputBundle(pkt.playerId, pkt.bundle);
    }

    const hash = rollback.advanceTick();
    renderer.consumeEvents(sim.view);

    // Every 60 ticks, exchange deterministic checksum over puter.peer
    if (isOnline && rollback.confirmedTick > 0 && rollback.confirmedTick % 60 === 0) {
      const h = rollback.hashes.get(rollback.confirmedTick);
      if (h !== undefined) {
        net.sendChecksum(net.localPlayerId, rollback.confirmedTick, h);
      }
    }

    accumulator -= TICK_MS;
    steps++;
  }

  renderer.mouseX = aimX;
  renderer.mouseY = aimY;
  renderer.render(sim.view, now);
  updateHud();
}

// Input listeners
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
    e.preventDefault();
  }
  held.add(e.code);

  if (e.code === "Escape" && running) {
    running = false;
    lobbyEl.classList.remove("hidden");
  } else if (e.code === "KeyR" && running && sim.matchOver) {
    const newSeed = (Date.now() ^ 0x5a5a5a5a) >>> 0;
    if (isOnline) {
      if (net.role === "host") net.startMatch(newSeed, selectedMode);
    } else {
      startGame({
        seed: newSeed,
        mode: selectedMode,
        playerCount: selectedMode === 0 ? 2 : 1,
        localPlayerId: 0,
        online: false,
        names: [nameInput.value.trim() || "Player 1", "BOT"],
      });
    }
  }
});

window.addEventListener("keyup", (e) => held.delete(e.code));

canvas.addEventListener("mousemove", (e) => {
  const rect = canvas.getBoundingClientRect();
  aimX = Math.round(((e.clientX - rect.left) / rect.width) * ARENA_W);
  aimY = Math.round(((e.clientY - rect.top) / rect.height) * ARENA_H);
});

canvas.addEventListener("mousedown", (e) => {
  if (e.button === 0) {
    sfx.unlock();
    mouseDown = true;
  }
});
window.addEventListener("mouseup", (e) => {
  if (e.button === 0) mouseDown = false;
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

// Mode selector buttons
document.querySelectorAll("[data-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    selectedMode = parseInt(btn.dataset.mode, 10);
    document.querySelectorAll("[data-mode]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
  });
});

// Solo Play
document.getElementById("btn-solo").addEventListener("click", () => {
  const seed = (Date.now() ^ 0x9e3779b9) >>> 0;
  startGame({
    seed,
    mode: selectedMode,
    playerCount: selectedMode === 0 ? 2 : 1,
    localPlayerId: 0,
    online: false,
    names: [nameInput.value.trim() || "Player 1", "BOT"],
  });
});

// Host Online (puter.peer.serve)
document.getElementById("btn-host").addEventListener("click", async () => {
  try {
    sfx.unlock();
    await net.hostSession(nameInput.value.trim() || "Host");
  } catch (err) {
    statusEl.textContent = `Host failed: ${err.message || err}`;
  }
});

// Join Online (puter.peer.connect)
document.getElementById("btn-join").addEventListener("click", async () => {
  const code = joinInput.value.trim();
  if (!code) {
    statusEl.textContent = "Enter an invite code first.";
    return;
  }
  try {
    sfx.unlock();
    await net.joinSession(code, nameInput.value.trim() || "Guest");
  } catch (err) {
    statusEl.textContent = `Join failed: ${err.message || err}`;
  }
});

// Copy Invite Code
document.getElementById("btn-copy-code").addEventListener("click", () => {
  if (net.inviteCode && navigator.clipboard) {
    navigator.clipboard.writeText(net.inviteCode).catch(() => {});
    statusEl.textContent = `Copied invite code ${net.inviteCode}!`;
  }
});

// Host starts online match
btnStartOnline.addEventListener("click", () => {
  const seed = (Date.now() ^ 0x1337beef) >>> 0;
  net.startMatch(seed, selectedMode);
});

// Mute toggle
const btnMute = document.getElementById("btn-mute");
btnMute.addEventListener("click", () => {
  sfx.muted = !sfx.muted;
  btnMute.textContent = sfx.muted ? "SFX: OFF" : "SFX: ON";
});

// Boot Wasm
(async () => {
  try {
    sim = await CleverSim.load("./game.wasm");
    rollback = new RollbackEngine(sim);
    statusEl.textContent = "CleverLang Direct Wasm ready (33 KB · 7 verified laws)";
    requestAnimationFrame(frameLoop);
  } catch (err) {
    statusEl.textContent = `Failed to load game.wasm: ${err.message || err}`;
  }
})();
