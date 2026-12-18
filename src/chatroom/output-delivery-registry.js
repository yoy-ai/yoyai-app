// output-delivery-registry.js — [W306 2026-11-02] DELIVERY REGISTRY
//
// WHY (mission m-chatlink-rnd-20261024, Chat Link v2, W306):
//   The desktop pushes every AI output to N phone rooms and historically
//   collapsed the result into ONE boolean (anySuccess). A reply that reached
//   room A but silently died in room B (relay answers HTTP 200 {sent:0} for a
//   dead room — R5 evidence, yoy-link-delivery.js) was reported as "success".
//   Boss's rule for v2: 唔准扮成功 — never fake success.
//
// WHAT: a rolling registry of outgoing outputs. Each entry has ONE channel per
//   target room. Channels are marked ✓ (ok=true) or ✗ (ok=false) by the sender.
//   A channel that is never marked fails by TTL expiry (pending ≠ delivered).
//   When an entry is finalized with any channel ✗/expired, it is flagged
//   deliveryFailed, persisted to disk (survives restart), and the
//   onDeliveryFailed callback fires once — the caller turns that into
//   logger.warn + renderer event + best-effort phone notice.
//
// Pure module on purpose: fs only, no electron, no network — fully unit-testable.

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const path = require("path");

const DEFAULT_TTL_MS = 15000; // channel silent this long after begin = failed
const MAX_LIVE_ENTRIES = 200; // rolling window of live entries
const MAX_PERSISTED_FAILURES = 50; // DELIVERY_FAILED ledger cap on disk

class OutputDeliveryRegistry {
  /**
   * @param {{ttlMs?:number, persistPath?:string|null, onDeliveryFailed?:(summary:object)=>void}} [opts]
   */
  constructor(opts = {}) {
    this.ttlMs = opts.ttlMs && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_TTL_MS;
    this.persistPath = opts.persistPath || null;
    this.onDeliveryFailed = typeof opts.onDeliveryFailed === "function" ? opts.onDeliveryFailed : null;
    this._entries = new Map(); // rid → entry
    this._loadPersisted();
  }

  /**
   * Open a registry entry for one outgoing output.
   * @param {{kind?:string, preview?:string, channels?:string[]}} [spec]
   * @returns {string} rid (registry id)
   */
  begin(spec = {}) {
    const rid = "dly_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
    const entry = {
      rid,
      kind: spec.kind || "output",
      preview: String(spec.preview || "").slice(0, 80),
      beganAt: Date.now(),
      settled: false,
      deliveryFailed: false,
      channels: new Map(), // channel → { ok, at, detail }
    };
    for (const ch of spec.channels || []) entry.channels.set(String(ch), { ok: null, at: null, detail: "" });
    this._entries.set(rid, entry);
    this._prune();
    return rid;
  }

  /**
   * Mark one channel of an entry.
   * @returns {boolean} false when rid unknown (entry already pruned)
   */
  mark(rid, channel, ok, detail = "") {
    const e = this._entries.get(rid);
    if (!e) return false;
    const ch = String(channel);
    if (!e.channels.has(ch)) e.channels.set(ch, { ok: null, at: null, detail: "" });
    const c = e.channels.get(ch);
    c.ok = !!ok;
    c.at = Date.now();
    c.detail = String(detail || "").slice(0, 200);
    return true;
  }

  /**
   * Snapshot one entry.
   * Channel ok: true = delivered, false = failed (explicit ✗ OR null past ttl),
   * null = still in flight (not yet ttl-expired).
   * allOk is false the moment any channel is definitively false; pending
   * channels do NOT fail the entry until they expire.
   * @returns {null|{rid:string, preview:string, allOk:boolean, channels:Array<{channel:string, ok:boolean|null, detail:string}>}}
   */
  summary(rid, now = Date.now()) {
    const e = this._entries.get(rid);
    if (!e) return null;
    let allOk = true;
    const channels = [];
    for (const [ch, c] of e.channels) {
      let state;
      if (c.ok === true) state = true;
      else if (c.ok === false) state = false;
      else state = now - e.beganAt > this.ttlMs ? false : null; // pending → expired
      if (state === false) allOk = false;
      channels.push({ channel: ch, ok: state, detail: c.detail });
    }
    return { rid: e.rid, kind: e.kind, preview: e.preview, allOk, channels };
  }

  /**
   * Close an entry. If any channel is ✗/expired → deliveryFailed = true,
   * persist the failure ledger, fire onDeliveryFailed ONCE.
   * @returns {object|null} the final summary (null when rid unknown)
   */
  finalize(rid, now = Date.now()) {
    const e = this._entries.get(rid);
    if (!e) return null;
    e.settled = true;
    const s = this.summary(rid, now);
    if (s && !s.allOk) {
      e.deliveryFailed = true;
      this._persist();
      if (this.onDeliveryFailed) {
        try {
          this.onDeliveryFailed(s);
        } catch (_) {
          console.debug(
            "[W306 registry] onDeliveryFailed callback threw:",
            _ && _.message,
          ); /* never break the sender */
        }
      }
    }
    return s;
  }

  /** Entries flagged DELIVERY_FAILED (loaded + this session). */
  failures() {
    const out = [];
    for (const e of this._entries.values()) {
      if (!e.deliveryFailed) continue;
      const s = this.summary(e.rid);
      if (s) out.push(s);
    }
    return out;
  }

  _prune() {
    const keys = [...this._entries.keys()];
    while (keys.length > MAX_LIVE_ENTRIES) this._entries.delete(keys.shift());
  }

  /** Load the DELIVERY_FAILED ledger from disk so failures survive a restart. */
  _loadPersisted() {
    if (!this.persistPath) return;
    try {
      if (!chatroomFs.existsSync(this.persistPath)) return;
      const arr = JSON.parse(chatroomFs.readFileSync(this.persistPath, "utf8"));
      if (!Array.isArray(arr)) return;
      for (const raw of arr.slice(-MAX_PERSISTED_FAILURES)) {
        if (!raw || typeof raw.rid !== "string") continue;
        const e = {
          rid: raw.rid,
          kind: raw.kind || "output",
          preview: String(raw.preview || "").slice(0, 80),
          beganAt: raw.beganAt || Date.now(),
          settled: true,
          deliveryFailed: true, // ledger only ever holds failures
          channels: new Map(),
        };
        for (const c of raw.channels || []) {
          e.channels.set(String(c.channel), {
            ok: c.ok === true,
            at: raw.beganAt || null,
            detail: String(c.detail || ""),
          });
        }
        this._entries.set(e.rid, e);
      }
    } catch (_) {
      console.debug("[W306 registry] failed ledger unreadable — starting clean:", _ && _.message);
    }
  }

  /** Persist ONLY failures (the ledger); successes stay in memory. */
  _persist() {
    if (!this.persistPath) return;
    try {
      const out = [];
      for (const e of this._entries.values()) {
        if (!e.deliveryFailed) continue;
        const s = this.summary(e.rid);
        out.push({
          rid: e.rid,
          kind: e.kind,
          preview: e.preview,
          beganAt: e.beganAt,
          deliveryFailed: true,
          channels: s ? s.channels.map((c) => ({ channel: c.channel, ok: c.ok, detail: c.detail })) : [],
        });
      }
      chatroomFs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      chatroomFs.writeFileSync(this.persistPath, JSON.stringify(out.slice(-MAX_PERSISTED_FAILURES), null, 1));
    } catch (_) {
      console.debug("[W306 registry] ledger persist failed (in-memory only):", _ && _.message);
    }
  }
}

module.exports = { OutputDeliveryRegistry, DEFAULT_TTL_MS };
