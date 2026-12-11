// HTML5 Canvas 2D Renderer reading directly from CleverLang Wasm Shared Linear Memory

import {
  FP,
  ARENA_W,
  ARENA_H,
  MAX_BULLETS,
  MAX_ENEMIES,
  MAX_PICKUPS,
  H_MODE,
  H_PLAYER_COUNT,
  H_WAVE,
  H_MATCH_OVER,
  H_WINNER_ID,
  H_TEAM_SCORE,
  H_EVENT_COUNT,
  H_PVP_TARGET,
  PLAYERS_BASE,
  PLAYER_STRIDE,
  BULLETS_BASE,
  BULLET_STRIDE,
  ENEMIES_BASE,
  ENEMY_STRIDE,
  PICKUPS_BASE,
  PICKUP_STRIDE,
  EVENTS_BASE,
  EVENT_STRIDE,
  OBSTACLE_COUNT_OFF,
  OBSTACLES_BASE,
  OBSTACLE_STRIDE,
  P_ACTIVE,
  P_ALIVE,
  P_X,
  P_Y,
  P_AIM_DX,
  P_AIM_DY,
  P_HP,
  P_DASH_TIMER,
  P_RESPAWN,
  P_INVULN,
  P_KILLS,
  B_ACTIVE,
  B_OWNER,
  B_X,
  B_Y,
  B_VX,
  B_VY,
  E_ACTIVE,
  E_KIND,
  E_X,
  E_Y,
  E_HP,
  K_ACTIVE,
  K_X,
  K_Y,
  EV_SHOOT,
  EV_HIT,
  EV_KILL,
  EV_DASH,
  EV_PICKUP,
  EV_WAVE,
  EV_ENEMY_SHOOT,
  EV_MATCH_OVER,
} from "./sim.js";

export const PLAYER_COLORS = ["#22d3ee", "#f472b6", "#a3e635", "#fbbf24"];

export class ArenaRenderer {
  constructor(canvas, sfx) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.sfx = sfx;
    this.particles = [];
    this.banners = [];
    this.shake = 0;
    this.mouseX = ARENA_W / 2;
    this.mouseY = ARENA_H / 2;
    this.playerNames = ["P1", "P2", "P3", "P4"];
    this.localPlayerId = 0;
  }

  resetFX() {
    this.particles.length = 0;
    this.banners.length = 0;
    this.shake = 0;
  }

  consumeEvents(view) {
    const count = Math.min(32, Math.max(0, view[H_EVENT_COUNT]));
    for (let i = 0; i < count; i++) {
      const off = EVENTS_BASE + i * EVENT_STRIDE;
      const kind = view[off];
      const x = view[off + 1];
      const y = view[off + 2];
      const arg = view[off + 3];

      if (kind === EV_SHOOT) {
        this.sfx.shoot();
        this._spawnSparks(x, y, PLAYER_COLORS[arg & 3] || "#fff", 4, 2.5);
      } else if (kind === EV_ENEMY_SHOOT) {
        this.sfx.enemyShoot();
        this._spawnSparks(x, y, "#c084fc", 4, 2.2);
      } else if (kind === EV_HIT) {
        this.sfx.hit();
        const col = arg >= 0 && arg < 4 ? PLAYER_COLORS[arg] : arg >= 10 ? "#fb7185" : "#94a3b8";
        this._spawnSparks(x, y, col, 7, 3.6);
        this.shake = Math.min(6, this.shake + 1.8);
      } else if (kind === EV_KILL) {
        this.sfx.kill();
        const col = arg >= 0 && arg < 4 ? PLAYER_COLORS[arg] : "#f43f5e";
        this._spawnSparks(x, y, col, 22, 5.4);
        this.shake = Math.min(12, this.shake + 6.5);
      } else if (kind === EV_DASH) {
        this.sfx.dash();
        this._spawnSparks(x, y, PLAYER_COLORS[arg & 3] || "#38bdf8", 10, 3.0);
      } else if (kind === EV_PICKUP) {
        this.sfx.pickup();
        this._spawnSparks(x, y, "#4ade80", 12, 3.2);
      } else if (kind === EV_WAVE) {
        this.sfx.wave();
        this.banners.push({ text: `WAVE ${arg}`, ttl: 110, color: "#38bdf8" });
      } else if (kind === EV_MATCH_OVER) {
        this.sfx.matchOver();
      }
    }
  }

  _spawnSparks(x, y, color, count, speed) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (0.35 + Math.random() * 0.85) * speed;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 16 + Math.random() * 16,
        maxLife: 32,
        size: 2 + Math.random() * 2.5,
        color,
      });
    }
    if (this.particles.length > 350) {
      this.particles.splice(0, this.particles.length - 350);
    }
  }

  render(view, nowMs) {
    const ctx = this.ctx;
    ctx.save();

    // Background
    ctx.fillStyle = "#090d16";
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);

    // Camera shake
    if (this.shake > 0.2) {
      const sx = (Math.random() - 0.5) * this.shake * 2;
      const sy = (Math.random() - 0.5) * this.shake * 2;
      ctx.translate(sx, sy);
      this.shake *= 0.84;
    } else {
      this.shake = 0;
    }

    // Tactical grid
    ctx.strokeStyle = "rgba(56, 189, 248, 0.065)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= ARENA_W; x += 40) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, ARENA_H);
    }
    for (let y = 0; y <= ARENA_H; y += 40) {
      ctx.moveTo(0, y);
      ctx.lineTo(ARENA_W, y);
    }
    ctx.stroke();

    // Arena border
    ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, ARENA_W - 4, ARENA_H - 4);

    // Obstacles
    const obsCount = Math.min(6, Math.max(0, view[OBSTACLE_COUNT_OFF]));
    for (let i = 0; i < obsCount; i++) {
      const off = OBSTACLES_BASE + i * OBSTACLE_STRIDE;
      const ox = view[off];
      const oy = view[off + 1];
      const ow = view[off + 2];
      const oh = view[off + 3];

      ctx.fillStyle = "rgba(15, 23, 42, 0.95)";
      ctx.fillRect(ox, oy, ow, oh);
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 2;
      ctx.strokeRect(ox + 1, oy + 1, ow - 2, oh - 2);

      ctx.strokeStyle = "rgba(56, 189, 248, 0.28)";
      ctx.lineWidth = 1;
      ctx.strokeRect(ox + 5, oy + 5, ow - 10, oh - 10);
    }

    // Pickups (pulsing medkits)
    const pulse = 0.85 + 0.15 * Math.sin(nowMs * 0.008);
    for (let i = 0; i < MAX_PICKUPS; i++) {
      const off = PICKUPS_BASE + i * PICKUP_STRIDE;
      if (view[off + K_ACTIVE] !== 1) continue;
      const kx = view[off + K_X] / FP;
      const ky = view[off + K_Y] / FP;

      ctx.save();
      ctx.translate(kx, ky);
      ctx.scale(pulse, pulse);
      ctx.fillStyle = "rgba(74, 222, 128, 0.18)";
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#4ade80";
      ctx.fillRect(-3, -9, 6, 18);
      ctx.fillRect(-9, -3, 18, 6);
      ctx.restore();
    }

    // Enemies (Co-op mode)
    for (let i = 0; i < MAX_ENEMIES; i++) {
      const off = ENEMIES_BASE + i * ENEMY_STRIDE;
      if (view[off + E_ACTIVE] !== 1) continue;
      const kind = view[off + E_KIND];
      const ex = view[off + E_X] / FP;
      const ey = view[off + E_Y] / FP;
      const hp = view[off + E_HP];

      ctx.save();
      ctx.translate(ex, ey);
      if (kind === 0) {
        // Rusher: spiky crimson diamond
        ctx.fillStyle = "#ef4444";
        ctx.strokeStyle = "#fca5a5";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(0, -15);
        ctx.lineTo(15, 0);
        ctx.lineTo(0, 15);
        ctx.lineTo(-15, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (kind === 1) {
        // Shooter: purple octagon
        ctx.fillStyle = "#9333ea";
        ctx.strokeStyle = "#e9d5ff";
        ctx.lineWidth = 2;
        this._polygon(ctx, 8, 15);
        ctx.fill();
        ctx.stroke();
      } else {
        // Tank: heavy orange hexagon
        ctx.fillStyle = "#ea580c";
        ctx.strokeStyle = "#fed7aa";
        ctx.lineWidth = 2.5;
        this._polygon(ctx, 6, 21);
        ctx.fill();
        ctx.stroke();
      }

      // Enemy HP mini-bar
      const maxHp = kind === 2 ? 135 : kind === 1 ? 65 : 50;
      const ratio = Math.max(0, Math.min(1, hp / maxHp));
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.fillRect(-14, -24, 28, 4);
      ctx.fillStyle = "#fb7185";
      ctx.fillRect(-14, -24, 28 * ratio, 4);
      ctx.restore();
    }

    // Bullets
    for (let i = 0; i < MAX_BULLETS; i++) {
      const off = BULLETS_BASE + i * BULLET_STRIDE;
      if (view[off + B_ACTIVE] !== 1) continue;
      const owner = view[off + B_OWNER];
      const bx = view[off + B_X] / FP;
      const by = view[off + B_Y] / FP;
      const vx = view[off + B_VX] / FP;
      const vy = view[off + B_VY] / FP;
      const col = owner >= 0 ? PLAYER_COLORS[owner & 3] : "#e879f9";

      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx - vx * 1.4, by - vy * 1.4);
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Players
    const pc = Math.min(4, Math.max(1, view[H_PLAYER_COUNT]));
    for (let p = 0; p < pc; p++) {
      const base = PLAYERS_BASE + p * PLAYER_STRIDE;
      if (view[base + P_ACTIVE] !== 1) continue;
      const alive = view[base + P_ALIVE] === 1;
      const px = view[base + P_X] / FP;
      const py = view[base + P_Y] / FP;
      const col = PLAYER_COLORS[p];

      if (!alive) {
        const resp = view[base + P_RESPAWN];
        if (resp > 0) {
          ctx.fillStyle = "rgba(148, 163, 184, 0.7)";
          ctx.font = "12px monospace";
          ctx.textAlign = "center";
          ctx.fillText(`RESPAWN ${(resp / 60).toFixed(1)}s`, px, py);
        }
        continue;
      }

      const adx = view[base + P_AIM_DX] / FP;
      const ady = view[base + P_AIM_DY] / FP;
      const angle = Math.atan2(ady, adx);
      const hp = view[base + P_HP];
      const invuln = view[base + P_INVULN];
      const dashing = view[base + P_DASH_TIMER] > 0;

      ctx.save();
      ctx.translate(px, py);

      // Local player subtle ring
      if (p === this.localPlayerId) {
        ctx.strokeStyle = "rgba(255,255,255,0.22)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, 23, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Invulnerability / dash shield
      if (invuln > 0 || dashing) {
        ctx.strokeStyle = dashing ? "#ffffff" : "rgba(56, 189, 248, 0.75)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, 20, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Cannon barrel
      ctx.save();
      ctx.rotate(angle);
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(6, -3.5, 16, 7);
      // Hull
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(0, 0, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = 2.5;
      ctx.stroke();
      // Cockpit visor
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.arc(5, 0, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // HP bar & name
      const hpRatio = Math.max(0, Math.min(1, hp / 100));
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(-18, -28, 36, 5);
      ctx.fillStyle = hpRatio > 0.35 ? col : "#ef4444";
      ctx.fillRect(-18, -28, 36 * hpRatio, 5);

      ctx.fillStyle = "#e2e8f0";
      ctx.font = "bold 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(this.playerNames[p] || `P${p + 1}`, 0, -33);
      ctx.restore();
    }

    // Particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.x += pt.vx;
      pt.y += pt.vy;
      pt.vx *= 0.92;
      pt.vy *= 0.92;
      pt.life -= 1;
      if (pt.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.fillRect(pt.x - pt.size / 2, pt.y - pt.size / 2, pt.size, pt.size);
    }
    ctx.globalAlpha = 1;

    // Crosshair
    ctx.strokeStyle = "rgba(248, 250, 252, 0.85)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(this.mouseX, this.mouseY, 9, 0, Math.PI * 2);
    ctx.moveTo(this.mouseX - 14, this.mouseY);
    ctx.lineTo(this.mouseX - 5, this.mouseY);
    ctx.moveTo(this.mouseX + 5, this.mouseY);
    ctx.lineTo(this.mouseX + 14, this.mouseY);
    ctx.moveTo(this.mouseX, this.mouseY - 14);
    ctx.lineTo(this.mouseX, this.mouseY - 5);
    ctx.moveTo(this.mouseX, this.mouseY + 5);
    ctx.lineTo(this.mouseX, this.mouseY + 14);
    ctx.stroke();

    // Floating wave banners
    for (let i = this.banners.length - 1; i >= 0; i--) {
      const b = this.banners[i];
      b.ttl -= 1;
      if (b.ttl <= 0) {
        this.banners.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = Math.min(1, b.ttl / 25);
      ctx.fillStyle = b.color;
      ctx.font = "900 34px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(b.text, ARENA_W / 2, 92);
    }
    ctx.globalAlpha = 1;

    // Match Over overlay inside canvas
    if (view[H_MATCH_OVER] === 1) {
      ctx.fillStyle = "rgba(9, 13, 22, 0.72)";
      ctx.fillRect(0, 0, ARENA_W, ARENA_H);
      const mode = view[H_MODE];
      const winner = view[H_WINNER_ID];
      ctx.textAlign = "center";
      ctx.fillStyle = "#f8fafc";
      ctx.font = "900 42px system-ui, sans-serif";
      if (mode === 0) {
        const wName = this.playerNames[winner] || `Player ${winner + 1}`;
        ctx.fillText(`${wName} WINS!`, ARENA_W / 2, ARENA_H / 2 - 20);
      } else {
        ctx.fillText(`SQUAD FALLEN — WAVE ${view[H_WAVE]}`, ARENA_W / 2, ARENA_H / 2 - 20);
        ctx.font = "700 22px monospace";
        ctx.fillStyle = "#38bdf8";
        ctx.fillText(`TEAM SCORE: ${view[H_TEAM_SCORE]}`, ARENA_W / 2, ARENA_H / 2 + 22);
      }
      ctx.font = "600 16px system-ui, sans-serif";
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("Press R for Rematch or ESC for Lobby", ARENA_W / 2, ARENA_H / 2 + 64);
    }

    ctx.restore();
  }

  _polygon(ctx, sides, radius) {
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      const x = Math.cos(a) * radius;
      const y = Math.sin(a) * radius;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}
