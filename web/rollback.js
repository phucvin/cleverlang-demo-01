// Option B: Deterministic Rollback Engine (GGPO-style) backed by CleverLang Wasm Linear Memory

import { STATE_WORDS, MAX_PLAYERS } from "./sim.js";

const SNAPSHOT_RING_SIZE = 128; // 2.13 seconds of 60 Hz rollback history
const MAX_ROLLBACK_FRAMES = 60;

export class RollbackEngine {
  constructor(sim, { localPlayerId = 0, playerCount = 1, inputDelay = 2 } = {}) {
    this.sim = sim;
    this.localPlayerId = localPlayerId;
    this.playerCount = playerCount;
    this.inputDelay = inputDelay;

    // Pre-allocated snapshot ring buffer (zero GC during gameplay)
    this.snapshots = Array.from(
      { length: SNAPSHOT_RING_SIZE },
      () => new Int32Array(STATE_WORDS)
    );
    this.snapshotTick = new Int32Array(SNAPSHOT_RING_SIZE).fill(-1);

    // Per-player input history: Map<tick, { keys, aimX, aimY, confirmed }>
    this.inputs = Array.from({ length: MAX_PLAYERS }, () => new Map());
    this.lastConfirmed = Array.from({ length: MAX_PLAYERS }, () => ({
      keys: 0,
      aimX: 480,
      aimY: 320,
    }));

    // Track what we actually simulated on each tick to detect mispredictions
    this.simulatedInputs = Array.from({ length: MAX_PLAYERS }, () => new Map());

    // Checksum history for desync detection
    this.hashes = new Map();
    this.rollbackCount = 0;
    this.maxRollbackDepth = 0;
    this.desyncCount = 0;
    this.currentTick = 0;
    this.confirmedTick = -1;
    this.botController = null; // Optional deterministic bot for solo PvP
  }

  reset(seed, mode, playerCount, localPlayerId, inputDelay = 2, botController = null) {
    this.playerCount = playerCount;
    this.localPlayerId = localPlayerId;
    this.inputDelay = inputDelay;
    this.botController = botController;
    this.currentTick = 0;
    this.confirmedTick = -1;
    this.rollbackCount = 0;
    this.maxRollbackDepth = 0;
    this.desyncCount = 0;

    this.snapshotTick.fill(-1);
    this.hashes.clear();
    for (let p = 0; p < MAX_PLAYERS; p++) {
      this.inputs[p].clear();
      this.simulatedInputs[p].clear();
      this.lastConfirmed[p] = { keys: 0, aimX: 480, aimY: 320 };
    }

    this.sim.init(seed, mode, playerCount);

    // Seed neutral inputs for initial delay window [0..inputDelay-1]
    for (let t = 0; t < this.inputDelay; t++) {
      for (let p = 0; p < this.playerCount; p++) {
        this.inputs[p].set(t, { keys: 0, aimX: 480, aimY: 320, confirmed: true });
      }
    }
  }

  // Record local player input for (currentTick + inputDelay) and return the packet to send
  recordLocalInput(keys, aimX, aimY) {
    const targetTick = this.currentTick + this.inputDelay;
    const inp = { keys: keys | 0, aimX: aimX | 0, aimY: aimY | 0, confirmed: true };
    this.inputs[this.localPlayerId].set(targetTick, inp);
    this.lastConfirmed[this.localPlayerId] = inp;

    // Build redundant bundle of up to 4 recent ticks for resilience
    const bundle = [];
    for (let t = Math.max(0, targetTick - 3); t <= targetTick; t++) {
      const entry = this.inputs[this.localPlayerId].get(t);
      if (entry) {
        bundle.push({ tick: t, keys: entry.keys, aimX: entry.aimX, aimY: entry.aimY });
      }
    }
    return { playerId: this.localPlayerId, targetTick, bundle };
  }

  // Receive confirmed remote input(s) from puter.peer
  receiveRemoteInput(playerId, tick, keys, aimX, aimY) {
    if (playerId < 0 || playerId >= this.playerCount || playerId === this.localPlayerId) {
      return;
    }
    const existing = this.inputs[playerId].get(tick);
    if (existing && existing.confirmed) return;

    const inp = { keys: keys | 0, aimX: aimX | 0, aimY: aimY | 0, confirmed: true };
    this.inputs[playerId].set(tick, inp);
    this.lastConfirmed[playerId] = inp;

    // Did we already simulate this tick with a different predicted input?
    if (tick < this.currentTick) {
      const simmed = this.simulatedInputs[playerId].get(tick);
      if (
        !simmed ||
        simmed.keys !== inp.keys ||
        simmed.aimX !== inp.aimX ||
        simmed.aimY !== inp.aimY
      ) {
        this._rollbackAndResim(tick);
      }
    }
  }

  _getInputForTick(playerId, tick) {
    const exact = this.inputs[playerId].get(tick);
    if (exact && exact.confirmed) {
      return exact;
    }
    // Optional deterministic bot for solo PvP
    if (this.botController && playerId !== this.localPlayerId) {
      return this.botController(this.sim, playerId, tick);
    }
    // Predict: repeat most recent confirmed input <= tick
    for (let t = tick - 1; t >= Math.max(0, tick - 30); t--) {
      const prev = this.inputs[playerId].get(t);
      if (prev && prev.confirmed) return prev;
    }
    return this.lastConfirmed[playerId];
  }

  _saveSnapshot(tick) {
    const slot = tick % SNAPSHOT_RING_SIZE;
    this.sim.saveInto(this.snapshots[slot]);
    this.snapshotTick[slot] = tick;
  }

  _rollbackAndResim(fromTick) {
    const earliest = Math.max(0, this.currentTick - MAX_ROLLBACK_FRAMES);
    const target = Math.max(fromTick, earliest);
    const slot = target % SNAPSHOT_RING_SIZE;
    if (this.snapshotTick[slot] !== target) {
      // Snapshot too old (extreme lag); cannot rollback that far
      return;
    }

    const depth = this.currentTick - target;
    this.rollbackCount++;
    if (depth > this.maxRollbackDepth) this.maxRollbackDepth = depth;

    // Restore state at `target`
    this.sim.loadFrom(this.snapshots[slot]);

    // Re-simulate forward up to currentTick - 1
    for (let t = target; t < this.currentTick; t++) {
      this._saveSnapshot(t);
      for (let p = 0; p < this.playerCount; p++) {
        const inp = this._getInputForTick(p, t);
        this.simulatedInputs[p].set(t, { keys: inp.keys, aimX: inp.aimX, aimY: inp.aimY });
        this.sim.setInput(p, inp.keys, inp.aimX, inp.aimY);
      }
      const h = this.sim.step();
      this.hashes.set(t + 1, h);
    }
  }

  // Advance one 60 Hz frame forward
  advanceTick() {
    const t = this.currentTick;
    this._saveSnapshot(t);

    for (let p = 0; p < this.playerCount; p++) {
      const inp = this._getInputForTick(p, t);
      this.simulatedInputs[p].set(t, { keys: inp.keys, aimX: inp.aimX, aimY: inp.aimY });
      this.sim.setInput(p, inp.keys, inp.aimX, inp.aimY);
    }

    const hash = this.sim.step();
    this.currentTick = t + 1;
    this.hashes.set(this.currentTick, hash);

    // Update confirmedTick & prune old history
    this._updateConfirmedTick();
    if (this.currentTick % 60 === 0) {
      this._pruneOldHistory();
    }
    return hash;
  }

  _updateConfirmedTick() {
    while (this.confirmedTick + 1 < this.currentTick) {
      const next = this.confirmedTick + 1;
      let allConfirmed = true;
      for (let p = 0; p < this.playerCount; p++) {
        if (this.botController && p !== this.localPlayerId) continue;
        const entry = this.inputs[p].get(next);
        if (!entry || !entry.confirmed) {
          allConfirmed = false;
          break;
        }
      }
      if (allConfirmed) {
        this.confirmedTick = next;
      } else {
        break;
      }
    }
  }

  _pruneOldHistory() {
    const cutoff = this.currentTick - SNAPSHOT_RING_SIZE;
    if (cutoff <= 0) return;
    for (let p = 0; p < this.playerCount; p++) {
      for (const k of this.inputs[p].keys()) {
        if (k < cutoff) this.inputs[p].delete(k);
      }
      for (const k of this.simulatedInputs[p].keys()) {
        if (k < cutoff) this.simulatedInputs[p].delete(k);
      }
    }
    for (const k of this.hashes.keys()) {
      if (k < cutoff) this.hashes.delete(k);
    }
  }

  verifyRemoteChecksum(tick, remoteHash) {
    const localHash = this.hashes.get(tick);
    if (localHash === undefined) return true;
    if ((localHash >>> 0) !== (remoteHash >>> 0)) {
      this.desyncCount++;
      return false;
    }
    return true;
  }
}
