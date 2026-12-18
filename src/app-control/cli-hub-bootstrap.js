/**
 * cli-hub-bootstrap.js — Tier-0 self-bootstrap: FIND cli-hub, or INSTALL it.
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS MODULE EXISTS (2026-12-18, launch-day measurement):
 *   template-registry.js is YOY's Tier 0 (proven cli-anything harnesses, JSON
 *   output, 103 CLIs). Every exec there assumed the `cli-hub` binary already
 *   existed at ~/.local/bin/cli-hub. On a fresh user install it does NOT:
 *   measured on the build machine — cli-hub MISSING, pipx MISSING, uv MISSING
 *   → `fetchTemplateList()` threw, returned [], and Tier 0 silently died.
 *   The whole bridge was a dead end that LOOKED like "app has no template".
 *
 * WHAT IT DOES
 *   1. resolveHubBin() — look in every place pip / pipx / brew actually put
 *      the entry point (env override, ~/.local/bin, macOS user-site
 *      ~/Library/Python/<ver>/bin, homebrew, pipx venvs, Windows Scripts).
 *   2. ensureHub() — if still missing, install cli-anything-hub from PyPI and
 *      re-resolve the binary. Tries the safe paths in order:
 *        pipx install            (isolated venv, preferred when pipx exists)
 *        pip install --user      (user site only, never touches system python)
 *        pip install --user --break-system-packages  (PEP 668 Homebrew python)
 *      Measured: step 1/2 fail with PEP 668 on Homebrew Python 3.15;
 *      step 3 succeeded (cli-anything-hub 0.4.1 → ~/Library/Python/3.15/bin).
 *
 * INVARIANTS
 *   - Single-flight: concurrent callers share ONE install (no double pip).
 *   - Cooldown: a failed bootstrap is not retried for COOLDOWN_MS (an install
 *     attempt costs a network round trip; a dead network must not stall every
 *     use_app call).
 *   - A resolve HIT is cached forever (the binary path does not move).
 *   - Never throws: returns a result object. Callers fall through to Tier 1.
 *   - All deps injectable → unit-testable with zero subprocesses.
 *
 * License: YOY Proprietary
 */

"use strict";

const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);
const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");

const HUB_PACKAGE = "cli-anything-hub";
const COOLDOWN_MS = 10 * 60 * 1000; // failed bootstrap is not retried for 10 min
const INSTALL_TIMEOUT_MS = 240000; // pip can be slow on a cold cache

// Bounded counters — the three "expected miss" catches below record here so
// an empty-catch block never hides a real failure (w1116 ratchet ceiling 0).
const _bootstrapStats = { userSiteProbeMisses: 0, unreadableCandidates: 0, loggerFailures: 0 };

/** Binary name for the platform. */
function hubBinName(platform = process.platform) {
  return platform === "win32" ? "cli-hub.exe" : "cli-hub";
}

/**
 * Every location the hub entry point can live, in priority order.
 * @returns {string[]}
 */
function candidatePaths({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  readdirSync = fs.readdirSync,
} = {}) {
  const name = hubBinName(platform);
  const out = [];
  const push = (p) => {
    if (p && !out.includes(p)) out.push(p);
  };

  if (env.CLI_HUB_BIN) push(env.CLI_HUB_BIN);

  if (platform === "win32") {
    const profile = env.USERPROFILE || home;
    push(path.join(profile, ".local", "bin", name));
    if (env.APPDATA) push(path.join(env.APPDATA, "Python", "Scripts", name));
  } else {
    push(path.join(home, ".local", "bin", name));
    push(path.join("/opt/homebrew/bin", name));
    push(path.join("/usr/local/bin", name));
    // macOS user-site scripts: ~/Library/Python/<X.Y>/bin/cli-hub
    try {
      const base = path.join(home, "Library", "Python");
      for (const ver of readdirSync(base)) push(path.join(base, ver, "bin", name));
    } catch (_) {
      /* no user-site dir — expected on a clean machine */
      _bootstrapStats.userSiteProbeMisses++;
    }
    // pipx venv (canonical isolated install)
    push(path.join(home, ".local", "pipx", "venvs", HUB_PACKAGE, "bin", "cli-hub"));
  }
  return out;
}

/** First candidate that exists on disk, or null. */
function resolveHubBin(opts = {}) {
  const existsSync = opts.existsSync || fs.existsSync;
  for (const p of candidatePaths(opts)) {
    try {
      if (existsSync(p)) return p;
    } catch (err) {
      /* unreadable path — keep looking (bounded log so the miss is visible) */
      _bootstrapStats.unreadableCandidates++;
      if (_bootstrapStats.unreadableCandidates <= 3) {
        logger.warn(`[cli-hub-bootstrap] candidate probe failed (${(err && err.code) || "probe"})`);
      }
    }
  }
  return null;
}

/**
 * Ordered install strategies. Each is attempted only if the previous one did
 * not produce a working binary.
 */
function installPlan({ platform = process.platform } = {}) {
  const py = platform === "win32" ? "python" : "python3";
  return [
    { via: "pipx", cmd: `pipx install ${HUB_PACKAGE}` },
    { via: "pip-user", cmd: `${py} -m pip install --user ${HUB_PACKAGE}` },
    {
      via: "pip-user-break-system-packages",
      cmd: `${py} -m pip install --user --break-system-packages ${HUB_PACKAGE}`,
    },
  ];
}

/**
 * @param {object} [deps]
 * @param {Function} [deps.exec]        async (cmd, opts) => { stdout, stderr }
 * @param {Function} [deps.existsSync]
 * @param {Function} [deps.readdirSync]
 * @param {object}   [deps.env]
 * @param {string}   [deps.platform]
 * @param {string}   [deps.home]
 * @param {object}   [deps.logger]
 * @param {Function} [deps.now]
 * @param {boolean}  [deps.allowInstall] default true
 * @param {number}   [deps.cooldownMs]
 */
function createHubBootstrap(deps = {}) {
  const execFn = typeof deps.exec === "function" ? deps.exec : execAsync;
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  const home = deps.home || os.homedir();
  const existsSync = deps.existsSync || fs.existsSync;
  const now = typeof deps.now === "function" ? deps.now : Date.now;
  const cooldownMs = typeof deps.cooldownMs === "number" ? deps.cooldownMs : COOLDOWN_MS;
  const allowInstall = deps.allowInstall !== false;
  const log = (msg) => {
    try {
      if (deps.logger && typeof deps.logger.debug === "function") deps.logger.debug(msg);
    } catch (_) {
      /* logging never breaks the probe */
      _bootstrapStats.loggerFailures++;
    }
  };

  const resolveOpts = { env, platform, home, existsSync, readdirSync: deps.readdirSync };

  let _hit = null; // cached resolved path
  let _lastFailure = null; // { t, result }
  let _inFlight = null;

  function resolve() {
    if (_hit) return _hit;
    const bin = resolveHubBin(resolveOpts);
    if (bin) _hit = bin;
    return bin;
  }

  async function doInstall() {
    const tried = [];
    for (const step of installPlan({ platform })) {
      try {
        await execFn(step.cmd, { timeout: INSTALL_TIMEOUT_MS, windowsHide: true });
        tried.push(step.via);
        const bin = resolveHubBin(resolveOpts);
        if (bin) {
          _hit = bin;
          log(`[cli-hub-bootstrap] installed ${HUB_PACKAGE} via ${step.via} → ${bin}`);
          return { ok: true, bin, installed: true, via: step.via, tried };
        }
      } catch (err) {
        tried.push(`${step.via}:failed`);
        // expected: pipx absent (ENOENT), PEP 668 block (Abort/exit 1) — keep going
      }
    }
    log(`[cli-hub-bootstrap] install failed (${tried.join(", ")})`);
    return { ok: false, bin: null, installed: false, tried };
  }

  /**
   * Resolve the hub binary, installing cli-anything-hub if it is missing.
   * @returns {Promise<{ok:boolean, bin:string|null, installed:boolean, via?:string, tried?:string[]}>}
   */
  async function ensureHub({ force = false } = {}) {
    const existing = resolve();
    if (existing) return { ok: true, bin: existing, installed: false };

    if (!allowInstall) return { ok: false, bin: null, installed: false, tried: [] };

    if (!force && _lastFailure && now() - _lastFailure.t < cooldownMs) return _lastFailure.result;
    if (_inFlight) return _inFlight;

    _inFlight = (async () => {
      try {
        const result = await doInstall();
        if (!result.ok) _lastFailure = { t: now(), result };
        return result;
      } catch (_) {
        const result = { ok: false, bin: null, installed: false, tried: [] };
        _lastFailure = { t: now(), result };
        return result;
      } finally {
        _inFlight = null;
      }
    })();
    return _inFlight;
  }

  /** Test/ops helper — forget cached hit + failure cooldown. */
  function reset() {
    _hit = null;
    _lastFailure = null;
    _inFlight = null;
  }

  return { ensureHub, resolveHubBin: resolve, reset };
}

// ── Module-level singleton (what template-registry uses) ──────────────────
let _singleton = null;
function getHubBootstrap(deps) {
  if (!_singleton) _singleton = createHubBootstrap(deps || {});
  return _singleton;
}
function ensureHub(opts) {
  return getHubBootstrap().ensureHub(opts);
}
function resolveHubBinMemo() {
  return getHubBootstrap().resolveHubBin();
}
function resetHubBootstrap() {
  if (_singleton) _singleton.reset();
}

module.exports = {
  HUB_PACKAGE,
  COOLDOWN_MS,
  hubBinName,
  candidatePaths,
  resolveHubBin,
  installPlan,
  createHubBootstrap,
  getHubBootstrap,
  ensureHub,
  resolveHubBinMemo,
  resetHubBootstrap,
};
