"use strict";

/**
 * write-lease-registry.js — the single process-wide WriteLeaseAuthority.
 *
 * WHY THIS EXISTS
 * write-lease.js is a working authority with zero call sites: a worker still cannot write,
 * because the only switch is devMode (all-or-nothing, never expires). This registry is the
 * wiring layer — it owns one authority per process, decides the signing secret, and answers
 * the single question every write gate needs: "may this write land, and on whose authority?"
 *
 * TWO AUTHORITIES, ONE ANSWER
 *   devMode / developerMode  → the existing, all-or-nothing grant
 *   a valid write lease      → a signed, path-scoped, expiring grant for one task
 * The gate asks this module and gets a machine-readable verdict. Nothing here turns a tool
 * on: a lease can only ever ALLOW a subset of what a developer would be allowed to touch.
 *
 * WHERE THE SECRET COMES FROM
 * YOY_LEASE_SECRET (set by the launcher). Cross-process issuance — an HQ dispatcher minting a
 * lease for a worker — needs both sides to share the key, so it must come from the environment,
 * not from memory.
 *
 * HONEST LIMITATION: a worker that goes around its tools and reads the environment could mint
 * its own lease. This layer defends against scope creep and tool-level accidents (the real
 * failure mode: a worker editing five files when it was asked to fix one). It is NOT a sandbox
 * against a hostile process with shell access, and it is not documented as one.
 *
 * FAILURE POLICY
 * No secret, no lease, no write. Issuance errors throw (a silently-weak grant is the bug);
 * authorization errors return a reason the worker can report verbatim.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const { WriteLeaseAuthority, REASON } = require("./write-lease");

const SECRET_ENV = "YOY_LEASE_SECRET";
const SECRET_FILE_NAME = ".yoy-lease-secret";

/**
 * Bounded swallow-trace owner (debt #W1110-A38 family): the three intentional
 * swallows below route through this ONE owner instead of empty catch blocks.
 * Expected degraded paths (unit tests without the paths module, absent secret
 * file) stay SILENT by contract; anything unexpected warns ONCE per site,
 * truncated to SWALLOW_TRACE_MAX, and is never rethrown into a write path.
 */
const SWALLOW_TRACE_MAX = 200;
const EXPECTED_SILENT_CODES = Object.freeze(["ENOENT", "MODULE_NOT_FOUND", "EACCES", "ENOTDIR"]);
const _swallowWarned = new Set();

function _noteSwallowed(site, err) {
  const code = err && err.code ? String(err.code) : "";
  if (EXPECTED_SILENT_CODES.includes(code)) return;
  if (_swallowWarned.has(site)) return;
  _swallowWarned.add(site);
  const detail = (err && err.message) || String(err || "unknown");
  console.warn(`[write-lease] ${site}: ${String(detail).slice(0, SWALLOW_TRACE_MAX)}`);
}

let _authority = null;
let _root = null;

const TASK_LEASE_FILE = "lease.json";

/**
 * The lease for the task this worker is currently running.
 *
 * WHY A FILE AND NOT AN ENV VAR: a worker handles many tasks in one process lifetime, so a
 * startup environment variable cannot carry a per-task grant. The dispatcher writes the token
 * next to the task it queued, and the write gate reads it at the moment of the write. Removing
 * the file ends the grant immediately — which is also how a task gets cancelled.
 *
 * Location: {dataDir}/support/lease.json  (the same support/ folder workers already use)
 * Shape:   { "token": "<signed lease>", "taskKey": "<task id>" }
 */
function readTaskLease() {
  const explicit = process.env.YOY_LEASE_FILE;
  let candidates = [];
  if (typeof explicit === "string" && explicit.trim()) {
    candidates = [explicit.trim()];
  } else {
    try {
      const paths = require("../paths");
      candidates.push(path.join(paths.getDataDir(), "support", TASK_LEASE_FILE));
    } catch (_err) {
      _noteSwallowed("readTaskLease:paths-module", _err);
    }
  }

  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && typeof parsed.token === "string" && parsed.token.trim()) {
        return { token: parsed.token.trim(), taskKey: parsed.taskKey, file };
      }
    } catch (err) {
      // A corrupt lease file must not authorize anything, and must be visible.
      console.warn(`[write-lease] unreadable lease file ${file}: ${(err && err.message) || err}`);
    }
  }
  return null;
}

/**
 * Resolve the signing secret.
 *
 * Order: explicit env var → the 0600 secret file next to the workspace → a random per-process
 * secret. The random fallback keeps single-process development working while making the
 * limitation loud (cross-process leases will fail signature verification, which is the safe
 * direction).
 */
function _resolveSecret() {
  const fromEnv = process.env[SECRET_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim().length >= 16) {
    return { secret: fromEnv.trim(), source: "env" };
  }

  try {
    const homedir = require("os").homedir();
    const file = path.join(homedir, SECRET_FILE_NAME);
    if (fs.existsSync(file)) {
      const stat = fs.statSync(file);
      // A world-readable signing key is not a key — on POSIX.
      //
      // [T2-BL 2026-11-16] On Windows, Node reports mode 0o666 for every ordinary file regardless of
      // its ACLs, so this test rejected EVERY Windows secret, the registry fell back to a per-process
      // random key, and cross-process leases could never verify. The warning even printed "readable by
      // other users (mode 666); ignoring it" for a file only that user could read. Found while porting
      // the lease to the Windows agents — the gate looked broken while the check was.
      const modeOk = process.platform === "win32" ? true : (stat.mode & 0o077) === 0;
      if (modeOk) {
        const value = fs.readFileSync(file, "utf8").trim();
        if (value.length >= 16) return { secret: value, source: "file" };
      } else {
        console.warn(
          `[write-lease] ${file} is readable by other users (mode ${(stat.mode & 0o777).toString(8)}); ` +
            "ignoring it. Run: chmod 600 " +
            file,
        );
      }
    }
  } catch (_err) {
    _noteSwallowed("_resolveSecret:secret-file", _err);
  }

  return { secret: crypto.randomBytes(32).toString("hex"), source: "ephemeral" };
}

/** Get (creating on first use) the process-wide authority.
 *
 * @param {object} [opts]
 * @param {string} [opts.root] Absolute workspace root. Defaults to the app source root.
 * @returns {WriteLeaseAuthority}
 */
function getAuthority(opts = {}) {
  if (_authority) return _authority;

  let root = opts.root;
  if (!root) {
    // paths.getPath is the canonical resolver; fall back to the repo root of this module.
    try {
      root = require("../paths").getPath("source") || process.cwd();
    } catch (_err) {
      root = path.resolve(__dirname, "../../..");
    }
  }
  _root = path.resolve(root);

  const { secret, source } = _resolveSecret();
  const sink = typeof opts.auditSink === "function" ? opts.auditSink : null;

  _authority = new WriteLeaseAuthority({
    secret,
    root: _root,
    auditSink: (entry) => {
      if (entry.type === "denied") {
        console.warn(`[write-lease] DENIED ${entry.reason}: ${entry.detail || ""} (path=${entry.path || "-"})`);
      }
      if (sink) {
        try {
          sink(entry);
        } catch (_err) {
          _noteSwallowed("auditSink:consumer", _err);
        }
      }
    },
  });

  if (source === "ephemeral") {
    console.warn(
      "[write-lease] No " +
        SECRET_ENV +
        " and no ~/" +
        SECRET_FILE_NAME +
        " — using a per-process secret. Leases can be issued and used inside this process only.",
    );
  }
  return _authority;
}

/** Test seam: drop the singleton (never used in production paths). */
function _resetForTests() {
  _authority = null;
  _root = null;
}

/**
 * The write gate. Every source-file write calls this before it touches disk.
 *
 * @param {object} ctx
 * @param {boolean} ctx.devMode          HQ developer instance — full authority.
 * @param {boolean} ctx.developerMode    Standard developer mode — authority minus the install dir.
 * @param {string} [ctx.leaseToken]      Signed lease token, if the caller presented one.
 * @param {string} ctx.filePath          Target path (absolute or root-relative).
 * @param {number} [ctx.lines]           Lines this write adds (for maxLines accounting).
 * @param {string} [ctx.taskKey]         The task the caller believes it is doing.
 * @returns {{ok:true, via:"devMode"|"developerMode"|"lease", leaseId?:string}
 *          |{ok:false, reason:string, detail?:string}}
 */
function authorizeWrite(ctx = {}) {
  const { devMode, developerMode, filePath, lines = 0 } = ctx;
  let { leaseToken, taskKey } = ctx;

  if (devMode && !leaseToken) return { ok: true, via: "devMode" };
  if (developerMode && !leaseToken) return { ok: true, via: "developerMode" };

  // No token supplied by the caller: fall back to the lease queued with this task. This is the
  // normal path for a delegated worker — it does not construct tokens, it is handed one.
  if (typeof leaseToken !== "string" || !leaseToken.trim()) {
    const taskLease = readTaskLease();
    if (taskLease) {
      leaseToken = taskLease.token;
      taskKey = taskKey || taskLease.taskKey;
    }
  }

  if (typeof leaseToken !== "string" || !leaseToken.trim()) {
    if (developerMode) return { ok: true, via: "developerMode" };
    return {
      ok: false,
      reason: "NO_WRITE_AUTHORITY",
      detail:
        "Developer mode is off and no write lease was presented. A delegated worker must be given " +
        "a lease token for the exact files it was asked to fix.",
    };
  }

  let authority;
  try {
    authority = getAuthority();
  } catch (err) {
    return { ok: false, reason: "LEASE_UNAVAILABLE", detail: (err && err.message) || String(err) };
  }

  const verdict = authority.authorize(leaseToken.trim(), { path: filePath, lines, taskKey });
  if (!verdict.ok) {
    return { ok: false, reason: verdict.reason, detail: verdict.detail };
  }
  return { ok: true, via: "lease", leaseId: verdict.leaseId };
}

/** Issue a lease. Throws on bad input — a weak grant must never be silent. */
function issueLease(request) {
  return getAuthority().issue(request);
}

/** Release a finished lease so its paths become available again. */
function releaseLease(token) {
  return getAuthority().release(token);
}

/** Revoke a lease permanently. */
function revokeLease(token) {
  return getAuthority().revoke(token);
}

/** Live leases (expired filtered out). */
function listActiveLeases() {
  return getAuthority().listActive();
}

/** Every permitted/denied write the authority has seen. */
function auditTrail() {
  return getAuthority().auditTrail();
}

module.exports = {
  SECRET_ENV,
  SECRET_FILE_NAME,
  TASK_LEASE_FILE,
  REASON,
  getAuthority,
  readTaskLease,
  authorizeWrite,
  issueLease,
  releaseLease,
  revokeLease,
  listActiveLeases,
  auditTrail,
  _resetForTests,
};
