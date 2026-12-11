// Shared Linear Memory ABI matching src/game.clvr (Array<I32, 1600> = 6,400 bytes)

export const STATE_WORDS = 1600;
export const STATE_BYTES = STATE_WORDS * 4;
export const FP = 65536;
export const ARENA_W = 960;
export const ARENA_H = 640;

export const MAX_PLAYERS = 4;
export const MAX_BULLETS = 80;
export const MAX_ENEMIES = 40;
export const MAX_PICKUPS = 16;
export const MAX_EVENTS = 32;

// Header offsets
export const H_TICK = 0;
export const H_MODE = 1;
export const H_PLAYER_COUNT = 2;
export const H_RNG = 3;
export const H_WAVE = 4;
export const H_WAVE_TIMER = 5;
export const H_ENEMIES_LEFT = 6;
export const H_MATCH_OVER = 7;
export const H_WINNER_ID = 8;
export const H_TEAM_SCORE = 9;
export const H_EVENT_COUNT = 10;
export const H_STATE_HASH = 11;
export const H_MATCH_TICKS = 12;
export const H_PVP_TARGET = 13;

// Section bases & strides
export const PLAYERS_BASE = 16;
export const PLAYER_STRIDE = 16;

export const INPUTS_BASE = 80;
export const INPUT_STRIDE = 8;

export const BULLETS_BASE = 112;
export const BULLET_STRIDE = 8;

export const ENEMIES_BASE = 752;
export const ENEMY_STRIDE = 8;

export const PICKUPS_BASE = 1072;
export const PICKUP_STRIDE = 4;

export const EVENTS_BASE = 1136;
export const EVENT_STRIDE = 4;

export const OBSTACLE_COUNT_OFF = 1260;
export const OBSTACLES_BASE = 1264;
export const OBSTACLE_STRIDE = 4;

// Player fields
export const P_ACTIVE = 0;
export const P_ALIVE = 1;
export const P_X = 2;
export const P_Y = 3;
export const P_VX = 4;
export const P_VY = 5;
export const P_AIM_DX = 6;
export const P_AIM_DY = 7;
export const P_HP = 8;
export const P_FIRE_CD = 9;
export const P_DASH_CD = 10;
export const P_DASH_TIMER = 11;
export const P_RESPAWN = 12;
export const P_INVULN = 13;
export const P_KILLS = 14;
export const P_DEATHS = 15;

// Bullet fields
export const B_ACTIVE = 0;
export const B_OWNER = 1;
export const B_X = 2;
export const B_Y = 3;
export const B_VX = 4;
export const B_VY = 5;
export const B_TTL = 6;
export const B_DMG = 7;

// Enemy fields
export const E_ACTIVE = 0;
export const E_KIND = 1;
export const E_X = 2;
export const E_Y = 3;
export const E_VX = 4;
export const E_VY = 5;
export const E_HP = 6;
export const E_CD = 7;

// Pickup fields
export const K_ACTIVE = 0;
export const K_KIND = 1;
export const K_X = 2;
export const K_Y = 3;

// Event kinds
export const EV_SHOOT = 1;
export const EV_HIT = 2;
export const EV_KILL = 3;
export const EV_DASH = 4;
export const EV_PICKUP = 5;
export const EV_WAVE = 6;
export const EV_ENEMY_SHOOT = 7;
export const EV_MATCH_OVER = 8;

// Input key bitmask
export const KEY_UP = 1;
export const KEY_DOWN = 2;
export const KEY_LEFT = 4;
export const KEY_RIGHT = 8;
export const KEY_FIRE = 16;
export const KEY_DASH = 32;

export class CleverSim {
  constructor(instance) {
    this.instance = instance;
    this.exports = instance.exports;
    this.memory = this.exports.memory;
    const heapBase =
      typeof this.exports.__heap_base === "number"
        ? this.exports.__heap_base
        : this.exports.__heap_base.value;
    this.statePtr = (heapBase + 15) & ~15;

    // Ensure linear memory has room for our state buffer
    const needed = this.statePtr + STATE_BYTES + 4096;
    if (this.memory.buffer.byteLength < needed) {
      const pages = Math.ceil((needed - this.memory.buffer.byteLength) / 65536);
      this.memory.grow(pages);
    }
    this.view = new Int32Array(this.memory.buffer, this.statePtr, STATE_WORDS);
  }

  static async load(wasmUrl = "./game.wasm") {
    let result;
    try {
      result = await WebAssembly.instantiateStreaming(fetch(wasmUrl), {});
    } catch {
      const resp = await fetch(wasmUrl);
      const bytes = await resp.arrayBuffer();
      result = await WebAssembly.instantiate(bytes, {});
    }
    return new CleverSim(result.instance);
  }

  init(seed, mode, playerCount) {
    this.exports.init_game(this.statePtr, seed >>> 0, mode | 0, playerCount | 0);
  }

  setInput(playerId, keys, aimX, aimY) {
    this.exports.set_input(
      this.statePtr,
      playerId | 0,
      keys | 0,
      aimX | 0,
      aimY | 0
    );
  }

  step() {
    return this.exports.step(this.statePtr) >>> 0;
  }

  stateHash() {
    return this.exports.state_hash(this.statePtr) >>> 0;
  }

  saveInto(targetInt32Array) {
    targetInt32Array.set(this.view);
  }

  loadFrom(sourceInt32Array) {
    this.view.set(sourceInt32Array);
  }

  get tick() {
    return this.view[H_TICK];
  }

  get mode() {
    return this.view[H_MODE];
  }

  get playerCount() {
    return this.view[H_PLAYER_COUNT];
  }

  get matchOver() {
    return this.view[H_MATCH_OVER] === 1;
  }

  get lastHash() {
    return this.view[H_STATE_HASH] >>> 0;
  }
}
