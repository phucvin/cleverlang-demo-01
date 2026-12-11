// puter.peer Star-Relay Transport for Option B Rollback Multiplayer
// Compact binary protocol for 60 Hz input bundles + JSON for lobby/control/checksums.

const MSG_INPUT = 1;
const MSG_CHECKSUM = 2;

export function encodeInputPacket(playerId, bundle) {
  // Header: [type:u8, playerId:u8, count:u8, reserved:u8] = 4 bytes
  // Per entry: [tick:u32, keys:u32, aimX:u16, aimY:u16] = 12 bytes
  const count = Math.min(bundle.length, 8);
  const buf = new ArrayBuffer(4 + count * 12);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_INPUT);
  dv.setUint8(1, playerId & 0xff);
  dv.setUint8(2, count & 0xff);
  dv.setUint8(3, 0);
  for (let i = 0; i < count; i++) {
    const off = 4 + i * 12;
    const e = bundle[i];
    dv.setUint32(off, e.tick >>> 0, true);
    dv.setUint32(off + 4, e.keys >>> 0, true);
    dv.setUint16(off + 8, Math.max(0, Math.min(65535, e.aimX | 0)), true);
    dv.setUint16(off + 10, Math.max(0, Math.min(65535, e.aimY | 0)), true);
  }
  return buf;
}

export function decodeBinaryPacket(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength < 4) return null;
  const type = dv.getUint8(0);
  if (type === MSG_INPUT) {
    const playerId = dv.getUint8(1);
    const count = dv.getUint8(2);
    const entries = [];
    for (let i = 0; i < count; i++) {
      const off = 4 + i * 12;
      if (off + 12 > buf.byteLength) break;
      entries.push({
        tick: dv.getUint32(off, true),
        keys: dv.getUint32(off + 4, true),
        aimX: dv.getUint16(off + 8, true),
        aimY: dv.getUint16(off + 10, true),
      });
    }
    return { type: "input", playerId, entries };
  }
  if (type === MSG_CHECKSUM && buf.byteLength >= 12) {
    return {
      type: "checksum",
      playerId: dv.getUint8(1),
      tick: dv.getUint32(4, true),
      hash: dv.getUint32(8, true),
    };
  }
  return null;
}

export function encodeChecksumPacket(playerId, tick, hash) {
  const buf = new ArrayBuffer(12);
  const dv = new DataView(buf);
  dv.setUint8(0, MSG_CHECKSUM);
  dv.setUint8(1, playerId & 0xff);
  dv.setUint32(4, tick >>> 0, true);
  dv.setUint32(8, hash >>> 0, true);
  return buf;
}

export class PuterPeerNet {
  constructor(callbacks) {
    this.cb = callbacks; // onRoster, onStart, onInput, onChecksum, onStatus, onRtt
    this.role = "offline"; // "offline" | "host" | "client"
    this.server = null;
    this.clientConn = null;
    this.peers = new Map(); // playerId -> { conn, name }
    this.localPlayerId = 0;
    this.localName = "Player 1";
    this.inviteCode = "";
    this.roster = []; // [{ id, name }]
    this.rttMs = 0;
    this._pingTimer = null;
  }

  _requirePuterPeer() {
    if (typeof window === "undefined" || !window.puter || !window.puter.peer) {
      throw new Error("Puter.js peer API is not loaded. Make sure js.puter.com/v2/ is reachable.");
    }
  }

  async hostSession(playerName) {
    this._requirePuterPeer();
    this.disconnect();
    this.role = "host";
    this.localPlayerId = 0;
    this.localName = playerName || "Host";
    this.roster = [{ id: 0, name: this.localName }];

    this.cb.onStatus?.("Starting Puter peer server...");
    const server = await window.puter.peer.serve();
    this.server = server;
    this.inviteCode = server.inviteCode || server.code || "";
    this.cb.onRoster?.(this.roster, this.inviteCode);
    this.cb.onStatus?.(`Hosting room ${this.inviteCode}`);

    server.addEventListener("connection", (event) => {
      const conn = event.conn;
      const user = event.user;
      const slot = this._allocSlot();
      if (slot === -1) {
        try {
          conn.send(JSON.stringify({ type: "full" }));
          conn.close?.();
        } catch {}
        return;
      }

      const name = user?.username || `Player ${slot + 1}`;
      this.peers.set(slot, { conn, name });

      const onOpen = () => {
        this._rebuildRoster();
        this._sendJson(conn, {
          type: "welcome",
          playerId: slot,
          roster: this.roster,
        });
        this._broadcastJson({ type: "roster", roster: this.roster }, slot);
        this.cb.onRoster?.(this.roster, this.inviteCode);
      };

      conn.addEventListener("open", onOpen);
      if (conn.readyState === "open") onOpen();

      conn.addEventListener("message", async (msg) => {
        await this._handleHostMessage(slot, msg.data);
      });

      const onClose = () => {
        this.peers.delete(slot);
        this._rebuildRoster();
        this._broadcastJson({ type: "roster", roster: this.roster });
        this.cb.onRoster?.(this.roster, this.inviteCode);
      };
      conn.addEventListener("close", onClose);
      conn.addEventListener("error", onClose);
    });

    this._startPingLoop();
    return this.inviteCode;
  }

  async joinSession(inviteCode, playerName) {
    this._requirePuterPeer();
    this.disconnect();
    this.role = "client";
    this.inviteCode = inviteCode.trim();
    this.localName = playerName || "Guest";

    this.cb.onStatus?.(`Connecting to ${this.inviteCode}...`);
    const conn = await window.puter.peer.connect(this.inviteCode);
    this.clientConn = conn;

    conn.addEventListener("open", () => {
      this._sendJson(conn, { type: "hello", name: this.localName });
      this.cb.onStatus?.(`Connected to ${this.inviteCode} — waiting for host`);
    });

    conn.addEventListener("message", async (msg) => {
      await this._handleClientMessage(msg.data);
    });

    conn.addEventListener("close", () => {
      this.cb.onStatus?.("Disconnected from host");
    });

    this._startPingLoop();
  }

  startMatch(seed, mode) {
    if (this.role !== "host") return;
    const payload = {
      type: "start",
      seed: seed >>> 0,
      mode: mode | 0,
      playerCount: this.roster.length,
      roster: this.roster,
    };
    this._broadcastJson(payload);
    this.cb.onStart?.(payload);
  }

  sendInputBundle(playerId, bundle) {
    if (this.role === "offline" || bundle.length === 0) return;
    const pkt = encodeInputPacket(playerId, bundle);
    if (this.role === "host") {
      for (const { conn } of this.peers.values()) {
        this._safeSend(conn, pkt);
      }
    } else if (this.clientConn) {
      this._safeSend(this.clientConn, pkt);
    }
  }

  sendChecksum(playerId, tick, hash) {
    if (this.role === "offline") return;
    const pkt = encodeChecksumPacket(playerId, tick, hash);
    if (this.role === "host") {
      for (const { conn } of this.peers.values()) {
        this._safeSend(conn, pkt);
      }
    } else if (this.clientConn) {
      this._safeSend(this.clientConn, pkt);
    }
  }

  disconnect() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    for (const { conn } of this.peers.values()) {
      try { conn.close?.(); } catch {}
    }
    this.peers.clear();
    if (this.clientConn) {
      try { this.clientConn.close?.(); } catch {}
      this.clientConn = null;
    }
    if (this.server) {
      try { this.server.close?.(); } catch {}
      this.server = null;
    }
    this.role = "offline";
    this.inviteCode = "";
    this.roster = [];
    this.rttMs = 0;
  }

  _allocSlot() {
    for (let id = 1; id < 4; id++) {
      if (!this.peers.has(id)) return id;
    }
    return -1;
  }

  _rebuildRoster() {
    const list = [{ id: 0, name: this.localName }];
    for (const [id, p] of [...this.peers.entries()].sort((a, b) => a[0] - b[0])) {
      list.push({ id, name: p.name });
    }
    this.roster = list;
  }

  _safeSend(conn, data) {
    try {
      conn.send(data);
    } catch {}
  }

  _sendJson(conn, obj) {
    this._safeSend(conn, JSON.stringify(obj));
  }

  _broadcastJson(obj, excludeId = -1) {
    const str = JSON.stringify(obj);
    for (const [id, { conn }] of this.peers.entries()) {
      if (id !== excludeId) this._safeSend(conn, str);
    }
  }

  async _normalizeBinary(data) {
    if (data instanceof ArrayBuffer) return data;
    if (ArrayBuffer.isView(data)) {
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      return await data.arrayBuffer();
    }
    return null;
  }

  async _handleHostMessage(fromSlot, data) {
    if (typeof data === "string") {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.type === "hello" && msg.name) {
        const peer = this.peers.get(fromSlot);
        if (peer) peer.name = String(msg.name).slice(0, 18);
        this._rebuildRoster();
        this._broadcastJson({ type: "roster", roster: this.roster });
        this.cb.onRoster?.(this.roster, this.inviteCode);
      } else if (msg.type === "ping") {
        const peer = this.peers.get(fromSlot);
        if (peer) this._sendJson(peer.conn, { type: "pong", t: msg.t });
      } else if (msg.type === "pong") {
        this.rttMs = Math.round(performance.now() - msg.t);
        this.cb.onRtt?.(this.rttMs);
      }
      return;
    }

    const buf = await this._normalizeBinary(data);
    if (!buf) return;
    const pkt = decodeBinaryPacket(buf);
    if (!pkt) return;

    // Relay binary packet to all other connected peers (star topology)
    for (const [id, { conn }] of this.peers.entries()) {
      if (id !== fromSlot) this._safeSend(conn, buf);
    }

    if (pkt.type === "input") {
      for (const e of pkt.entries) {
        this.cb.onInput?.(fromSlot, e.tick, e.keys, e.aimX, e.aimY);
      }
    } else if (pkt.type === "checksum") {
      this.cb.onChecksum?.(fromSlot, pkt.tick, pkt.hash);
    }
  }

  async _handleClientMessage(data) {
    if (typeof data === "string") {
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.type === "welcome") {
        this.localPlayerId = msg.playerId;
        this.roster = msg.roster || [];
        this.cb.onRoster?.(this.roster, this.inviteCode);
      } else if (msg.type === "roster") {
        this.roster = msg.roster || [];
        this.cb.onRoster?.(this.roster, this.inviteCode);
      } else if (msg.type === "start") {
        this.cb.onStart?.(msg);
      } else if (msg.type === "full") {
        this.cb.onStatus?.("Room is full (max 4 players)");
      } else if (msg.type === "ping") {
        if (this.clientConn) this._sendJson(this.clientConn, { type: "pong", t: msg.t });
      } else if (msg.type === "pong") {
        this.rttMs = Math.round(performance.now() - msg.t);
        this.cb.onRtt?.(this.rttMs);
      }
      return;
    }

    const buf = await this._normalizeBinary(data);
    if (!buf) return;
    const pkt = decodeBinaryPacket(buf);
    if (!pkt) return;

    if (pkt.type === "input") {
      for (const e of pkt.entries) {
        this.cb.onInput?.(pkt.playerId, e.tick, e.keys, e.aimX, e.aimY);
      }
    } else if (pkt.type === "checksum") {
      this.cb.onChecksum?.(pkt.playerId, pkt.tick, pkt.hash);
    }
  }

  _startPingLoop() {
    this._pingTimer = setInterval(() => {
      const now = performance.now();
      if (this.role === "client" && this.clientConn) {
        this._sendJson(this.clientConn, { type: "ping", t: now });
      } else if (this.role === "host") {
        const first = this.peers.values().next().value;
        if (first) this._sendJson(first.conn, { type: "ping", t: now });
      }
    }, 1500);
  }
}
