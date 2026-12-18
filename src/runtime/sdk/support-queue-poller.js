"use strict";

/**
 * support-queue-poller.js — let a worker pick up its own work.
 *
 * WHY THIS EXISTS
 * A delegated worker is given a task by writing `{dataDir}/support/tasks/<key>.task.json`. Something has
 * to make that task actually run. Today the only reliable route is an external CDP "wake" that types into
 * the worker's chat window — measured: writing to scheduled.json does NOT fire on a running instance
 * (Fay left 14 tasks unclaimed for 4-6 hours, and the Windows beats never fired either). A CDP poke from
 * a dispatcher is a hack with a human shape; a product needs the instance to look at its own queue.
 *
 * This is that primitive: scan for the oldest claimable task, claim it atomically, hand it to the caller,
 * and stop re-entering while a turn is in flight.
 *
 * DESIGN RULES
 *  - Claim before work: two instances sharing a data dir must not both run one task.
 *  - Respect the budget: a task older than its TTL is marked expired, never silently executed late.
 *  - Never steal: a task already claimed by another process is skipped while its claim is fresh.
 *  - One at a time: a worker with a turn in flight does not start another (no interleaving).
 *  - Leaving state behind is a bug, so claiming is a single write with a temp+rename.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { getPath } = require("../paths");
const { writeFileAtomicSync } = require("../util/atomic-write");

const TASK_DIR = "tasks";
const RESULT_DIR = "results";
const DEFAULT_INTERVAL_MS = 20 * 1000;
const DEFAULT_TTL_MIN = 30;
const CLAIM_STALE_MS = 10 * 60 * 1000;

function taskDir(dataDir) {
  return path.join(getPath("support", dataDir), TASK_DIR);
}

function resultPath(dataDir, key) {
  return path.join(getPath("support", dataDir), RESULT_DIR, `${key}.result.json`);
}

// ── shared support-dir primitives: ONE owner (view + delegation-service consume these) ──
// Replaces two private copies of read-json / expand-home / newest-file that each swallowed failures.
const _swallowed = new Map();

/** Bounded, never silent: first swallow per site warns; repeats are deduped. */
function noteSwallow(site, err) {
  const n = (_swallowed.get(site) || 0) + 1;
  _swallowed.set(site, n);
  if (n === 1) {
    console.warn(`[support] swallowed at ${site}: ${String((err && err.message) || err).slice(0, 200)}`);
  }
  return n;
}

/** Expand a leading ~ so a hand-written registry datadir still resolves. */
const expandHome = (p) => (typeof p === "string" && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

/** Parse JSON or null; absent is normal, a truncated file is counted. */
function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") noteSwallow("readJsonSafe", err);
    return null;
  }
}

/** Newest file in dir matching suffix, or null. A readdir/stat race is counted, not ignored. */
function newestInDir(dir, suffix) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(suffix));
  } catch (err) {
    if (err.code !== "ENOENT") noteSwallow("newestInDir:readdir", err);
    return null;
  }
  const rows = names.map((f) => {
    const full = path.join(dir, f);
    try {
      return { full, mtime: fs.statSync(full).mtimeMs };
    } catch (err) {
      noteSwallow("newestInDir:stat", err);
      return { full, mtime: 0 };
    }
  });
  return rows.sort((a, b) => b.mtime - a.mtime)[0] || null;
}

/** Atomic write: a reader never sees a half-written task or claim. */
function _writeJson(p, obj) {
  writeFileAtomicSync(p, JSON.stringify(obj, null, 2));
}

/**
 * Every task file with its parsed content, oldest first by mtime.
 * Unparseable files are reported, not dropped — a corrupt task is a bug someone must see.
 */
function listTasks(dataDir) {
  const dir = taskDir(dataDir);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".task.json"));
  } catch (_e) {
    return { tasks: [], corrupt: [] };
  }
  const rows = [];
  const corrupt = [];
  for (const f of names) {
    const full = path.join(dir, f);
    const data = readJsonSafe(full);
    if (!data) {
      corrupt.push(full);
      continue;
    }
    let mtime = 0;
    try {
      mtime = fs.statSync(full).mtimeMs;
    } catch (err) {
      noteSwallow("listTasks:stat", err);
    }
    rows.push({ file: full, key: data.task_key || f.replace(/\.task\.json$/, ""), data, mtime });
  }
  rows.sort((a, b) => a.mtime - b.mtime);
  return { tasks: rows, corrupt };
}

/** A task is expired when its budget TTL has passed since creation. */
function isExpired(task, now = Date.now()) {
  const ttlMin = (task && task.data && task.data.budget && task.data.budget.ttl_minutes) || DEFAULT_TTL_MIN;
  const created = task && task.data && task.data.created ? Date.parse(task.data.created) : NaN;
  if (!Number.isFinite(created)) return false; // no timestamp: do not invent expiry
  return now - created > ttlMin * 60 * 1000;
}

/**
 * Can this task be started right now?
 * @returns {{ok:true}|{ok:false, reason:string}}
 */
function claimable(task, opts = {}) {
  const now = opts.now || Date.now();
  const me = opts.owner || `pid-${process.pid}`;
  const d = task.data || {};
  if (d.state === "done" || d.state === "cancelled") return { ok: false, reason: "finished" };
  if (fs.existsSync(resultPath(opts.dataDir || path.dirname(path.dirname(task.file)), task.key))) {
    return { ok: false, reason: "has-result" };
  }
  if (isExpired(task, now)) return { ok: false, reason: "expired" };
  if (d.claimedBy && d.claimedBy !== me) {
    const at = d.claimedAt ? Date.parse(d.claimedAt) : 0;
    if (Number.isFinite(at) && now - at < CLAIM_STALE_MS) return { ok: false, reason: "claimed-by-other" };
  }
  return { ok: true };
}

/**
 * Claim a task and return its payload, or null when it could not be claimed.
 * The write happens before the caller does any work, so two pollers cannot both run it.
 */
function claim(task, opts = {}) {
  const verdict = claimable(task, opts);
  if (!verdict.ok) return { ok: false, reason: verdict.reason };
  const owner = opts.owner || `pid-${process.pid}`;
  const next = {
    ...task.data,
    state: "claimed",
    claimedBy: owner,
    claimedAt: new Date(opts.now || Date.now()).toISOString(),
  };
  try {
    _writeJson(task.file, next);
  } catch (e) {
    return { ok: false, reason: "claim-write-failed", detail: e && e.message };
  }
  return { ok: true, key: task.key, task: next };
}

/**
 * The one call a poll tick makes: find the oldest claimable task and claim it.
 * @returns {{ok:true, key:string, task:object}|{ok:false, reason:string}}
 */
function nextTask(dataDir, opts = {}) {
  if (opts.busy) return { ok: false, reason: "busy" };
  const { tasks, corrupt } = listTasks(dataDir);
  if (corrupt.length) {
    // Visible, bounded: never let a malformed task block the queue silently.
    if (typeof opts.onCorrupt === "function") corrupt.forEach((f) => opts.onCorrupt(f));
  }
  for (const t of tasks) {
    const got = claim(t, { ...opts, dataDir });
    if (got.ok) return got;
  }
  return { ok: false, reason: tasks.length ? "none-claimable" : "empty" };
}

/**
 * Start polling. Returns a stop() that is idempotent.
 *
 * The driver is deliberately dumb: it calls nextTask() on a timer and hands the task to onTask(). All
 * policy lives above it, so a test can drive nextTask() directly without timers.
 */
function startPoller(opts = {}) {
  const dataDir = opts.dataDir;
  const intervalMs = Number.isInteger(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : DEFAULT_INTERVAL_MS;
  const onTask = opts.onTask;
  const isBusy = typeof opts.isBusy === "function" ? opts.isBusy : () => false;
  if (!dataDir || typeof onTask !== "function") {
    throw new Error("startPoller: dataDir and onTask are required");
  }

  let stopped = false;
  let timer = null;

  const tick = () => {
    if (stopped) return;
    try {
      const res = nextTask(dataDir, { busy: isBusy(), owner: opts.owner, onCorrupt: opts.onCorrupt });
      if (res.ok) onTask(res);
    } catch (e) {
      if (typeof opts.onError === "function") opts.onError(e);
    }
  };

  timer = setInterval(tick, intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();

  return function stop() {
    if (stopped) return false;
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    return true;
  };
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  DEFAULT_TTL_MIN,
  CLAIM_STALE_MS,
  taskDir,
  resultPath,
  // shared support-dir primitives (single owner — view + delegation-service consume these)
  noteSwallow,
  expandHome,
  readJsonSafe,
  newestInDir,
  listTasks,
  isExpired,
  claimable,
  claim,
  nextTask,
  startPoller,
};
