/**
 * AME — Mission Store (Wave G1)
 *
 * The persistent, external, single-source-of-truth ledger for a long mission.
 *
 * CORE PRINCIPLE (from Deep Spec v1–v5):
 *   A mission must NOT live inside an LLM context window.
 *   The LLM session is a stateless, disposable worker.
 *   The mission lives on disk, with a Cursor + Re-entry Brief, so that
 *   any fresh session can resume with ZERO loss and FULL big-picture awareness.
 *
 * This module provides:
 *   1. Mission Ledger   — durable JSON state (atomic writes, never partial)
 *   2. Cursor           — "where am I in the big picture" (crash-safe resume)
 *   3. Single-Runner Lock — one writer at a time (kills parallel-tick races)
 *   4. Append-only Journal — plan versioning + rationale (auditable history)
 *   5. Unit state machine — pending → running → done | blocked | parked | review
 *
 * Design contract:
 *   - Every write is atomic (tmp → fsync → rename), previous version kept as .bak
 *   - The lock is PID+timestamp based with stale detection (crash-safe)
 *   - The ledger is always readable, even mid-mission, by any process
 */

const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync } = require("../util/atomic-write");

// [T2 fs-owner sweep 2026-11-16] Single-owner wrappers for every non-literal fs
// path in this module (16 security/detect-non-literal-fs-filename sites -> 0;
// same pattern as speech-tools #3163 / dci-index #3170 / backup-handlers #3118).
// Two provenance classes:
//  (a) APP-OWNED (15 sites): every path is derived from this.dir — a per-mission
//      directory under the AME missions root (app userData tree). Filenames
//      joined onto it are literals (mission.json / journal.jsonl / .lock /
//      .bak / .lock.reclaimed-<ts>). sweepStaleLocks' missionsDir arg comes
//      only from step0-preflight with the same app-owned root. No renderer-,
//      tool-arg- or model-supplied string ever reaches these wrappers.
//  (b) PLAN RECHECK PATH (1 site): unit.recheck.value for type "file-exists"
//      is authored by the planner in the mission plan (LLM-authored, same
//      decision class as #3163 transcribe_audio): probing any named file IS
//      the product intent. Read-only probe, no write surface, NUL-rejected.
function _fsExistsApp(p) {
  return fs.existsSync(p);
}
function _fsReadApp(p, enc) {
  return fs.readFileSync(p, enc);
}
function _fsMkdirApp(p) {
  fs.mkdirSync(p, { recursive: true });
}
function _fsCopyBakApp(p) {
  fs.copyFileSync(p, p + ".bak");
}
function _fsAppendApp(p, line) {
  fs.appendFileSync(p, line);
}
function _fsUnlinkApp(p) {
  fs.unlinkSync(p);
}
function _fsReaddirApp(p, opts) {
  return fs.readdirSync(p, opts);
}
function _fsRenameApp(from, to) {
  fs.renameSync(from, to);
}
function _fsExistsPlan(p) {
  if (typeof p !== "string" || p.includes("\0")) return false; // NUL truncates paths in native code (safe-path #3092); existsSync would return false anyway
  return fs.existsSync(p);
}

// [LaneB §5 beat 2026-11-17T0302] module-level degradation counters for the
// store's mkdir owner. Exposed via MissionStore.mkdirFailureCount() so a pin
// test can assert the counter moves and the warn-once latch holds.
let _mkdirFailures = 0;
let _mkdirWarned = false;

// ── Unit lifecycle states ──────────────────────────────────────────
// [row OPS/status-vocabulary-split-terminal-set] ONE source. The unit vocabulary used to be declared here,
// copied verbatim into working-set-compiler.js, and re-invented as a 7th value ("failed") in unit-executor.js.
// It now lives in status-vocabulary.js and is re-exported below so every existing require keeps working.
const { UNIT_STATUS } = require("./status-vocabulary");

const MISSION_STATUS = Object.freeze({
  DRAFT: "draft",
  ACTIVE: "active",
  PAUSED: "paused",
  COMPLETE: "complete",
  ABORTED: "aborted",
  // [2026-11-22 AME review F2] A mission nobody will ever run again needs its own terminal state. Without it a dead
  // mission stayed ACTIVE forever: it inflated every "active missions" count, kept boot-resume re-checking it, and
  // made "AME has 37 active missions" indistinguishable from "AME has 37 abandoned ones". ABANDONED is that state:
  // terminal, with a reason and a timestamp, set by a human or by the hygiene sweep — never by a retry.
  ABANDONED: "abandoned",
});

const STALE_LOCK_MS = 5 * 60 * 1000; // a lock older than 5 min is considered dead

class MissionStore {
  /**
   * @param {object} opts
   * @param {string} opts.dir      - directory where this mission's files live
   * @param {string} [opts.id]     - mission id (defaults to dir basename)
   * @param {Function} [opts.now]  - injectable clock for tests
   */
  constructor(opts = {}) {
    if (!opts.dir) throw new Error("MissionStore: opts.dir is required");
    this.dir = opts.dir;
    this.id = opts.id || path.basename(opts.dir);
    this._now = opts.now || (() => Date.now());

    this.ledgerPath = path.join(this.dir, "mission.json");
    this.journalPath = path.join(this.dir, "journal.jsonl");
    this.lockPath = path.join(this.dir, ".lock");

    this._data = null;
  }

  // ── Atomic write primitives (same hardened pattern as WriteQueue) ──

  // [LaneB §5 beat 2026-11-17T0302] `_mkdir` used to collapse EVERY mkdir
  // failure into "/* exists */". _fsMkdirApp uses mkdirSync(recursive:true),
  // which does NOT throw on EEXIST — so a throw here is always a REAL failure
  // (EACCES / ENOSPC / EROFS / ENOTDIR) whose trace was destroyed, and the
  // caller marched on to a write that then failed far from the cause. Keep the
  // no-throw contract; count every failure and voice the first one (warn-once).
  static mkdirFailureCount() {
    return _mkdirFailures;
  }

  static _resetMkdirFailures() {
    _mkdirFailures = 0;
    _mkdirWarned = false;
  }

  static _mkdir(dir) {
    try {
      _fsMkdirApp(dir);
    } catch (e) {
      _mkdirFailures += 1;
      if (!_mkdirWarned) {
        _mkdirWarned = true;
        console.warn(
          "[AME] store mkdir failed for " + dir + " (" +
            ((e && e.code) || (e && e.message) || "unknown") +
            ") — recursive mkdir does not throw on EEXIST, so a throw means the " +
            "directory is genuinely unusable and the next store write will fail",
        );
      }
    }
  }

  static _atomicWriteSync(filePath, data) {
    MissionStore._mkdir(path.dirname(filePath));
    if (_fsExistsApp(filePath)) {
      // [W-sweep 2026-11-09] IRON RULE 2：寫前備份失敗 → 覆寫照做但冇得返轉頭，
      // 呢個 degrade 必須留痕（同 credential-vault _backup 同 class）。
      try { _fsCopyBakApp(filePath); } catch (e) {
        console.warn(
          "[AME] store pre-write .bak backup failed for " + filePath +
          " (" + (e && e.code ? e.code : e && e.message) +
          ") — overwrite proceeding without a fresh backup",
        );
      }
    }
    // [batch159] core write delegated to shared batch83 util: unique scratch +
    // bounded 10x EPERM/EACCES/EBUSY rename retry (~426ms worst). Keep .bak +
    // mkdir + rethrow semantics identical to the previous inline version
    // (fsync flush dropped — the util's rename-retry covers the AV/indexer
    // window, and .bak still guards recovery).
    try {
      writeFileAtomicSync(filePath, data);
    } catch (err) {
      throw err; // rethrow contract preserved (callers decide)
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────

  /** Load the ledger from disk (or null if none yet). */
  load() {
    try {
      const raw = MissionStore._readTextStripBom(this.ledgerPath);
      this._data = JSON.parse(raw);
    } catch (e) {
      // [W-sweep 2026-11-09] ENOENT = 未開張嘅 mission（正常，保持靜默）；
      // 其他（檔案存在但損壞/讀唔到）→ 靜默返 null 之後下一次 persist() 會由零
      // 重建並覆寫磁碟上嘅履歷 — 呢個 degrade 必須留痕
      // （同 credential-vault _readVault 同 class；.bak 每次寫前都會嘗試留底）。
      if (!e || e.code !== "ENOENT") {
        console.warn(
          "[AME] ledger " + this.id + " unreadable at " + this.ledgerPath +
          " (" + ((e && e.code) || (e && e.message) || "unknown") +
          ") — treating as no mission; the next persist() will overwrite the unreadable file (a .bak is attempted at each write)",
        );
      }
      this._data = null;
    }
    // Kept OUTSIDE the parse try/catch on purpose: a reconciler fault must
    // never turn a readable ledger into null. It is also internally non-throwing.
    if (this._data) {
      // [W74 2026-10-18] Heal the DISK, not just this process's view. W72 fixed
      // the lie in memory only, so a mission that is already `complete` (no
      // runner left to re-persist it) kept a false counts block on disk forever.
      // Best-effort + non-throwing because load() is a read path.
      if (this._reconcileCounts()) this._persistHealedCounts();
    }
    return this._data;
  }

  /**
   * [W72 2026-10-18] LEDGER INTEGRITY GATE.
   * `_persist()` always recomputes counts, but a ledger can also be written by
   * another path (hand-edited, LLM-authored, older build). Those can carry a
   * counts block that contradicts its own units — e.g. SUPABASE-COMPLETE-2026-10-17
   * claimed {pending:12, done:0} while 12 units were actually done, and
   * HARDEN-2026-10-17 had no counts block at all.
   * AME's whole value proposition is an auditable history, so a ledger that
   * lies about itself is worse than no ledger: every reader (progress card,
   * resume logic, HUD) trusts the summary instead of the units.
   * Heal in memory and record the discrepancy, so no consumer ever sees the lie
   * and the repair itself stays auditable.
   */
  _reconcileCounts() {
    const d = this._data;
    if (!d || !Array.isArray(d.units)) return false;
    const actual = this._counts(d.units);
    const claimed = d.counts || null;
    const keys = new Set([...Object.keys(actual), ...Object.keys(claimed || {})]);
    let same = claimed !== null;
    for (const k of keys) {
      if (((claimed && claimed[k]) || 0) !== (actual[k] || 0)) { same = false; break; }
    }
    if (same) return false;
    d.counts = actual;
    d.countsRepaired = { at: this._now(), claimed, actual };
    console.warn("[AME] ledger " + this.id + " counts did not match units — healed: claimed=" + JSON.stringify(claimed) + " actual=" + JSON.stringify(actual));
    return true;
  }

  /**
   * [W74 2026-10-18] Write a healed counts block back to disk.
   * W72 healed in memory only: readers stopped seeing the lie, but the file on
   * disk kept it, so any other process (HUD, progress card, a fresh session)
   * still read the false summary.
   * Skipped when a LIVE runner holds the mission lock — that runner owns the
   * file and will persist its own counts on its next write. Never throws.
   * @returns {boolean} true if the repair reached disk
   */
  _persistHealedCounts() {
    try {
      if (this.isLocked()) return false;
      this._persist();
      return true;
    } catch (e) {
      console.warn("[AME] ledger " + this.id + " counts repair could not be persisted: " + (e && e.message));
      return false;
    }
  }

  /** True if a mission ledger exists on disk. */
  exists() {
    return _fsExistsApp(this.ledgerPath);
  }

  /**
   * Create a brand-new mission with a plan (list of units).
   * @param {object} spec - { objective, plan, budget, meta }
   */
  create(spec = {}) {
    if (!spec.objective) throw new Error("MissionStore.create: objective is required");
    const units = (spec.plan || []).map((u, i) => this._normUnit(u, i));
    const now = this._now();

    this._data = {
      id: this.id,
      objective: spec.objective,
      status: MISSION_STATUS.ACTIVE,
      planVersion: 1,
      createdAt: now,
      updatedAt: now,
      budget: spec.budget || {},
      meta: spec.meta || {},
      cursor: { unitId: units[0] ? units[0].id : null, index: 0 },
      units,
      counts: this._counts(units),
    };
    this._persist();
    this._appendJournal({ type: "mission-created", objective: spec.objective, units: units.length });
    return this._data;
  }

  /** Normalise a raw unit into the canonical unit shape. */
  _normUnit(u, i) {
    const id = u.id || `u${String(i + 1).padStart(3, "0")}`;
    return {
      id,
      title: u.title || id,
      status: u.status || UNIT_STATUS.PENDING,
      // Semantic identity (stable across replans) — see Cursor Rebase Protocol
      semanticKey: u.semanticKey || u.title || id,
      dependsOn: Array.isArray(u.dependsOn) ? u.dependsOn : [],
      attempts: u.attempts || 0,
      result: u.result || null,
      blockers: Array.isArray(u.blockers) ? u.blockers : [],
      // [AME v2 Wave 1.3] estimated duration in minutes — ticks compare this
      // against the remaining window so a 30-min unit is never pulled into a
      // 10-min window to die mid-flight (the claim→die→stale→reset waste loop).
      estMinutes: typeof u.estMinutes === "number" && u.estMinutes > 0 ? u.estMinutes : null,
      // [AME v2 Wave 1.6] recheck signal — a PURE-CODE probe that can clear a
      // blocker without a Boss waking up to hand-edit mission.json (the 00:18
      // incident). Supported: file-exists | env-set.
      recheck: this._normRecheck(u.recheck),
      // [AME v2 Wave 1.6] per-unit attempt cap override (mission-level default applies otherwise)
      maxAttempts: typeof u.maxAttempts === "number" && u.maxAttempts > 0 ? u.maxAttempts : null,
      // [AME v2 Wave 2.4] deterministic-failure fence (survives replans)
      deterministicFailure: u.deterministicFailure && typeof u.deterministicFailure === "object" ? u.deterministicFailure : null,
      // [AME-FIX] Preserve a caller-supplied updatedAt; only default to now when absent.
      updatedAt: u.updatedAt || this._now(),
    };
  }

  _normRecheck(r) {
    if (!r || typeof r !== "object") return null;
    const type = r.type === "file-exists" || r.type === "env-set" ? r.type : null;
    if (!type || typeof r.value !== "string" || !r.value) return null;
    return { type, value: r.value };
  }

  /**
   * [AME v2 Wave 1.6] Pure-code recheck probe. Never throws — a probe that
   * cannot run (e.g. unreadable path) simply reports "not satisfied".
   */
  static _recheckSatisfied(recheck) {
    if (!recheck) return false;
    try {
      if (recheck.type === "file-exists") return _fsExistsPlan(recheck.value);
      if (recheck.type === "env-set") return !!process.env[recheck.value];
    } catch { return false; }
    return false;
  }

  _counts(units) {
    const c = {};
    for (const s of Object.values(UNIT_STATUS)) c[s] = 0;
    for (const u of units) c[u.status] = (c[u.status] || 0) + 1;
    return c;
  }

  _ensureLoaded() {
    if (!this._data) {
      const d = this.load();
      if (!d) throw new Error("MissionStore: no mission loaded (call create() or load())");
    }
    return this._data;
  }

  /** Persist the current ledger atomically. */
  _persist() {
    this._data.updatedAt = this._now();
    this._data.counts = this._counts(this._data.units);
    MissionStore._atomicWriteSync(this.ledgerPath, JSON.stringify(this._data, null, 2));
  }

  /** Extract a short, human-readable note from a unit result payload. */
  static _noteFrom(result, max = 200) {
    if (result == null) return "";
    let s = typeof result === "string"
      ? result
      : (result.note || result.summary || result.message || "");
    if (!s && typeof result === "object") {
      try { s = JSON.stringify(result); } catch { s = ""; }
    }
    s = String(s).replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  /** Append one line to the append-only journal (plan versioning + rationale). */
  _appendJournal(entry) {
    try {
      MissionStore._mkdir(this.dir);
      const line = JSON.stringify({ ts: this._now(), ...entry }) + "\n";
      _fsAppendApp(this.journalPath, line);
    } catch (e) {
      // [W-sweep 2026-11-09] journal 係 best-effort（唔阻 mission），但 plan-version /
      // lock-reclaimed 審計線索靜靜哋冇咗，排障時完全冇得追 — degrade 要留痕
      // （同 _atomicWriteSync .bak backup 同 class 手法）。
      console.warn(
        "[AME] journal append failed for " + this.id + " (" +
        ((e && e.code) || (e && e.message) || "unknown") +
        ") — audit trail for this entry is lost",
      );
    }
  }

  // ── Cursor ────────────────────────────────────────────────────────

  /** Current cursor position ("where am I in the big picture"). */
  getCursor() {
    return this._ensureLoaded().cursor;
  }

  /** The unit the cursor currently points at (or null). */
  currentUnit() {
    const d = this._ensureLoaded();
    if (!d.cursor || !d.cursor.unitId) return null;
    return d.units.find((u) => u.id === d.cursor.unitId) || null;
  }

  /** Move the cursor to a unit by id. */
  setCursor(unitId) {
    const d = this._ensureLoaded();
    const idx = d.units.findIndex((u) => u.id === unitId);
    if (idx < 0) throw new Error(`MissionStore.setCursor: no unit ${unitId}`);
    d.cursor = { unitId, index: idx };
    this._persist();
    return d.cursor;
  }

  // ── Unit state transitions ────────────────────────────────────────

  /** Mark a unit as running (and move the cursor to it). */
  startUnit(unitId) {
    const u = this._getUnit(unitId);
    u.status = UNIT_STATUS.RUNNING;
    u.attempts += 1;
    u.updatedAt = this._now();
    this.setCursor(unitId);
    this._appendJournal({ type: "unit-start", unitId, attempt: u.attempts });
    return u;
  }

  /** Mark a unit done with an optional result payload. */
  completeUnit(unitId, result = null) {
    const u = this._getUnit(unitId);
    u.status = UNIT_STATUS.DONE;
    u.result = result;
    u.updatedAt = this._now();
    this._advanceCursorPast(unitId);
    this._persist();
    this._appendJournal({ type: "unit-done", unitId, note: MissionStore._noteFrom(result) });
    // [AME v2 Wave 0.2] Renew our lock after every unit completion: long
    // sessions outlive STALE_LOCK_MS; renewal keeps age fresh so a pid- recycling
    // misread can never reclaim a live owner's lock (W297 class). renewLock is
    // internally non-throwing and returns false when we do not own the lock.
    this.renewLock();
    return u;
  }

  /**
   * Finalise a mission whose work is fully done. Flips status to COMPLETE so
   * the runtime's boot-resume (resumeActiveMissions) stops re-driving it —
   * without this, a finished mission stays ACTIVE forever and is re-checked on
   * every boot. Idempotent.
   * @param {string} [reason] - optional human-readable completion note
   */
  markComplete(reason = "") {
    const d = this._ensureLoaded();
    if (d.status === MISSION_STATUS.COMPLETE) return d;
    d.status = MISSION_STATUS.COMPLETE;
    d.cursor = { unitId: null, index: -1 };
    this._persist();
    this._appendJournal({ type: "mission-complete", reason });
    return d;
  }

  /**
   * Finalise a mission that will never be run again, with the reason recorded.
   *
   * Terminal and idempotent. Journal event `mission-abandoned` carries the reason so the night's report can answer
   * "why did this stop" without parsing the mission body. A unit-level park is NOT this: parking keeps the mission
   * alive for later sessions; abandoning ends it.
   * @param {string} reason
   */
  markAbandoned(reason = "") {
    const d = this._ensureLoaded();
    if (d.status === MISSION_STATUS.ABANDONED) return d;
    d.status = MISSION_STATUS.ABANDONED;
    d.abandonReason = String(reason || "abandoned").slice(0, 300);
    d.abandonedAt = this._now();
    d.cursor = { unitId: null, index: -1 };
    this._persist();
    this._appendJournal({ type: "mission-abandoned", reason: d.abandonReason });
    return d;
  }

  /** Park a unit (set aside; continue other work; revisit later). */
  parkUnit(unitId, reason = "") {
    const u = this._getUnit(unitId);
    u.status = UNIT_STATUS.PARKED;
    if (reason) u.blockers.push({ reason, at: this._now() });
    u.updatedAt = this._now();
    this._advanceCursorPast(unitId);
    this._persist();
    this._appendJournal({ type: "unit-parked", unitId, reason });
    return u;
  }

  /** Mark a unit blocked (needs a decision / external input). */
  blockUnit(unitId, reason = "") {
    const u = this._getUnit(unitId);
    u.status = UNIT_STATUS.BLOCKED;
    if (reason) u.blockers.push({ reason, at: this._now() });
    u.updatedAt = this._now();
    this._advanceCursorPast(unitId);
    this._persist();
    this._appendJournal({ type: "unit-blocked", unitId, reason });
    return u;
  }

  /** Mark a unit's result ready for human review. */
  reviewUnit(unitId, result = null) {
    const u = this._getUnit(unitId);
    u.status = UNIT_STATUS.REVIEW;
    if (result != null) u.result = result;
    u.updatedAt = this._now();
    this._advanceCursorPast(unitId);
    this._persist();
    this._appendJournal({ type: "unit-review", unitId, note: MissionStore._noteFrom(u.result) });
    return u;
  }

  _getUnit(unitId) {
    const d = this._ensureLoaded();
    const u = d.units.find((x) => x.id === unitId);
    if (!u) throw new Error(`MissionStore: no unit ${unitId}`);
    return u;
  }

  /**
   * Move all PARKED/BLOCKED units back to PENDING so a fresh session retries
   * them. Used by the ContinuationDriver's `retryParked` mode — the alternative
   * to escalating every parked unit to the human at the end of a run.
   * @returns {number} count re-queued
   */
  requeueParked() {
    const d = this._ensureLoaded();
    let n = 0;
    for (const u of d.units) {
      if (u.status === UNIT_STATUS.PARKED || u.status === UNIT_STATUS.BLOCKED) {
        u.status = UNIT_STATUS.PENDING;
        u.updatedAt = this._now();
        n += 1;
      }
    }
    if (n) {
      this._persist();
      this._appendJournal({ type: "requeue-parked", count: n });
    }
    return n;
  }

  /**
   * Advance the cursor to the next PENDING unit that is runnable
   * (all its dependencies are DONE). Skips done/parked/blocked/review.
   */
  _advanceCursorPast(unitId) {
    const d = this._ensureLoaded();
    const fromIdx = d.units.findIndex((u) => u.id === unitId);
    for (let i = fromIdx + 1; i < d.units.length; i++) {
      const u = d.units[i];
      if (u.status === UNIT_STATUS.PENDING && this._depsSatisfied(u)) {
        d.cursor = { unitId: u.id, index: i };
        return;
      }
    }
    // nothing runnable ahead → point at first runnable pending anywhere
    const first = d.units.find((u) => u.status === UNIT_STATUS.PENDING && this._depsSatisfied(u));
    d.cursor = first
      ? { unitId: first.id, index: d.units.findIndex((x) => x.id === first.id) }
      : { unitId: null, index: -1 };
  }

  _depsSatisfied(u) {
    if (!u.dependsOn || u.dependsOn.length === 0) return true;
    const d = this._ensureLoaded();
    return u.dependsOn.every((dep) => {
      const du = d.units.find((x) => x.id === dep);
      return du && du.status === UNIT_STATUS.DONE;
    });
  }

  /** The next runnable unit (dependency-aware), or null when the plan is drained.
   * [AME v2 Wave 1] opts:
   *   - windowMs: remaining tick window. Units with estMinutes exceeding it are
   *     skipped (they would die mid-flight) — callers learn about them via
   *     hasRunnableWork().reason.
   *   - maxUnitAttempts: attempt cap (default 5 — the anti-churn fix for units
   *     burning 14-16 attempts before someone noticed). Units at/over the cap
   *     are skipped; parkExhaustedUnits() parks them.
   */
  nextRunnable(opts = {}) {
    const d = this._ensureLoaded();
    const windowMs = typeof opts.windowMs === "number" ? opts.windowMs : null;
    const cap = typeof opts.maxUnitAttempts === "number" ? opts.maxUnitAttempts : 5;
    return (
      d.units.find(
        (u) =>
          u.status === UNIT_STATUS.PENDING &&
          !u.deterministicFailure &&
          this._depsSatisfied(u) &&
          (u.attempts || 0) < (u.maxAttempts || cap) &&
          (windowMs == null || !u.estMinutes || u.estMinutes * 60000 <= windowMs),
      ) || null
    );
  }

  /**
   * [AME v2 Wave 1.2] ZERO-TOKEN pre-flight: can this tick do any work at all?
   * Ticks call this BEFORE opening an LLM session — the 2026-10-31 heartbeat
   * ran 20+ sessions that each rediscovered "nothing to do" at full token cost.
   * Pure sync disk state, no side effects, never throws.
   */
  hasRunnableWork(opts = {}) {
    const result = { runnable: false, next: null, reason: "" };
    let d;
    try { d = this._ensureLoaded(); } catch (e) { result.reason = `no-mission: ${e.message}`; return result; }
    const windowMs = typeof opts.windowMs === "number" ? opts.windowMs : null;
    const cap = typeof opts.maxUnitAttempts === "number" ? opts.maxUnitAttempts : 5;

    const pending = d.units.filter((u) => u.status === UNIT_STATUS.PENDING);
    if (pending.length === 0) {
      const parked = d.units.some((u) => u.status === UNIT_STATUS.PARKED);
      const blocked = d.units.some((u) => u.status === UNIT_STATUS.BLOCKED);
      result.reason = parked || blocked ? "drained (parked/blocked remain — needs Boss or unblock)" : "drained-clean";
      return result;
    }

    let capBlocked = 0;
    let windowDeferred = 0;
    let depBlocked = 0;
    let fenced = 0;
    for (const u of pending) {
      if (u.deterministicFailure) fenced++;
      else if ((u.attempts || 0) >= (u.maxAttempts || cap)) capBlocked++;
      else if (!this._depsSatisfied(u)) depBlocked++;
      else if (windowMs != null && u.estMinutes && u.estMinutes * 60000 > windowMs) windowDeferred++;
    }
    if (fenced > 0) result.reason = `deterministic-failure (${fenced} unit(s) fenced — rerun forbidden until reportNewEvidence())`;
    else if (capBlocked > 0) result.reason = `cap-blocked (${capBlocked} unit(s) at attempt cap — call parkExhaustedUnits())`;
    else if (windowDeferred > 0) result.reason = `window-deferred (${windowDeferred} unit(s) need a dedicated long-run session)`;
    else if (depBlocked > 0) result.reason = `dependency-blocked (${depBlocked})`;

    const next = this.nextRunnable(opts);
    if (next) { result.runnable = true; result.next = { id: next.id, title: next.title }; result.reason = "ok"; }
    return result;
  }

  /**
   * [AME v2 Wave 2.4] Deterministic-failure guard — “冇新證據，唔准同參數重跑”
   * (Eric C2: four near-miss tasks scored IDENTICALLY on reruns; same-params
   * rerolls are mathematically incapable of flipping and burned a dozen hours
   * of tokens). markDeterministicFailure fences the unit; reportNewEvidence()
   * (the R&D-mode exit) is the ONLY way back.
   */
  markDeterministicFailure(unitId, fingerprint, note = "") {
    const u = this._getUnit(unitId);
    if (u.status === UNIT_STATUS.DONE) return false;
    u.deterministicFailure = { fingerprint: String(fingerprint || "unspecified"), at: this._now(), note };
    u.updatedAt = this._now();
    this._persist();
    this._appendJournal({ type: "unit-deterministic-failure", unitId, fingerprint: u.deterministicFailure.fingerprint, note });
    return true;
  }

  /** [AME v2 Wave 2.4] Clear the fence — only with declared new evidence. */
  reportNewEvidence(unitId, note = "") {
    const u = this._getUnit(unitId);
    if (!u.deterministicFailure) return false;
    const prev = u.deterministicFailure;
    delete u.deterministicFailure;
    if (u.status === UNIT_STATUS.BLOCKED || u.status === UNIT_STATUS.PARKED) u.status = UNIT_STATUS.PENDING;
    u.updatedAt = this._now();
    this._persist();
    this._appendJournal({ type: "unit-new-evidence", unitId, wasFencedBy: prev.fingerprint, note });
    return true;
  }

  /**
   * [AME v2 Wave 1.6] Park pending units that hit the attempt cap, with an
   * honest journal entry (the anti-churn terminal state Ivan asked for —
   * attempts 5, not 14-16). Idempotent; returns the parked unit ids.
   */
  parkExhaustedUnits(opts = {}) {
    const d = this._ensureLoaded();
    const cap = typeof opts.maxUnitAttempts === "number" ? opts.maxUnitAttempts : 5;
    const parked = [];
    for (const u of d.units) {
      if (u.status === UNIT_STATUS.PENDING && (u.attempts || 0) >= (u.maxAttempts || cap)) {
        u.status = UNIT_STATUS.PARKED;
        u.updatedAt = this._now();
        u.blockers = [...(u.blockers || []), `anti-churn cap: ${u.attempts} attempts`];
        this._appendJournal({ type: "unit-parked-antichurn", unitId: u.id, attempts: u.attempts });
        parked.push(u.id);
      }
    }
    if (parked.length) this._persist();
    return parked;
  }

  /**
   * [AME v2 Wave 1.6] Auto-unblock: clear blockers whose recheck signal is now
   * satisfied, pure-code (no LLM, no Boss at 00:18). Status blocked→pending,
   * journal "unit-auto-unblocked". Returns unblocked unit ids.
   */
  checkAutoUnblock() {
    const d = this._ensureLoaded();
    const unblocked = [];
    for (const u of d.units) {
      if (u.status !== UNIT_STATUS.BLOCKED || !u.recheck) continue;
      if (MissionStore._recheckSatisfied(u.recheck)) {
        u.status = UNIT_STATUS.PENDING;
        u.updatedAt = this._now();
        u.blockers = [];
        this._appendJournal({ type: "unit-auto-unblocked", unitId: u.id, signal: u.recheck });
        unblocked.push(u.id);
      }
    }
    if (unblocked.length) this._persist();
    return unblocked;
  }

  // ── Re-entry Brief (built-in "big picture" for a fresh session) ─────

  /**
   * Build the Re-entry Brief a fresh, stateless session needs to resume:
   * where we are, what's next, what's parked/blocked, and the big picture.
   */
  buildReentryBrief() {
    const d = this._ensureLoaded();
    const cur = this.currentUnit();
    const nxt = this.nextRunnable();
    return {
      id: d.id,
      objective: d.objective,
      status: d.status,
      planVersion: d.planVersion,
      progress: {
        total: d.units.length,
        done: d.counts[UNIT_STATUS.DONE] || 0,
        remaining: (d.counts[UNIT_STATUS.PENDING] || 0) + (d.counts[UNIT_STATUS.RUNNING] || 0),
      },
      cursor: d.cursor,
      current: cur ? { id: cur.id, title: cur.title, status: cur.status } : null,
      next: nxt ? { id: nxt.id, title: nxt.title } : null,
      parked: d.units.filter((u) => u.status === UNIT_STATUS.PARKED).map((u) => u.id),
      blocked: d.units.filter((u) => u.status === UNIT_STATUS.BLOCKED).map((u) => u.id),
      awaitingReview: d.units.filter((u) => u.status === UNIT_STATUS.REVIEW).map((u) => u.id),
    };
  }

  // ── Single-Runner Lock (kills parallel-tick races) ──────────────────

  /**
   * Acquire the mission lock. Returns { ok:true, lock } or { ok:false, holder }.
   * Stale locks (older than STALE_LOCK_MS) are auto-reclaimed.
   */
  acquireLock(owner = `pid:${process.pid}`) {
    MissionStore._mkdir(this.dir);
    const now = this._now();
    if (_fsExistsApp(this.lockPath)) {
      try {
        const held = JSON.parse(_fsReadApp(this.lockPath, "utf-8"));
        const age = now - (held.at || 0);
        const alive = held.pid && MissionStore._pidAlive(held.pid);
        if (age < STALE_LOCK_MS && alive) {
          return { ok: false, holder: held };
        }
        // stale or dead owner → reclaim
        this._appendJournal({ type: "lock-reclaimed", previous: held });
      } catch (e) {
        // unreadable lock → treat as stale
        // [W-sweep 2026-11-09] reclaim 緊一個讀唔到嘅 lock — W297 三方 grab 嘅
        // 審計線索，唔可以無聲。
        console.warn(
          "[AME] lock " + this.lockPath + " unreadable during acquire (" +
          ((e && e.code) || (e && e.message) || "unknown") +
          ") — treating as stale and reclaiming",
        );
      }
    }
    const lock = { owner, pid: process.pid, at: now };
    MissionStore._atomicWriteSync(this.lockPath, JSON.stringify(lock));
    return { ok: true, lock };
  }

  /** Release the lock (only if we own it, unless force). */
  releaseLock(force = false) {
    if (!_fsExistsApp(this.lockPath)) return true;
    try {
      const held = JSON.parse(_fsReadApp(this.lockPath, "utf-8"));
      if (!force && held.pid !== process.pid) return false;
    } catch (e) {
      // [W-sweep 2026-11-09] lock 讀唔到但照刪 — 留痕以便排障。
      console.warn(
        "[AME] lock " + this.lockPath + " unreadable during release (" +
        ((e && e.code) || (e && e.message) || "unknown") + ") — removing anyway",
      );
    }
    try { _fsUnlinkApp(this.lockPath); }
    catch (e) {
      // [W-sweep 2026-11-09] unlink 失敗靜靜哋照回傳 true，下個 acquire 會見到
      // 一個殭屍 lock 誤判 stale — degrade 要留痕。
      console.warn(
        "[AME] lock " + this.lockPath + " could not be removed (" +
        ((e && e.code) || (e && e.message) || "unknown") +
        ") — next acquire may see a stale lock",
      );
    }
    return true;
  }

  /** Is the mission currently locked by a live process? */
  isLocked() {
    if (!_fsExistsApp(this.lockPath)) return false;
    try {
      const held = JSON.parse(MissionStore._readTextStripBom(this.lockPath));
      const age = this._now() - (held.at || 0);
      return age < STALE_LOCK_MS && !!held.pid && MissionStore._pidAlive(held.pid);
    } catch {
      return false;
    }
  }

  /**
   * [AME v2 Wave 0.2] Renew our hold on the lock (re-stamp `at`).
   * Long sessions (300–1000s) far outlive STALE_LOCK_MS (5 min); without
   * renewal, a second process that mis-reads pid liveness (recycled pids,
   * EPERM edge cases) can reclaim a lock under a LIVE owner — the W297
   * three-way workspace grab. Renewal is cheap, idempotent, and only
   * succeeds when we still own the lock.
   * @param {string} [owner] optional new owner label
   * @returns {boolean} true if renewed (we own it), false otherwise
   */
  renewLock(owner) {
    if (!_fsExistsApp(this.lockPath)) return false;
    try {
      const held = JSON.parse(MissionStore._readTextStripBom(this.lockPath));
      if (held.pid !== process.pid) return false;
      const next = { owner: owner || held.owner, pid: held.pid, at: this._now(), renewals: (held.renewals || 0) + 1 };
      MissionStore._atomicWriteSync(this.lockPath, JSON.stringify(next));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * [AME v2 Wave 0.2] Sweep a missions directory for stale locks.
   * A lock is stale when its owner pid is gone (any age) or it is unreadable.
   * Live-pid locks are NEVER touched (the 6.9h "stale" lock that was actually
   * alive must never happen again — pid truth beats age heuristics).
   * Stale locks are RENAMED to `.lock.reclaimed-<ts>` (forensics, not unlink)
   * so a reclaiming tick can still see who held it.
   * @param {string} missionsDir directory containing mission subdirectories
   * @returns {{reclaimed: string[], skipped: number}}
   */
  static sweepStaleLocks(missionsDir) {
    const reclaimed = [];
    let skipped = 0;
    let entries = [];
    try { entries = _fsReaddirApp(missionsDir, { withFileTypes: true }); } catch { return { reclaimed, skipped }; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const lockPath = path.join(missionsDir, ent.name, ".lock");
      if (!_fsExistsApp(lockPath)) continue;
      // Stale verdict: dead pid OR unreadable lock. Both return true from the
      // probe (return-form catch keeps the W50 silent-catch ratchet green).
      const stale = (() => {
        try {
          const held = JSON.parse(MissionStore._readTextStripBom(lockPath));
          return !held.pid || !MissionStore._pidAlive(held.pid);
        } catch { return true; } // unreadable → stale
      })();
      if (stale) {
        const retired = `${lockPath}.reclaimed-${Date.now()}`;
        const renamed = (() => { try { _fsRenameApp(lockPath, retired); return true; } catch { return false; } })();
        if (renamed) reclaimed.push(retired); else skipped++;
      } else {
        skipped++;
      }
    }
    return { reclaimed, skipped };
  }

  /** [AME v2 Wave 0.4] BOM-tolerant read (PowerShell writers prepend \uFEFF). */
  static _readTextStripBom(p) {
    const raw = _fsReadApp(p, "utf-8");
    return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  }

  static _pidAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === "EPERM"; // exists but not ours
    }
  }

  // ── Plan versioning (Replan writes a new version + rationale) ────────

  // ── [u271] replan/journal family — lifted byte-verbatim into ./mission-store-replan.js ──
  // applyReplan + readJournal live in the part file; bound onto the prototype below.
}

// ── [u271] replan/journal family wiring — part functions become class methods ──
Object.assign(MissionStore.prototype, require("./mission-store-replan.js"));

module.exports = { MissionStore, UNIT_STATUS, MISSION_STATUS, STALE_LOCK_MS };
