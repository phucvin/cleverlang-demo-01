# CLVR ARENA

**Live Demo:** https://clvr-arena.puter.site

A deterministic top-down arena shooter written in **CleverLang** (compiled directly to WebAssembly via `--direct` with Shared Linear Memory and a C11 fallback), rendered on **HTML5 Canvas 2D**, with **Option B deterministic rollback multiplayer (GGPO-style)** over **`puter.peer`**.

## Features
- **CleverLang Direct Wasm Core (`src/game.clvr` -> `web/game.wasm`, ~33 KB):**
  - Fixed-point Q16.16 deterministic physics & exact integer square root (`isqrt64`)
  - Zero-allocation flat `Array<I32, 1600>` (6,400 bytes) in Wasm linear memory
  - 7 CleverLang formal laws (`clamp_in_bounds`, `hp_never_underflows`, `heal_never_overflows`, `rng_never_zero`, `isqrt_sound`, `step_deterministic`, `rollback_roundtrip`)
  - C11 wasm32 fallback (`build/game.c`) generated via `clever wasm-c`
- **Two Game Modes:**
  - **Co-op Wave Survival (1–4P):** Escalating waves of Rushers, Shooters, and Tanks, medkit drops, revive between waves.
  - **PvP Deathmatch (2–4P or Solo vs Bot):** First to 10 kills, auto-respawn, periodic medkits.
- **Option B Deterministic Rollback Multiplayer (`web/rollback.js` + `web/net.js`):**
  - `puter.peer.serve()` / `puter.peer.connect(inviteCode)` with zero custom backend
  - 128-frame pre-allocated snapshot ring buffer over Shared Linear Memory
  - Compact binary input bundles + periodic 32-bit FNV-1a checksum desync verification

## Build & Test

```bash
./build.sh
node tests/test_rollback.mjs
```

## Controls
- **WASD / Arrows:** Move
- **Mouse:** Aim
- **Left Click:** Shoot
- **Space / Shift:** Dash (brief invulnerability frames)
- **R:** Rematch · **ESC:** Lobby
