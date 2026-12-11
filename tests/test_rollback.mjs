import fs from "node:fs";
import assert from "node:assert/strict";
import { CleverSim, KEY_UP, KEY_DOWN, KEY_LEFT, KEY_RIGHT, KEY_FIRE, KEY_DASH } from "../web/sim.js";
import { RollbackEngine } from "../web/rollback.js";
import { encodeInputPacket, encodeChecksumPacket, decodeBinaryPacket } from "../web/net.js";

const wasmBytes = fs.readFileSync(new URL("../web/game.wasm", import.meta.url));

async function makePeer(localId, mode, seed) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const sim = new CleverSim(instance);
  const rb = new RollbackEngine(sim);
  rb.reset(seed, mode, 2, localId, 2);
  return { sim, rb };
}

function scriptedInput(playerId, tick) {
  let keys = 0;
  if (playerId === 0) {
    if ((tick % 60) < 30) keys |= KEY_RIGHT;
    else keys |= KEY_LEFT;
    if ((tick % 40) < 20) keys |= KEY_DOWN;
    if ((tick % 12) < 6) keys |= KEY_FIRE;
    if (tick % 90 === 10) keys |= KEY_DASH;
    return { keys, aimX: 500 + (tick % 200), aimY: 250 + (tick % 150) };
  } else {
    if ((tick % 50) < 25) keys |= KEY_LEFT;
    else keys |= KEY_RIGHT;
    if ((tick % 35) < 18) keys |= KEY_UP;
    if ((tick % 10) < 5) keys |= KEY_FIRE;
    if (tick % 80 === 25) keys |= KEY_DASH;
    return { keys, aimX: 300 - (tick % 120), aimY: 380 - (tick % 120) };
  }
}

async function testMode(modeName, mode) {
  const seed = 0xdeadbeef;
  const p0 = await makePeer(0, mode, seed);
  const p1 = await makePeer(1, mode, seed);

  // Delayed packet queues: { deliverAtTick, pkt }
  const qTo0 = [];
  const qTo1 = [];
  const TICKS = 240;

  for (let t = 0; t < TICKS; t++) {
    // Deliver packets scheduled for tick t
    for (let i = qTo0.length - 1; i >= 0; i--) {
      if (qTo0[i].deliverAt <= t) {
        const decoded = decodeBinaryPacket(qTo0[i].buf);
        for (const e of decoded.entries) {
          p0.rb.receiveRemoteInput(decoded.playerId, e.tick, e.keys, e.aimX, e.aimY);
        }
        qTo0.splice(i, 1);
      }
    }
    for (let i = qTo1.length - 1; i >= 0; i--) {
      if (qTo1[i].deliverAt <= t) {
        const decoded = decodeBinaryPacket(qTo1[i].buf);
        for (const e of decoded.entries) {
          p1.rb.receiveRemoteInput(decoded.playerId, e.tick, e.keys, e.aimX, e.aimY);
        }
        qTo1.splice(i, 1);
      }
    }

    const in0 = scriptedInput(0, t);
    const in1 = scriptedInput(1, t);
    const pkt0 = p0.rb.recordLocalInput(in0.keys, in0.aimX, in0.aimY);
    const pkt1 = p1.rb.recordLocalInput(in1.keys, in1.aimX, in1.aimY);

    // Simulate 3-8 frame network jitter
    const lat01 = 3 + (t % 6);
    const lat10 = 4 + ((t * 3) % 5);
    qTo1.push({ deliverAt: t + lat01, buf: encodeInputPacket(0, pkt0.bundle) });
    qTo0.push({ deliverAt: t + lat10, buf: encodeInputPacket(1, pkt1.bundle) });

    p0.rb.advanceTick();
    p1.rb.advanceTick();
  }

  // Drain all remaining in-flight packets
  for (const item of qTo0) {
    const decoded = decodeBinaryPacket(item.buf);
    for (const e of decoded.entries) {
      p0.rb.receiveRemoteInput(decoded.playerId, e.tick, e.keys, e.aimX, e.aimY);
    }
  }
  for (const item of qTo1) {
    const decoded = decodeBinaryPacket(item.buf);
    for (const e of decoded.entries) {
      p1.rb.receiveRemoteInput(decoded.playerId, e.tick, e.keys, e.aimX, e.aimY);
    }
  }

  // Verify checksum packet round-trip
  const csBuf = encodeChecksumPacket(0, TICKS, p0.sim.stateHash());
  const cs = decodeBinaryPacket(csBuf);
  assert.equal(cs.type, "checksum");
  assert.equal(cs.tick, TICKS);
  assert.equal(cs.hash, p0.sim.stateHash());

  // Assert rollbacks happened AND final hashes & full linear memory match bit-for-bit!
  assert.ok(p0.rb.rollbackCount > 0, `${modeName}: expected rollbacks on peer 0`);
  assert.ok(p1.rb.rollbackCount > 0, `${modeName}: expected rollbacks on peer 1`);
  assert.equal(
    p0.sim.stateHash(),
    p1.sim.stateHash(),
    `${modeName}: final state hashes must match bit-for-bit after rollback convergence`
  );
  assert.deepEqual(
    Array.from(p0.sim.view),
    Array.from(p1.sim.view),
    `${modeName}: entire 6,400-byte Wasm state must match word-for-word`
  );

  console.log(
    `PASS [${modeName}]: ${TICKS} ticks · P0 rollbacks=${p0.rb.rollbackCount} (max ${p0.rb.maxRollbackDepth}f) · P1 rollbacks=${p1.rb.rollbackCount} (max ${p1.rb.maxRollbackDepth}f) · converged hash=0x${p0.sim.stateHash().toString(16).padStart(8, "0")}`
  );
}

await testMode("PvP Deathmatch", 0);
await testMode("Co-op Wave Survival", 1);
