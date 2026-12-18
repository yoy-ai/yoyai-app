// yoy-link-room-health.js — [#1249] room-level delivery circuit breaker
//
// A per-output failure ledger cannot stop a stale room from accepting new work.
// This pure state machine turns repeated confirmed delivery failures into a
// temporary dead-room state. A real phone reconnect clears it.

const DEFAULT_FAILURE_THRESHOLD = 3;

class YoyLinkRoomHealth {
  constructor(opts = {}) {
    this.failureThreshold = Number.isInteger(opts.failureThreshold) && opts.failureThreshold > 0
      ? opts.failureThreshold
      : DEFAULT_FAILURE_THRESHOLD;
    this._rooms = new Map();
  }

  recordDelivery(token, delivered, detail = "") {
    const key = String(token || "");
    if (!key) return { dead: false, changed: false, failures: 0 };
    const room = this._rooms.get(key) || { failures: 0, dead: false, lastDetail: "", changedAt: 0 };
    const wasDead = room.dead;
    if (delivered) {
      room.failures = 0;
      room.dead = false;
    } else {
      room.failures += 1;
      room.lastDetail = String(detail || "").slice(0, 160);
      if (room.failures >= this.failureThreshold) room.dead = true;
    }
    room.changedAt = Date.now();
    this._rooms.set(key, room);
    return {
      token: key,
      dead: room.dead,
      changed: room.dead !== wasDead,
      failures: room.failures,
      detail: room.lastDetail,
    };
  }

  markReconnected(token) {
    const key = String(token || "");
    if (!key) return false;
    const room = this._rooms.get(key);
    if (!room) return false;
    const changed = room.dead || room.failures > 0;
    this._rooms.delete(key);
    return changed;
  }

  isDead(token) {
    return Boolean(this._rooms.get(String(token || ""))?.dead);
  }

  get(token) {
    const room = this._rooms.get(String(token || ""));
    return room ? { ...room } : { failures: 0, dead: false, lastDetail: "", changedAt: 0 };
  }
}

module.exports = { YoyLinkRoomHealth, DEFAULT_FAILURE_THRESHOLD };
