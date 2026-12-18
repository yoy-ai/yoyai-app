"use strict";
/**
 * auto-restart.js — Self-healing deploy-lag killer.
 *
 * WHY: the recurring operational disease is "fix pushed to origin/main but the
 * running app never loads it" (9/14: 4 fixes unloaded; 10/8 R00: 6 commits
 * behind). Humans forget to restart; a warning log line changes nothing.
 *
 * ⛔ POLICY CHANGE 2026-10-11 (Boss directive): DISABLED BY DEFAULT — agents
 * must never start or restart themselves ("if we didn't kick you, you don't
 * start yourself"). Opt-in only via YOY_ENABLE_AUTO_RESTART=1 set by a human
 * operator. Trigger: Eric silently self-restarted at 18:11 while Boss was
 * away — strictly forbidden.
 *
 * WHAT THIS DOES (original design — now opt-in via env var only):
 *   1. Every CHECK_INTERVAL: `git fetch origin` → if running code is behind.
 *   2. Restart ONLY when the agent has been continuously idle for
 *      IDLE_REQUIRED_MS (never kills work mid-flight).
 *   3. Before relaunch: write a marker (.auto-restart.json) recording what we
 *      expect to load — this is the loop guard.
 *   4. On next boot: verifyOnBoot() checks "did we actually load the new code?"
 *      - loaded ✓  → reset counter, log success
 *      - same hash → counter++ ; > MAX_ATTEMPTS_24H → self-disable (no
 *        infinite restart loop; surfaces a warn instead).
 *
 * The agent's history/context is file-persisted (WARRIOR_WAKEUP + topic
 * history), so after restart it resumes with full memory — no token re-burn.
 *
 * Non-goals: packaged apps (no git → behind=null → never fires; updates go
 * through the auto-updater). Dev/source-tree agents only.
 */

const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const buildInfo = require("./build-info");

const DEFAULTS = {
  checkIntervalMs: 10 * 60 * 1000, // probe drift every 10 min
  idleRequiredMs: 10 * 60 * 1000, // must be idle this long continuously
  activityWindowMs: 10 * 60 * 1000, // last tool activity within window = busy
};

function _runGit(args, cwd) {
  return new Promise((resolve) => {
    try {
      execFile("git", args, { windowsHide: true, cwd, timeout: 15000 }, (err, stdout) =>
        resolve(err ? null : String(stdout).trim()),
      );
    } catch (_e) {
      resolve(null);
    }
  });
}

// single owner: safe message extraction — a null-ish or non-Error throw must
// never render as "undefined" or crash the logger itself (7 copies folded here).
function _errMsg(e) {
  try {
    return e && e.message ? e.message : String(e);
  } catch (_e2) {
    return "<unstringifiable error>";
  }
}

class AutoRestart {
  constructor(opts = {}) {
    this._log = opts.log || console.log;
    this._git = opts.git || _runGit;
    this._root = opts.root || buildInfo.resolveAppRoot();
    this._markerPath = opts.markerPath || path.join(this._root, ".auto-restart.json");
    this._checkIntervalMs = opts.checkIntervalMs || DEFAULTS.checkIntervalMs;
    this._idleRequiredMs = opts.idleRequiredMs || DEFAULTS.idleRequiredMs;
    this._activityWindowMs = opts.activityWindowMs || DEFAULTS.activityWindowMs;
    this._driftProbe = opts.driftProbe || null; // async () => {behind, hash, originHash}
    this._busyProbes = opts.busyProbes || null; // [() => boolean busy]
    this._app = opts.app || null; // { relaunch(), exit() }
    this._timer = null;
    this._idleSince = null;
    this._started = false;
  }

  // single owner for intentional swallows (origin: 2026-11-14 empty-catch paydown; ledger: queue.txt)
  _noteSwallowed(site, err) {
    try {
      this._log(`[AutoRestart] swallowed ${site}: ${_errMsg(err).slice(0, 200)}`);
    } catch (_e) {
      return; // the logger itself threw — swallowing is the contract, never propagate
    }
  }

  // ── electron app handle (lazy; absent in tests/renderer) ─────────────
  _getApp() {
    if (this._app) return this._app;
    try {
      const electron = require("electron");
      if (electron && electron.app && typeof electron.app.relaunch === "function") {
        this._app = electron.app;
        return this._app;
      }
    } catch (_e) {
      /* expected: optional electron dependency — not in electron main, safe to ignore */
      this._noteSwallowed("electron-probe", _e);
    }
    return null;
  }

  // ── marker persistence ────────────────────────────────────────────────
  _readMarker() {
    try {
      const raw = fs.readFileSync(this._markerPath, "utf8");
      const m = JSON.parse(raw);
      if (m && typeof m === "object") return m;
    } catch (_e) {
      /* expected: marker absent/corrupt = fresh start — non-fatal, safe to ignore */
      // absent marker = normal first run (quiet, contract-pinned); a CORRUPT
      // marker is the only unexpected case, and that one leaves a trace.
      if (!_e || _e.code !== "ENOENT") this._noteSwallowed("marker-corrupt", _e);
    }
    return null;
  }

  _writeMarker(m) {
    try {
      fs.writeFileSync(this._markerPath, JSON.stringify(m, null, 2));
    } catch (e) {
      /* non-fatal: marker write failure is surfaced via logger below — best-effort */
      this._log(`[AutoRestart] marker write failed: ${_errMsg(e)}`);
    }
  }

  // ── busy detection ────────────────────────────────────────────────────
  _defaultBusyProbes() {
    const probes = [];
    // 1) recent tool activity (tool-executor stamps this global per step)
    probes.push(() => Date.now() - (global.__YOY_NOTE_ACTIVITY_AT || 0) < this._activityWindowMs);
    // 2) desktop agent autonomous task (if exposed)
    try {
      const de = global.__YOY_DESKTOP_AGENT;
      if (de && typeof de.getStatus === "function") {
        probes.push(() => !!de.getStatus().active);
      }
    } catch (_e) {
      /* optional */
      this._noteSwallowed("desktop-agent-probe", _e);
    }
    // 3) tracked multi-step task — CANONICAL tracker (src/task-state.js).
    // D43-F001: this probe previously required "./scheduler/task-tracker", a path
    // that does not exist anywhere in the repo, so the require always threw and
    // the bare catch silently DROPPED the probe — the watchdog could not see an
    // autonomous multi-step task and restarted mid-task.
    try {
      const mod = require("../task-state");
      const tt = (mod && mod.tracker) || mod;
      if (tt && typeof tt.getActive === "function") {
        probes.push(() => !!tt.getActive());
      }
    } catch (_e) {
      /* optional */
      this._noteSwallowed("task-state-probe", _e);
    }
    return probes;
  }

  _isBusyNow() {
    const probes = this._busyProbes || (this._busyProbes = this._defaultBusyProbes());
    try {
      return probes.some((p) => p());
    } catch (_e) {
      return true; // unknown state → treat as busy (safe)
    }
  }

  // ── drift probe ───────────────────────────────────────────────────────
  async _defaultDriftProbe() {
    const git = this._git;
    await git(["fetch", "origin", "--quiet"], this._root); // offline → null, fine
    const behindRaw = await git(["rev-list", "--count", "HEAD..origin/main"], this._root);
    const hash = await git(["rev-parse", "--short", "HEAD"], this._root);
    const originHash = await git(["rev-parse", "--short", "origin/main"], this._root);
    const behind = behindRaw == null ? null : parseInt(behindRaw, 10);
    return {
      behind: Number.isFinite(behind) ? behind : null,
      hash: hash || null,
      originHash: originHash || null,
    };
  }

  // ── lifecycle ─────────────────────────────────────────────────────────
  start(opts = {}) {
    // ⛔ 2026-10-11 Boss directive: agents must NEVER self-restart.
    // Opt-in only: a human operator sets YOY_ENABLE_AUTO_RESTART=1.
    if (process.env.YOY_ENABLE_AUTO_RESTART !== "1") {
      this._log(
        "[AutoRestart] ⛔ disabled by policy (2026-10-11) — agents never self-restart; set YOY_ENABLE_AUTO_RESTART=1 to opt in manually",
      );
      return { started: false, reason: "disabled-by-policy" };
    }
    if (opts.markerPath) this._markerPath = opts.markerPath;
    const marker = this._readMarker();
    const within24h = marker && marker.lastAt && Date.now() - marker.lastAt < 24 * 60 * 60 * 1000;
    if (marker && (marker.disabled || (within24h && (marker.attempts || 0) >= 3))) {
      this._log("[AutoRestart] DISABLED (loop guard tripped earlier) — manual restart required to re-arm");
      return { started: false, reason: "disabled-by-loop-guard" };
    }
    if (this._started) return { started: true, reason: "already-running" };
    this._started = true;
    this._log(
      `[AutoRestart] watching origin/main every ${Math.round(
        this._checkIntervalMs / 60000,
      )}min — auto-restarts only after ${Math.round(this._idleRequiredMs / 60000)}min continuous idle`,
    );
    this._timer = setInterval(() => {
      this._tick().catch((e) => this._log(`[AutoRestart] tick error: ${_errMsg(e)}`));
    }, this._checkIntervalMs);
    if (this._timer.unref) this._timer.unref();
    return { started: true };
  }

  stop() {
    this._started = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async _tick() {
    const probe = this._driftProbe || (this._driftProbe = this._defaultDriftProbe.bind(this));
    const drift = await probe();
    if (drift.behind == null || drift.behind <= 0) {
      this._idleSince = null; // up to date → nothing pending
      return;
    }
    if (this._isBusyNow()) {
      this._idleSince = null; // working → never interrupt
      return;
    }
    if (!this._idleSince) {
      this._idleSince = Date.now(); // first idle sample after drift found
      this._log(`[AutoRestart] ${drift.behind} commit(s) behind origin/main — idle timer armed`);
      return;
    }
    if (Date.now() - this._idleSince < this._idleRequiredMs) return; // keep waiting
    await this._doRestart(drift);
  }
  async _doRestart(drift) {
    const app = this._getApp();
    if (!app) {
      this._log("[AutoRestart] no electron app — skipping (test/renderer ctx)");
      return false;
    }
    const now = Date.now();
    const prev = this._readMarker() || { attempts: 0 };
    const attempts = prev.lastAt && now - prev.lastAt < 24 * 60 * 60 * 1000 ? (prev.attempts || 0) + 1 : 1;
    if (attempts > 3) {
      this._writeMarker({ ...prev, attempts, lastAt: now, disabled: true });
      this._log("[AutoRestart] ⛔ loop guard: 3 failed attempts in 24h — SELF-DISABLED, manual attention required");
      this.stop();
      return false;
    }
    const marker = {
      v: 1,
      attempts,
      lastAt: now,
      fromHash: drift.hash,
      expectHash: drift.originHash,
      reason: `auto-loaded ${drift.behind} new commit(s) while agent idle`,
    };
    this._writeMarker(marker);
    this._log(
      `[AutoRestart] 🔄 restarting to load ${drift.behind} commit(s) (${drift.hash} → ${drift.originHash}) — attempt ${attempts}/3`,
    );
    this.stop();
    try {
      app.relaunch();
    } catch (e) {
      this._log(`[AutoRestart] relaunch failed: ${_errMsg(e)}`);
      return false;
    }
    setTimeout(() => {
      try {
        app.exit(0);
      } catch (_e) {
        /* expected: already exiting — safe to ignore */
        this._noteSwallowed("app.exit-after-relaunch", _e);
      }
      // [P3-68 2026-10-29] Mini2 duplicate-generation incident: under
      // swap-thrash app.exit(0) leaves the process limping for minutes — the
      // relaunched successor can't bind the debug port and BOTH generations
      // run (35 embedder children / ~45GB before detection). A detached
      // killer guarantees OUR pid dies within 5s no matter what main does.
      try {
        const { spawn } = require("child_process");
        const killer = spawn(
          "/bin/sh",
          ["-c", `sleep 4; kill -TERM ${process.pid} 2>/dev/null; sleep 2; kill -9 ${process.pid} 2>/dev/null`],
          { windowsHide: true, stdio: "ignore", detached: true },
        );
        // [P3-69 2026-10-29] spawn() reports failure ASYNCHRONOUSLY on the
        // 'error' event — a bare try/catch around it never sees EAGAIN/ENOENT
        // (exactly what swap-thrash produces), and an unhandled 'error' event
        // would take down main. We are about to die anyway, so log and move on.
        killer.on("error", (e) => this._log(`[AutoRestart] detached killer could not start: ${_errMsg(e)}`));
        killer.unref();
      } catch (e) {
        // best-effort: we are already on the way out — the relaunch has been
        // requested, so a failure to arm the killer only means the old death
        // path (app.exit) is what we fall back on. Loud, never silent.
        this._log(`[AutoRestart] detached killer setup threw: ${_errMsg(e)}`);
      }
    }, 800);
    return true;
  }

  // ── boot verification (call once at startup) ──────────────────────────
  verifyOnBoot(opts = {}) {
    if (opts.markerPath) this._markerPath = opts.markerPath;
    const m = this._readMarker();
    if (!m) return { verified: false, reason: "no-marker" };
    if (m.disabled) {
      this._log(
        "[AutoRestart] ⛔ previously self-disabled after failed restarts — auto-restart OFF until manual restart",
      );
      return { verified: false, reason: "disabled" };
    }
    if (!m.expectHash) return { verified: false, reason: "stale-marker" };
    buildInfo.refresh();
    const info = buildInfo.getBuildInfo();
    if (info.hash === m.expectHash) {
      this._log(`[AutoRestart] ✓ restart succeeded — loaded ${m.expectHash} (${m.reason || "deploy catch-up"})`);
      this._writeMarker({ v: 1, attempts: 0, lastAt: 0 });
      return { verified: true, loaded: m.expectHash };
    }
    this._log(
      `[AutoRestart] ⚠️ restart verification: running ${info.hash}, expected ${m.expectHash} (attempt ${m.attempts}/3) — will retry while idle`,
    );
    return { verified: false, expected: m.expectHash, got: info.hash };
  }
}

module.exports = { AutoRestart, DEFAULTS };
