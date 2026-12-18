// echo-guard.js — [W341 2026-11-07] SELF-ECHO GUARD
//
// WHY (incident 2026-11-07, Boss-reported "不停收到自己嘅附件" loop):
//   The relay /api/send broadcast is not direction-aware: a message the DESKTOP
//   posts to a room comes back to the desktop's own role=desktop socket. The
//   echoed frame arrives shaped like a phone message (from:'phone', media present,
//   `name` frequently lost) and _persistPhoneMedia happily copies the bytes into
//   workspace/input/yoy-link/<device>/ — indistinguishable from a real user upload.
//   The AI then treats OUR OWN OUTPUT as a fresh user attachment and answers it,
//   producing another output → another echo → infinite report loop.
//   Measured on 2026-11-07: 33 of the inbound "user attachments" in room
//   29a5c2962cfc were byte-identical (md5) to files this machine had generated.
//
// WHAT: a small rolling registry of sha256 hashes of every media blob we SEND to
//   a phone room. Before persisting an inbound attachment we hash it; a hit means
//   the "upload" is a U-turn of our own output, not user input.
//
// Pure module: crypto + fs + logger only, no electron, no network — unit-testable.
// Never throws. If hashing is unavailable the guard degrades to "not an echo"
// (fail-open on persistence, but the direction/empty-text guards still hold).

const chatroomFs = require("./chatroom-fs");
const { decodeDataUri } = require("./data-uri.js"); // single owner for data: URIs (T2-BC wave-15)

const crypto = require("crypto");
const logger = require("../runtime/logger.js");

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // 12h — an echo lands within seconds, 12h is generous
const MAX_ENTRIES = 400;

// Bounded owner for the URL-ref byte-fetch degrade (w1116 empty-catch class,
// 2026-11-17 beat): the catch used to be comment-only, so a persistently
// failing fetch silently degraded echo detection to URL-string-only with zero
// signal anywhere. First 3 failures per process log once each; after that the
// degrade is silent-by-design (a dead relay URL would otherwise spam every
// outbound send). The URL registry stays authoritative either way.
const _refFetchFailures = new Map();
function _noteRefFetchFailure(e, url) {
  const key = String(url || "?").slice(0, 80);
  const n = (_refFetchFailures.get(key) || 0) + 1;
  _refFetchFailures.set(key, n);
  if (n <= 3) {
    logger.debug(
      "[EchoGuard] URL-ref byte fetch failed (" + n + ", url=" + key + "):" +
        (e?.message || String(e).slice(0, 80))
    );
  }
}

class EchoGuard {
  constructor(opts = {}) {
    this.ttlMs = opts.ttlMs && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_TTL_MS;
    this.max = opts.max && opts.max > 0 ? opts.max : MAX_ENTRIES;
    this._map = new Map(); // sha256 -> ts (insertion ordered, oldest first)
    this._urlMap = new Map(); // normalized URL -> ts
  }

  /** Hash a Buffer. Returns null when the input is unusable. */
  static hash(buf) {
    try {
      if (!buf || !buf.length) return null;
      return crypto.createHash("sha256").update(buf).digest("hex");
    } catch (_) {
      return null;
    }
  }

  /** Remember bytes we are about to hand to a phone room. */
  record(buf) {
    const h = EchoGuard.hash(buf);
    if (!h) return null;
    this._map.delete(h);
    this._map.set(h, Date.now());
    this._prune();
    return h;
  }

  /** True when these exact bytes were sent out by us within the TTL window. */
  isEcho(buf) {
    const h = EchoGuard.hash(buf);
    if (!h) return false;
    const ts = this._map.get(h);
    if (!ts) return false;
    if (Date.now() - ts > this.ttlMs) {
      this._map.delete(h);
      return false;
    }
    return true;
  }

  recordUrl(url) {
    if (!/^https?:\/\//i.test(String(url || ""))) return null;
    const key = String(url);
    this._urlMap.delete(key);
    this._urlMap.set(key, Date.now());
    this._prune();
    return key;
  }

  isEchoUrl(url) {
    const key = String(url || "");
    if (!/^https?:\/\//i.test(key)) return false;
    const ts = this._urlMap.get(key);
    if (!ts) return false;
    if (Date.now() - ts > this.ttlMs) { this._urlMap.delete(key); return false; }
    return true;
  }

  async recordRef(ref, opts = {}) {
    try {
      const value = String(ref || "");
      if (/^https?:\/\//i.test(value)) {
        this.recordUrl(value);
        try {
          const fetchImpl = opts.fetchImpl || globalThis.fetch;
          if (typeof fetchImpl === "function") {
            const resp = await fetchImpl(value);
            if (resp && resp.ok && typeof resp.arrayBuffer === "function") {
              this.record(Buffer.from(await resp.arrayBuffer()));
            }
          }
        } catch (e) { _noteRefFetchFailure(e, value); /* URL registry remains authoritative */ }
        return null;
      }
      if (/^data:/i.test(value)) {
        const decoded = decodeDataUri(value);
        if (!decoded) return null;
        return this.record(decoded.buf);
      }
      if (value.startsWith("file://") || value.startsWith("/")) {
        try { return this.record(chatroomFs.readFileSync(value.replace(/^file:\/\//i, ""))); } catch (_) { return null; }
      }
      return null;
    } catch (_) { return null; }
  }

  urlSize() { return this._urlMap.size; }

  /** True when a base64 data URI's payload was sent out by us. */
  isEchoDataUri(uri) {
    try {
      const decoded = decodeDataUri(uri || "");
      return decoded ? this.isEcho(decoded.buf) : false;
    } catch (_) {
      return false;
    }
  }

  size() {
    return this._map.size;
  }

  _prune() {
    const cutoff = Date.now() - this.ttlMs;
    for (const [h, ts] of this._map) {
      if (ts >= cutoff && this._map.size <= this.max) break;
      this._map.delete(h);
    }
    for (const [u, ts] of this._urlMap) {
      if (ts >= cutoff && this._urlMap.size <= this.max) break;
      this._urlMap.delete(u);
    }
    while (this._urlMap.size > this.max) {
      const first = this._urlMap.keys().next();
      if (first.done) break;
      this._urlMap.delete(first.value);
    }
    while (this._map.size > this.max) {
      const first = this._map.keys().next();
      if (first.done) break;
      this._map.delete(first.value);
    }
  }
}

// Process-wide singleton: senders and the intake path must share one registry.
const shared = new EchoGuard();

module.exports = { EchoGuard, echoGuard: shared };
