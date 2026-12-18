/**
 * YOY Repeat Guard — loop-breaker for identical failing tool calls
 * ──────────────────────────────────────────────────────────────────────────
 * E4/E5 audit finding: the agent repeated the SAME tool+args call up to 136×
 * in a row with zero progress (photo discovery scans, render retries, shell
 * typo re-tries). Each repeat burns a full LLM round-trip + tool latency.
 *
 * This guard fingerprints (toolName + stable(args)) and counts CONSECUTIVE
 * identical FAILURES. At the threshold it blocks the call BEFORE execution and
 * returns a directive to change strategy — breaking the loop at its source
 * instead of after the fact.
 *
 * Design notes:
 *  • Success resets the streak for that signature (progress = allow).
 *  • Only consecutive failures trip it — interleaved different calls are fine.
 *  • Zero dependencies, never throws, cheap O(window) memory.
 */

// [2026-09-24] Cross-agent loop propagation — trips are published to the
// shared hub so other instances (and future restarts) inherit the warning.
// [W1110-A136] Bounded observability for the two recovered failures below.
// Both are deliberately non-fatal (the guard keeps working without them), but
// "non-fatal" is not the same as "invisible": before this, both the absence of
// pattern-hub and the degradation of fingerprinting were unrecoverable from logs.
//
// warn-once per process: _fingerprint() runs on every tool call, so a payload
// shape that always fails to serialise must not emit a line per call.
//
// The caught error object is never inspected — a hostile getter cannot throw
// inside these handlers.
const _repeatGuardFailures = { hubLoad: 0, fingerprintFallback: 0 };

let _publishPattern = null;
try {
  _publishPattern = require("./pattern-hub.js").publishPatterns;
} catch (_) {
  // Guard still trips locally; only cross-agent/restart propagation is gone.
  _repeatGuardFailures.hubLoad += 1;
  if (_repeatGuardFailures.hubLoad === 1) {
    console.warn("[repeat-guard] pattern-hub unavailable — cross-agent loop propagation disabled (local tripping unaffected; warned once per process)");
  }
}

const DEFAULTS = {
  threshold: 3,   // 3 identical consecutive failures → block
  window: 20,     // remember last N fingerprints
};

/** Deterministic, cheap, order-stable stringify (handles nested objects/arrays). */
function stableStringify(value, depth = 0) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (depth > 6) return '"[deep]"';
  if (Array.isArray(value)) return "[" + value.map((v) => stableStringify(v, depth + 1)).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k], depth + 1)).join(",") + "}";
}

/** FNV-1a 32-bit hash → short stable fingerprint. */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(36);
}

class RepeatGuard {
  constructor(options = {}) {
    this.threshold = options.threshold || DEFAULTS.threshold;
    this.window = options.window || DEFAULTS.window;
    this.dataDir = options.dataDir || null; // [2026-09-24] enables hub publish
    this._history = [];          // [{ sig, failed }]
    this._streak = new Map();    // sig -> consecutive failure count
    this._lastTripped = null;    // { toolName, count, at }
  }

  _fingerprint(toolName, args) {
    let a = "";
    try {
      a = stableStringify(args || {});
    } catch (_) {
      // Circular refs / BigInt / hostile toJSON. Behaviour below is byte-identical
      // to before (same fallback, same fingerprint) — only the trail is new.
      //
      // The degradation matters: String(args) on a plain object is always
      // "[object Object]", so every unserialisable payload for the SAME tool
      // collapses onto one fingerprint. Three unrelated failures of that tool
      // then look like a repeat streak and the guard blocks a call it has never
      // actually seen before. This counter is the only way to know it happened.
      _repeatGuardFailures.fingerprintFallback += 1;
      if (_repeatGuardFailures.fingerprintFallback === 1) {
        console.warn("[repeat-guard] args not serialisable for tool \"" + String(toolName || "?") + "\" — fingerprint degraded to a shared coarse value, repeat detection may over-trip (warned once per process; further occurrences only counted)");
      }
      a = String(args);
    }
    if (a.length > 600) a = a.slice(0, 600); // keep hashing cheap on huge payloads
    return hash(String(toolName || "?") + "|" + a);
  }

  /** Called BEFORE execution. Returns { tripped, count, fingerprint }. */
  preCheck(toolName, args) {
    const sig = this._fingerprint(toolName, args);
    const count = this._streak.get(sig) || 0;
    return { tripped: count >= this.threshold, count, fingerprint: sig };
  }

  /** Called AFTER execution with the result object. */
  record(toolName, args, result) {
    const sig = this._fingerprint(toolName, args);
    const failed = !result || result.success === false;

    this._history.push({ sig, failed });
    if (this._history.length > this.window) this._history.shift();

    if (failed) {
      const next = (this._streak.get(sig) || 0) + 1;
      this._streak.set(sig, next);
      if (next >= this.threshold) {
        this._lastTripped = { toolName, count: next, at: Date.now() };
        // Publish the loop as an institutional pattern (best-effort).
        if (_publishPattern && this.dataDir) {
          try {
            _publishPattern(this.dataDir, [{
              signature: "tool-loop:" + String(toolName || "?"),
              dimension: "tool-loop",
              severity: "high",
              count: next,
              firstSeen: Date.now(),
              lastSeen: Date.now(),
              examples: ["identical failing call repeated " + next + "×"],
            }]);
          } catch (_) { /* best-effort */ }
        }
      }
      return next;
    }
    // Success = real progress → clear the streak for this signature.
    this._streak.delete(sig);
    this._lastTripped = null;
    return 0;
  }

  /** Clear everything (new task / user turn boundary). */
  reset() {
    this._history = [];
    this._streak.clear();
    this._lastTripped = null;
  }

  stats() {
    return {
      tracked: this._streak.size,
      maxStreak: this._streak.size ? Math.max(...this._streak.values()) : 0,
      lastTripped: this._lastTripped,
      threshold: this.threshold,
    };
  }
}

// Shared singleton — used by the central tool dispatch funnel.
const shared = new RepeatGuard();

module.exports = { RepeatGuard, shared, hash, DEFAULTS };
