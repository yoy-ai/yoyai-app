"use strict";

/**
 * delegation-service.js — the product-side half of tiered support agents.
 *
 * WHY THIS EXISTS
 * Everything that made sub-agents work today lives in HQ python scripts
 * (~/YOY/ops/delegate-debt.py, delegate-fanout.py, cdp-wake.py). A YOY user has none of that: there is
 * no delegate tool, no registry the app reads, and no way for a main agent to hand a scoped task to a
 * worker. Measured consequence: the entire sub-agent capability is invisible in the product - the fleet
 * work only exists because a human (me) runs scripts.
 *
 * This module is the app-side primitive: read a registry, choose a suitable worker, write a task and a
 * scoped lease into that worker's support directory, and hand the caller a plan. Waking the worker is
 * injectable so the product can use its own channel and tests can observe without side effects.
 *
 * DESIGN RULES
 *  - Never invent work: a delegation names an objective and a done-criterion, or it is refused.
 *  - Never widen authority: a lease is minted only for the exact paths listed, and only when paths are
 *    given. A task with no paths is read-only by construction.
 *  - Never silently pick a busy worker: a worker with an unfinished task in its support dir is skipped.
 *  - Failures are returned, not thrown at the caller's stack: the main agent needs a reason it can
 *    report, not a TypeError.
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");

// Single owner for the support-dir primitives: ~ expansion, safe JSON, the task scan, the swallow sink.
const {
  expandHome: _expand,
  noteSwallow,
  readJsonSafe,
  listTasks,
  resultPath,
} = require("./support-queue-poller");

const TASK_DIR = "tasks";
const RESULT_DIR = "results";

/** Machine-readable failure reasons, so a main agent can tell the user what to fix. */
const REASON = Object.freeze({
  NO_REGISTRY: "NO_REGISTRY",
  NO_WORKER: "NO_WORKER",
  BAD_REQUEST: "BAD_REQUEST",
  WRITE_FAILED: "WRITE_FAILED",
  LEASE_FAILED: "LEASE_FAILED",
});

/** Default registry location inside an instance's own data dir. */
function defaultRegistryPath(dataDir) {
  return path.join(getPath("support", dataDir), "registry.json");
}

/**
 * Read a registry. Accepts both shapes seen in the fleet: { agents: {..} } and a bare map.
 * Returns {} on any problem — an absent registry means "no workers", never an exception.
 */
function readRegistry(file) {
  const parsed = readJsonSafe(_expand(file));
  const agents = parsed && parsed.agents ? parsed.agents : parsed;
  return agents && typeof agents === "object" ? agents : {};
}

/** Count unfinished tasks in a worker's support dir. Missing dir = 0. */
function openTaskCount(dataDir) {
  // Same scan as the poller's listTasks — corrupt files count as open (a human must see them).
  const root = _expand(dataDir);
  const listed = listTasks(root);
  const open = listed.tasks.filter((t) => !fs.existsSync(resultPath(root, t.key))).length;
  return open + listed.corrupt.length;
}

/**
 * Choose a worker.
 *
 * @param {object} agents registry map
 * @param {object} [opts]
 * @param {string} [opts.prefer] worker id to use when it is viable
 * @param {function} [opts.isAlive] (entry) => boolean; default assumes alive
 * @returns {{ok:true, id:string, entry:object}|{ok:false, reason:string, detail:string}}
 */
function pickWorker(agents, opts = {}) {
  const ids = Object.keys(agents || {});
  if (!ids.length) {
    return { ok: false, reason: REASON.NO_REGISTRY, detail: "registry has no agents" };
  }
  const isAlive = typeof opts.isAlive === "function" ? opts.isAlive : () => true;

  const viable = [];
  const skipped = [];
  for (const id of ids) {
    const entry = agents[id] || {};
    if (!entry.datadir) {
      skipped.push(`${id}: no datadir`);
      continue;
    }
    if (openTaskCount(entry.datadir) > 0) {
      skipped.push(`${id}: busy`);
      continue;
    }
    if (!isAlive(entry)) {
      skipped.push(`${id}: not alive`);
      continue;
    }
    viable.push({ id, entry });
  }

  if (!viable.length) {
    return { ok: false, reason: REASON.NO_WORKER, detail: `no usable worker (${skipped.join(", ") || "none"})` };
  }
  const preferred = opts.prefer ? viable.find((v) => v.id === opts.prefer) : null;
  const chosen = preferred || viable[0];
  return { ok: true, id: chosen.id, entry: chosen.entry };
}

/** Deterministic, filesystem-safe task key. */
function taskKeyFor(objective) {
  const slug = String(objective || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `t-${Date.now().toString(36)}-${slug || "task"}`;
}

/**
 * Delegate a task to a worker.
 *
 * @param {object} req
 * @param {string} req.objective        what to do (required)
 * @param {string} req.doneCriteria     how the worker proves it (required)
 * @param {string[]} [req.paths]        files the worker may write; omit for read-only
 * @param {string} [req.registryPath]   registry file (default {dataDir}/support/registry.json)
 * @param {string} [req.prefer]         worker id to prefer
 * @param {function} [req.isAlive]      liveness probe
 * @param {function} [req.wake]         (worker) => void|Promise, called after the files are written
 * @param {object} [req.lease]          { maxFiles, maxLines, ttlMs } for the write lease
 * @returns {{ok:true, worker:string, taskKey:string, taskFile:string, leaseFile:string|null}
 *          |{ok:false, reason:string, detail:string}}
 */
function delegate(req = {}) {
  const { objective, doneCriteria, paths, registryPath, prefer, isAlive, wake, lease } = req;
  if (typeof objective !== "string" || !objective.trim()) {
    return { ok: false, reason: REASON.BAD_REQUEST, detail: "objective is required" };
  }
  if (typeof doneCriteria !== "string" || !doneCriteria.trim()) {
    return { ok: false, reason: REASON.BAD_REQUEST, detail: "doneCriteria is required" };
  }
  if (paths !== undefined && (!Array.isArray(paths) || paths.some((p) => typeof p !== "string" || !p.trim()))) {
    return { ok: false, reason: REASON.BAD_REQUEST, detail: "paths must be an array of non-empty strings" };
  }

  const agents = readRegistry(registryPath || defaultRegistryPath(req.dataDir || "."));
  const picked = pickWorker(agents, { prefer, isAlive });
  if (!picked.ok) return picked;

  const workerDir = _expand(picked.entry.datadir);
  const taskKey = taskKeyFor(objective);
  const support = path.join(workerDir, "support");
  const taskFile = path.join(support, TASK_DIR, `${taskKey}.task.json`);

  try {
    fs.mkdirSync(path.join(support, TASK_DIR), { recursive: true });
    fs.writeFileSync(
      taskFile,
      JSON.stringify(
        {
          task_key: taskKey,
          objective: String(objective).trim(),
          done_criteria: String(doneCriteria).trim(),
          paths: Array.isArray(paths) ? paths : [],
          readOnly: !Array.isArray(paths) || paths.length === 0,
          delegated_by: req.delegatedBy || "main-agent",
          created: new Date().toISOString(),
          budget: { max_steps: req.maxSteps || 20, ttl_minutes: req.ttlMinutes || 30 },
          state: "queued",
        },
        null,
        2,
      ),
    );
  } catch (e) {
    return { ok: false, reason: REASON.WRITE_FAILED, detail: `could not write task file: ${e && e.message}` };
  }

  // Lease only when writes are requested. The authority needs the worker's own root and secret, so a
  // caller that cannot mint one gets a clear refusal rather than a task the worker cannot act on.
  let leaseFile = null;
  if (Array.isArray(paths) && paths.length > 0) {
    try {
      const registry = require("./write-lease-registry");
      const auth = registry.getAuthority({ root: _expand(picked.entry.root || picked.entry.datadir) });
      const issued = auth.issue({
        paths,
        taskKey,
        maxFiles: lease && Number.isInteger(lease.maxFiles) ? lease.maxFiles : paths.length,
        maxLines: lease && Number.isInteger(lease.maxLines) ? lease.maxLines : 200,
        ttlMs: lease && Number.isFinite(lease.ttlMs) ? lease.ttlMs : 30 * 60 * 1000,
      });
      leaseFile = path.join(support, "lease.json");
      fs.writeFileSync(leaseFile, JSON.stringify({ token: issued.token, taskKey, paths, expiresAt: issued.expiresAt }, null, 2));
    } catch (e) {
      return { ok: false, reason: REASON.LEASE_FAILED, detail: `could not mint lease: ${e && e.message}` };
    }
  }

  if (typeof wake === "function") {
    try {
      wake({ id: picked.id, ...picked.entry, taskKey });
    } catch (err) {
      // The task and lease are on disk; a failed wake is recoverable (the poller retries). Record it
      // through the bounded sink instead of swallowing it: a silently failed wake is exactly how 14
      // tasks sat unclaimed for hours.
      noteSwallow("delegation:wake", err);
    }
  }

  return { ok: true, worker: picked.id, taskKey, taskFile, leaseFile };
}

module.exports = {
  REASON,
  defaultRegistryPath,
  readRegistry,
  openTaskCount,
  pickWorker,
  taskKeyFor,
  delegate,
};
