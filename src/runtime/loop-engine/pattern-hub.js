/**
 * YOY Pattern Hub — cross-agent failure-pattern propagation
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL FIX (Boss directive 2026-09-24):
 * "if there is a repeat problem, future agents shouldn't have to go through
 *  the same mistake to learn it."
 *
 * Before: reflection patterns lived ONLY in each instance's own dataDir.
 * A mistake Grace made 3× was invisible to Brian/Eric/David — every agent
 * re-earned the same scar independently.
 *
 * After: every instance PUBLISHES its recurring failure patterns to the shared
 * hub (~/YOY/shared-knowledge/patterns/<instance>.json) and READS everyone
 * else's. A pattern seen 2× by Grace + 1× by Brian is now counted as 3× and
 * injected into BOTH agents' system prompts on their next turn.
 *
 * Design: zero dependencies, never throws, additive-only (no data loss).
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { writeFileAtomicSync } = require("../util/atomic-write");

const MAX_PUBLISHED = 80;
// Static buffer for the bounded sleep in acquireLock (Atomics.wait target).
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

/**
 * [W1109 observability 2026-11-09] The hub's contract is "never throws", which
 * made every degraded path invisible: a corrupt hub file or a rejected write
 * looked exactly like "no patterns yet". Agents then kept repeating mistakes
 * the hub was supposed to propagate — the failure mode this module exists to
 * prevent.
 *
 * Bounded on purpose: one line per failure code per process, hard cap 8 codes,
 * so a hot prompt-build path can never flood the log. Only err.code / err.name
 * is reported — NEVER err.message, which can carry absolute paths or the
 * cross-agent example text this module deliberately masks (D26-F001).
 */
const HUB_WARN_CAP = 8;
const _hubWarned = new Set();

function logError(code, err) {
  // Distinct name is intentional: it is the single bounded exit for every
  // degraded hub path, and calling it IS the handling (never a re-throw: the
  // hub may not break prompt construction).
  if (_hubWarned.has(code) || _hubWarned.size >= HUB_WARN_CAP) return;
  _hubWarned.add(code);
  const tag = err && err.code ? err.code : err && err.name ? err.name : "unknown";
  console.warn(`[pattern-hub] ${code} degraded (${tag}) — continuing best-effort`);
}

/**
 * [D26-F001 2026-10-14] Mask secrets before a pattern example leaves this
 * instance. Examples are raw failure-detail excerpts that get PUBLISHED to the
 * shared cross-agent hub and then injected into EVERY agent's system prompt.
 * OutcomeLearning and PreferenceConsolidator both mask for exactly this reason
 * (R10-F004) — the reflection/hub path was the one unmasked writer left.
 * Acceptance contract: 私人資料不自動變團隊知識.
 */
function maskSecrets(text) {
  return String(text || "")
    .replace(/(sk|pk|rk)-[a-zA-Z0-9_-]{16,}/g, "$1-[REDACTED]")
    .replace(
      /\b(?:api[_-]?key|token|password|secret|bearer)\s*[:=]\s*["']?[^\s"']{8,}/gi,
      (m) => m.split(/[:=]/)[0] + "=[REDACTED]",
    )
    .replace(/\beyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g, "[JWT-REDACTED]");
}

/**
 * Resolve the shared pattern hub directory.
 * Mirrors the existence-based detection used by paths.js for the learning hub —
 * standard product installs have no hub dir and simply get local-only behaviour.
 */
function resolveHubDir() {
  const candidates = [
    process.env.YOY_PATTERN_HUB,
    path.join(os.homedir(), "YOY", "shared-knowledge", "patterns"),
    path.join(os.homedir(), "YOY", "internal-docs", "agent-patterns"),
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (e) {
      // existsSync only throws on a real fault (EACCES/EIO/ENOTDIR) — never on
      // "not there". Silence here hid a permanently unusable hub candidate.
      logError("hub_dir_probe", e);
    }
  }
  // Default writable location (created on first publish, HQ machines only).
  return candidates[1] || null;
}

/** Derive a stable, filesystem-safe instance id from the data dir. */
function instanceId(dataDir) {
  const base = path.basename(String(dataDir || "unknown")) || "unknown";
  return base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40);
}

/** Normalise a pattern's severity to a numeric weight (higher = worse). */
function severityWeight(severity) {
  const s = String(severity || "").toLowerCase();
  if (s === "critical" || s === "fatal" || s === "blocker") return 4;
  if (s === "high" || s === "error") return 3;
  if (s === "medium" || s === "moderate" || s === "warning") return 2;
  if (s === "low" || s === "minor" || s === "info") return 1;
  return 2; // unknown → treat as medium
}

/**
 * Recurrence threshold is severity-aware.
 * A critical/data-loss pattern must NOT need 3 occurrences before it is
 * surfaced — once is already one time too many.
 */
function recurrenceThreshold(severity) {
  const w = severityWeight(severity);
  if (w >= 4) return 1; // critical → surface immediately
  if (w === 3) return 2; // high → surface on 2nd occurrence
  return 3; // medium/low → classic 3-strike
}

/** True when a pattern has crossed its severity-aware recurrence threshold. */
function isRecurring(pattern) {
  if (!pattern) return false;
  return (pattern.count || 0) >= recurrenceThreshold(pattern.severity);
}

/**
 * Read every instance's published patterns and merge them by signature.
 * Counts are summed so a mistake shared across agents ranks correctly.
 * Returns [] (never throws) when the hub does not exist.
 */
function loadSharedPatterns() {
  const dir = resolveHubDir();
  if (!dir) return [];
  const merged = new Map();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch (e) {
    // Last silent catch in the hub: a real readdir fault (EACCES/EIO/EMFILE)
    // made every peer look pattern-less. Now routes through the shared
    // bounded logError owner — one line per process, code-only (D26-F001).
    logError("hub_readdir", e);
    return [];
  }
  for (const f of files) {
    let arr;
    try {
      arr = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    } catch (e) {
      // A peer's corrupt/unreadable file is skipped (prompt build must survive)
      // but must not be indistinguishable from "that agent has no patterns".
      logError("hub_file_corrupt", e);
      continue;
    }
    if (!Array.isArray(arr)) continue;
    const source = f.replace(/\.json$/, "");
    for (const p of arr) {
      if (!p || typeof p !== "object" || !p.signature) continue;
      const count = Number(p.count) || 0;
      const weight = severityWeight(p.severity);
      const existing = merged.get(p.signature);
      if (existing) {
        existing.count += count;
        if (weight > existing._weight) {
          existing.severity = p.severity;
          existing._weight = weight;
        }
        existing.examples = (existing.examples || []).concat(p.examples || []).slice(0, 3);
      } else {
        merged.set(p.signature, {
          signature: p.signature,
          dimension: p.dimension || "unknown",
          severity: p.severity || "medium",
          count,
          examples: (p.examples || []).slice(0, 3),
          sources: [],
          _weight: weight,
        });
      }
      const rec = merged.get(p.signature);
      if (!rec.sources.includes(source)) rec.sources.push(source);
    }
  }
  // Strip the internal weight marker before returning.
  return [...merged.values()].map((p) => {
    const { _weight, ...rest } = p;
    return rest;
  });
}

/**
 * Publish this instance's patterns to the shared hub.
 * Merges with whatever this instance previously published (no data loss) and
 * caps file size. Never throws.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.increment=false] Opt-in **occurrences++** semantics.
 *   Default (`false`) is the original "higher count wins" merge, byte-identical
 *   for every existing caller (reflection, repeat-guard).
 *
 *   Why the opt-in exists [W1110 A31 2026-11-10]: the default merge is a
 *   MAX, not an increment. A caller that wants "each publish = one occurrence"
 *   had to pre-read the instance file, add 1, and hand the number in — but that
 *   read happens OUTSIDE this module's lock, so N concurrent ticks all read the
 *   same baseline (e.g. 5) and all publish 6. The learned `count` then
 *   under-reports recurrence, and recurrence is exactly what
 *   `getRelevantPatterns` ranks on and what the reroll fence keys off. With
 *   `increment: true` the baseline is re-read INSIDE the lock and each inbound
 *   entry adds one, so concurrent publishers compose instead of collapsing.
 */
/**
 * Bounded synchronous sleep. Was `while (Date.now() < t) {}` — an empty body
 * (eslint no-empty) that burned a full core while the publish lock was held by
 * a peer. Atomics.wait parks the thread for the same 25ms without the spin.
 */
function sleepMs(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, ms);
}

/**
 * Read one hub file into a plain array. A missing file means "this instance has
 * not published yet" (expected, never logged). Any other failure means history
 * that cannot be merged — a cross-agent knowledge drop — so it takes the
 * bounded exit with the caller's code.
 */
function readPatternArray(fp, code) {
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch (e) {
    if (!e || e.code !== "ENOENT") logError(code, e);
    return [];
  }
}

/** Single owner for the ranking rule every write path applies. */
function rankAndCap(patterns) {
  return patterns
    .sort((a, b) => b.count * severityWeight(b.severity) - a.count * severityWeight(a.severity))
    .slice(0, MAX_PUBLISHED);
}

/** Crash-safe write — delegates to the shared atomic-write owner (unique temp + rename). */
function writeHubAtomic(fp, patterns) {
  writeFileAtomicSync(fp, JSON.stringify(patterns, null, 2), "utf8");
}

/** Count inbound occurrences per signature (increment-mode prep). */
function buildInbound(patterns) {
  const inbound = new Map();
  for (const p of patterns) {
    if (!p || !p.signature) continue;
    const e = inbound.get(p.signature);
    if (e) e.times += 1;
    else inbound.set(p.signature, { times: 1, payload: p });
  }
  return inbound;
}

/** Default (non-increment) MAX-merge of already-published + inbound patterns. */
function mergeMaxPatterns(previous, patterns) {
  const bySig = new Map();
  for (const p of previous.concat(patterns)) {
    if (!p || !p.signature) continue;
    const ex = bySig.get(p.signature);
    if (!ex || (Number(p.count) || 0) >= (Number(ex.count) || 0)) {
      bySig.set(p.signature, {
        signature: p.signature,
        dimension: p.dimension || "unknown",
        severity: p.severity || "medium",
        count: Math.max(Number(p.count) || 0, Number(ex && ex.count) || 0),
        firstSeen: p.firstSeen || (ex && ex.firstSeen) || Date.now(),
        lastSeen: p.lastSeen || Date.now(),
        // [D26-F001] Mask every example on the way OUT to the shared hub —
        // no secret may be published cross-agent. 私人資料不自動變團隊知識.
        examples: (p.examples || (ex && ex.examples) || []).slice(0, 3).map(maskSecrets),
      });
    }
  }
  return bySig;
}

/** Occurrences++ against the LOCK-HELD baseline (increment mode). */
function mergeIncrement(reread, inbound) {
  const merged = new Map();
  for (const p of reread) if (p && p.signature) merged.set(p.signature, p);
  for (const [sig, e] of inbound) {
    const ex = merged.get(sig);
    const base = ex ? Number(ex.count) || 0 : 0;
    merged.set(sig, {
      signature: sig,
      dimension: e.payload.dimension || (ex && ex.dimension) || "unknown",
      severity: e.payload.severity || (ex && ex.severity) || "medium",
      count: base + e.times,
      firstSeen: (ex && ex.firstSeen) || e.payload.firstSeen || Date.now(),
      lastSeen: e.payload.lastSeen || Date.now(),
      examples: (e.payload.examples || (ex && ex.examples) || []).slice(0, 3).map(maskSecrets),
    });
  }
  return merged;
}

/**
 * Bounded O_EXCL spin lock. Returns the lock path on success, null on timeout so
 * the caller fails CLOSED (see lock-honesty note at the call site).
 * openSync returns a fd NUMBER — it must be closeSync'd or the lock never works.
 */
function acquireLock(fp) {
  const STALE_MS = 5000;
  const lock = fp + ".lock";
  for (let i = 0; i < 20; i++) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      return lock;
    } catch (_) {
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > STALE_MS) fs.unlinkSync(lock); // stale holder — steal
      } catch (_) {
        /* expected: lock vanished between open-fail and stat — retry */
      }
      sleepMs(25);
    }
  }
  return null;
}

function releaseLock(lock) {
  if (!lock) return;
  try {
    fs.unlinkSync(lock);
  } catch (_) {
    /* cleanup: lock already gone — expected */
  }
}

function publishPatterns(dataDir, patterns, opts) {
  const dir = resolveHubDir();
  if (!dir || !Array.isArray(patterns) || patterns.length === 0) return false;
  const increment = !!(opts && opts.increment === true);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const fp = path.join(dir, instanceId(dataDir) + ".json");

    // Increment mode: count inbound occurrences per signature. One publish may
    // legitimately carry the same signature twice — each entry IS an occurrence.
    // No pre-lock read at all: that stale read is the bug fixed in W1110 A31.
    const inbound = increment ? buildInbound(patterns) : null;
    if (increment && inbound.size === 0) return false;

    // Default path: merge against the pre-lock read (re-folded under the lock).
    const bySig = increment ? null : mergeMaxPatterns(readPatternArray(fp, "hub_prev_read"), patterns);

    // [FIX 2026-09-25] Atomic write (tmp + rename) — crash mid-write can no longer
    // corrupt this instance's hub file. Mirrors attachment-ledger pattern.
    // [C-Eric H4 2026-11-01, actually WORKING since W1110-FIX 2026-11-14] The
    // O_EXCL spin lock below serialises the read-merge-write critical section;
    // locks older than STALE_MS are stolen (holder crashed), live locks are
    // waited on. Until 11-14 it NEVER acquired: openSync returns a fd NUMBER,
    // `.close()` threw TypeError on every attempt, so every publish ran
    // unserialized (w1110 race pin: 2x15 lost 11 updates). closeSync(fds) fixes.
    // [W1110 lock-honesty 2026-11-15] The spin is BOUNDED (20 x 25ms). When it
    // expires we never got the lock — yet the critical section below still ran,
    // so two publishers read the same baseline and the later rename silently
    // dropped the earlier one. That loss is whole-process (the increment and the
    // non-increment merge paths share this section), i.e. silent cross-agent
    // knowledge loss, not a miscount. Fail CLOSED into the existing bounded exit:
    // the caller learns the publish did not land instead of believing it did.
    const lock = acquireLock(fp);
    if (!lock) {
      logError("hub_publish_failed", { code: "ELOCKTIMEOUT" });
      return false; // never enter the lock-held section without the lock
    }

    try {
      // Re-read previous INSIDE the lock (the pre-lock read may be stale) and
      // fold it back into the merge so concurrent publishers compose.
      const reread = readPatternArray(fp, "hub_lock_reread");

      if (increment) {
        writeHubAtomic(fp, rankAndCap([...mergeIncrement(reread, inbound).values()]));
        return true;
      }

      for (const p of reread) {
        if (!p || !p.signature) continue;
        const ex = bySig.get(p.signature);
        if (!ex || (Number(p.count) || 0) > (Number(ex.count) || 0)) bySig.set(p.signature, p);
      }
      writeHubAtomic(fp, rankAndCap([...bySig.values()]));
      return true;
    } finally {
      releaseLock(lock);
    }
  } catch (e) {
    // A rejected publish (ENOSPC/EACCES/EROFS) looked identical to "published
    // nothing new": the agent believes it contributed, and no peer learns.
    logError("hub_publish_failed", e);
    return false; // hub is best-effort — local reflection must still work
  }
}

module.exports = {
  resolveHubDir,
  instanceId,
  severityWeight,
  recurrenceThreshold,
  isRecurring,
  loadSharedPatterns,
  publishPatterns,
  maskSecrets,
};
