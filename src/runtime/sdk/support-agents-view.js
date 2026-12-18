"use strict";

/**
 * support-agents-view.js — read-only view of a support team, for the UI.
 *
 * WHY THIS EXISTS
 * Layer 1 and 2 of the visibility spec describe a single agent's turn. Nothing describes the TEAM: today
 * a user cannot see that any worker exists, what it is doing, or what it last produced. Measured: worker
 * results land in `support/results/*.json` and are never surfaced anywhere. So "my AI has a team" is
 * invisible in the product even when the team is working.
 *
 * This module is data only — no writes, no side effects, no capability change. It answers one question for
 * the renderer: what is each support agent doing right now?
 *
 * DESIGN RULES
 *  - Read-only by construction: nothing here mutates a task, a lease or a registry.
 *  - Never throw at the caller: a broken registry or a corrupt task yields a row with a reason, not a
 *    stack trace in the UI.
 *  - Say what is unknown: "alive" requires a probe; without one the field is null, never guessed.
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const { noteOnce } = require("../once-log"); // bounded once-per-site swallow trace

// Single owner for the support-dir primitives (support-queue-poller.js). This module used to carry its
// own _readJson / _expand / _newest copies, and its task scan re-implemented listTasks. Three copies of
// the same helpers is how four catch blocks drifted into bare comments.
const {
  listTasks,
  resultPath,
  noteSwallow,
  expandHome,
  readJsonSafe,
  newestInDir,
} = require("./support-queue-poller");

const MAX_LAST_RESULT_CHARS = 160;
// A snapshot older than this is history, not state. The panel must say so rather than paint a stale green.
const SNAPSHOT_STALE_MIN = 15;

/**
 * Describe a worker that lives on another machine.
 *
 * The IPC handler cannot ssh, so the only truth available here is the ops snapshot. A missing snapshot
 * reports "remote" with a reason instead of fabricating counts; a stale one is labelled with its age so a
 * reader treats it as history. Extracted from describeWorker on 2026-11-17: inline, it pushed that function
 * to complexity 32, which is a new warning the refactor work is not allowed to add.
 */
function describeRemoteWorker(id, entry, host, opts) {

    // [2026-11-17] The IPC handler cannot ssh, so a remote worker used to report "remote" with no counts at
    // all — and since every worker in this fleet is remote, the panel showed Boss nothing about the fleet he
    // actually runs. The ops layer now publishes a snapshot; merge it here, and carry its AGE so the UI can say
    // how old the data is instead of implying it is live.
    const snap = opts.snapshot && opts.snapshot.workers && opts.snapshot.workers[id];
    const snapAgeMin = opts.snapshot && opts.snapshot.generatedAt
      ? Math.max(0, Math.round((Date.now() - opts.snapshot.generatedAt) / 60000))
      : null;
    if (!snap) {
      return {
        id,
        state: "remote",
        alive: null,
        port: entry.port || null,
        tier: entry.tier || null,
        owner: entry.owner || null,
        host,
        openTasks: [],
        lastResult: null,
        corruptTasks: 0,
        reason: "on another host; no ops snapshot for it yet",
      };
    }
    const stale = snap.staleOpenTasks || 0;
    const openN = snap.openTasks || 0;
    // Same rule as local: a queue is not progress. Only a fresh claim would make it "working", and the
    // snapshot does not carry claim times, so it reports stuck/idle and says which source it used.
    const state = openN === 0 ? "idle" : "stuck";
    return {
      id,
      state,
      alive: snap.alive === true ? true : snap.alive === false ? false : null,
      port: snap.port || entry.port || null,
      tier: entry.tier || null,
      owner: entry.owner || null,
      host,
      openTasks: (snap.tasks || []).map((t) => ({ key: t.key, ageMinutes: t.ageMinutes })),
      staleOpenTasks: stale,
      lastResult: null,
      corruptTasks: 0,
      stateSource: snapAgeMin !== null && snapAgeMin > SNAPSHOT_STALE_MIN ? "ops-snapshot-stale" : "ops-snapshot",
      snapshotAgeMinutes: snapAgeMin,
      reason: snapAgeMin !== null && snapAgeMin > SNAPSHOT_STALE_MIN
        ? `ops snapshot is ${snapAgeMin}m old — treat as history, not live state`
        : null,
    };
}

/** One worker's current state. */
function describeWorker(id, entry, opts = {}) {
  const dataDir = expandHome(entry && entry.datadir);
  if (!dataDir) {
    return { id, state: "unknown", reason: "no datadir in registry" };
  }

  // [T2-BS] A worker on another machine cannot be inspected from here without ssh, and an IPC handler
  // must never open ssh connections. Saying "idle" for a remote worker would be a lie the panel paints
  // as a green dot, so remote entries report themselves as remote and let the ops layer fill them in.
  const host = entry && entry.host;
  const isLocal = !host || host === "local" || host === "localhost";
  if (!isLocal) {
    return describeRemoteWorker(id, entry, host, opts);
  }
  const support = getPath("support", dataDir);
  const resDir = path.join(support, "results");

  // Task scan comes from the single owner: listTasks already reports corrupt files instead of
  // dropping them, so this module no longer needs its own readdir + parse + corrupt-count loop.
  const listed = listTasks(dataDir);
  const corrupt = listed.corrupt.length;
  const openTasks = [];
  for (const t of listed.tasks) {
    if (fs.existsSync(resultPath(dataDir, t.key))) continue;
    openTasks.push({
      key: t.key,
      objective: String(t.data.objective || "").slice(0, MAX_LAST_RESULT_CHARS),
      state: t.data.state || "queued",
      claimedBy: t.data.claimedBy || null,
      claimedAt: t.data.claimedAt || null,
      readOnly: t.data.readOnly === true,
      created: t.data.created || null,
      mtime: Number.isFinite(t.mtime) ? t.mtime : null,
    });
  }

  const lastResult = (() => {
    const n = newestInDir(resDir, ".result.json");
    if (!n) return null;
    const d = readJsonSafe(n.full) || {};
    // [T2-BX 2026-11-16] Validate against the result contract so the panel can show "unverified"
    // instead of a green dot. A worker's `done` with no numbers used to look identical to a verified
    // one - and one of them had changed nothing at all in the tree.
    let verdict = "unknown";
    let verdictReason = null;
    try {
      const contract = require("./result-contract");
      const v = contract.validate(d);
      verdict = v.ok ? (v.state === "done" ? "verified" : v.state) : "unverified";
      verdictReason = v.ok ? null : v.reason;
    } catch (_e) {
      noteOnce("support-agents-view:lastResult:contract-validate", _e);
      verdict = "unknown";
    }
    return {
      key: String(d.task_key || path.basename(n.full).replace(/\.result\.json$/, "")),
      state: d.state || "unknown",
      summary: String(d.summary || d.verification || "").slice(0, MAX_LAST_RESULT_CHARS),
      at: new Date(n.mtime).toISOString(),
      verdict,
      verdictReason,
      confidence: typeof d.confidence === "number" ? d.confidence : null,
    };
  })();

  const alive = typeof opts.isAlive === "function" ? opts.isAlive(entry) : null;

  // [2026-11-17] A queue is not progress. Measured that morning: 19 tasks across 7 workers sat unclaimed for
  // 5-22 HOURS while this view reported every one of them as "working" - it inferred work from openTasks.length
  // alone. The panel must not say a worker is working when nobody has started the task. Truth order:
  //   claimed recently  -> working
  //   queue, nobody claimed -> stuck (the dispatch gap; the panel shows it in red)
  //   no queue          -> idle
  const CLAIM_FRESH_MS = 60 * 60 * 1000;
  const STALE_TASK_MS = 30 * 60 * 1000;
  const now = Date.now();
  const claimedRecently = openTasks.some((t) => {
    const ts = t.claimedAt ? Date.parse(t.claimedAt) : NaN;
    return Number.isFinite(ts) ? now - ts < CLAIM_FRESH_MS : Boolean(t.claimedBy);
  });
  const staleOpenTasks = openTasks.filter((t) => {
    // created comes from the task JSON; mtime is when the file landed (dispatch). Use whichever exists — a
    // staleness that silently reports 0 because tasks omit `created` is exactly the blind spot this fixes.
    const ts = t.created ? Date.parse(t.created) : Number.isFinite(t.mtime) ? t.mtime : NaN;
    return Number.isFinite(ts) ? now - ts > STALE_TASK_MS : false;
  }).length;
  const state = claimedRecently ? "working" : openTasks.length ? "stuck" : "idle";

  return {
    id,
    state,
    alive,
    port: entry.port || null,
    tier: entry.tier || null,
    owner: entry.owner || null,
    openTasks,
    staleOpenTasks,
    lastResult,
    corruptTasks: corrupt,
  };
}

/**
 * Build the whole team view.
 *
 * @param {object} req
 * @param {string} req.registryPath  registry file (may not exist -> empty team)
 * @param {function} [req.isAlive]   (entry) => boolean; omit to leave alive as null
 * @returns {{agents: object[], counts: object, registry: string}}
 */
function buildTeamView(req = {}) {
  const registryPath = expandHome(req.registryPath);
  const agents = {};
  if (registryPath) {
    const parsed = readJsonSafe(registryPath);
    const map = parsed && parsed.agents ? parsed.agents : parsed;
    if (map && typeof map === "object") Object.assign(agents, map);
  }

  // Ops-published snapshot for workers the IPC cannot reach. Missing file is normal (ops may not have run yet).
  const snapshot = req.statusPath ? readJsonSafe(expandHome(req.statusPath)) : null;
  const reqWithSnap = snapshot ? { ...req, snapshot } : req;

  const rows = Object.keys(agents).map((id) => describeWorker(id, agents[id], reqWithSnap));
  const counts = {
    total: rows.length,
    working: rows.filter((r) => r.state === "working").length,
    idle: rows.filter((r) => r.state === "idle").length,
    unknown: rows.filter((r) => r.state === "unknown").length,
    remote: rows.filter((r) => r.state === "remote").length,
    // stuck = has queued work and nobody claimed it. Without this the panel called stranded workers "working".
    stuck: rows.filter((r) => r.state === "stuck").length,
    staleOpenTasks: rows.reduce((n, r) => n + (r.staleOpenTasks || 0), 0),
    openTasks: rows.reduce((n, r) => n + (r.openTasks ? r.openTasks.length : 0), 0),
    // Top-level so a UI can warn without walking every row.
    unverifiedResults: rows.filter((r) => r.lastResult && r.lastResult.verdict === "unverified").length,
  };

  return { agents: rows, counts, registry: registryPath || null };
}

module.exports = { buildTeamView, describeWorker };
