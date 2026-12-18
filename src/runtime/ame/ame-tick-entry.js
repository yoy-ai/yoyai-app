/**
 * [AME v2 Wave 4.1] Tick Entry — THE IGNITION WIRE.
 *
 * The 2026-11-01 review (Eric, Boss-directed) found the hard truth about
 * Waves 0–3: every new API (runStep0Preflight / recordLearning / auditLedger /
 * hasRunnableWork / markDeterministicFailure) had ZERO production call sites.
 * Only the vitest suites imported them. The engine was a library with a green
 * test badge and no engine bay — the exact disease loop-engine already had
 * (RefineLoop / ConvergenceTracker referenced only by unit tests).
 *
 * This module is the missing consumer. One call — runTick() — performs the
 * whole per-beat contract that prompt-driven ticks used to hand-roll (and
 * hand-roll wrong):
 *
 *   1. STEP 0 preflight      (STOP gate / ledger parseable / lock hygiene /
 *                             env paths / watchdog / budget floor)
 *   2. ZERO-TOKEN work scan  (dir-level: every mission ledger, not just one
 *                             instance — the Wave 1 gap)
 *   3. decision              work | stand-down | blocked  (+ exit code)
 *   4. learning loop         recordLearning()  — one honest sentence per beat
 *   5. pattern recall        getRelevantPatterns() for the NEXT beat's prompt
 *   6. ledger audit          auditLedger()  (opt-in, on the ledger you name)
 *   7. metrics               recordTick()   — the data answers "is it working?"
 *
 * Contract (load-bearing, do not soften):
 *   - A failed preflight NEVER proceeds. Fail-closed.
 *   - "No runnable work" exits with NO_WORK (2) so a caller cannot burn an LLM
 *     session rediscovering it at full token cost.
 *   - A fenced unit (deterministic failure) is surfaced, never silently retried.
 *   - This module is a WIRING layer: it owns no policy of its own.
 *
 * CLI:
 *   node src/runtime/ame/ame-tick-entry.js --data-dir <dir> [--json]
 *   node src/runtime/ame/ame-tick-entry.js --data-dir <dir> --learn "<sentence>"
 *   node src/runtime/ame/ame-tick-entry.js --data-dir <dir> --audit-ledger <md>
 *
 * Exit codes: 0 = work available · 2 = stand down (no runnable work)
 *             3 = preflight failed · 1 = error
 *
 * Protocol doc: src/runtime/ame/AME-tick-protocol.md (tracked, colocated)
 */

const fs = require("fs");
const path = require("path");

const { MissionStore, MISSION_STATUS } = require("./mission-store");
const { runStep0Preflight } = require("./step0-preflight");
const { recordLearning, getRelevantPatterns } = require("./learn-recorder");
const { recordTick, summarizeMetrics } = require("./metrics-recorder");
const { auditLedger } = require("./ledger-audit");
const { missionsDirFor } = require("./reentry-inject");

const DECISION = Object.freeze({
  WORK: "work",
  STAND_DOWN: "stand-down",
  BLOCKED: "blocked",
});

const EXIT = Object.freeze({
  WORK: 0,
  NO_WORK: 2,
  PREFLIGHT_FAIL: 3,
  ERROR: 1,
});

// [debt 2026-11-13] Single owners for shapes that were hand-rolled 4+ times in
// this file: debug-gated voice, failed-scan row, never-die-on-hub wrapper.
function _msg(e) { return e && e.message ? e.message : String(e); }
function _debugVoice(where, e, ...rest) { if (process.env.AME_TICK_DEBUG) console.warn(`[ame-tick] ${where} failed:`, ...rest, _msg(e)); }
function _failedRow(id, reason) { return { id, runnable: false, reason, updatedAt: 0, attempts: Infinity }; }
function _safely(thunk, fallback) { try { return thunk(); } catch (e) { return fallback(e); } }

/** Resolve the missions dir: explicit override wins, else derived from dataDir. */
function resolveMissionsDir(opts = {}) {
  if (opts.missionsDir) return opts.missionsDir;
  if (opts.dataDir) return missionsDirFor(opts.dataDir);
  return null;
}

/**
 * List mission ledgers on disk (dir-level scan).
 * @returns {Array<{id: string, dir: string, ledgerPath: string}>}
 */
function listMissions(missionsDir) {
  if (!missionsDir) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(missionsDir, { withFileTypes: true });
  } catch (e) {
    _debugVoice("missions-dir read", e, missionsDir);
    return [];
  }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(missionsDir, ent.name);
    const ledgerPath = path.join(dir, "mission.json");
    if (!fs.existsSync(ledgerPath)) continue;
    out.push({ id: ent.name, dir, ledgerPath });
  }
  return out;
}

/**
 * ZERO-TOKEN work scan across EVERY mission ledger.
 *
 * [Wave 4 gap fix] Wave 1's hasRunnableWork() answers for ONE MissionStore.
 * A real profile holds many missions (Eric's journal had 5: 1 fully parked,
 * 1 running with 4 pending). Scanning per-instance means a tick can honestly
 * report "nothing to do" while another mission has runnable units — the
 * "starved but looks idle" failure. This scans the directory.
 *
 * @returns {{runnable: boolean, missionId: string|null, next: object|null,
 *            reason: string, candidates: Array}}
 */
function scanRunnableWork(missionsDir, opts = {}) {
  const result = { runnable: false, missionId: null, next: null, reason: "no-missions", candidates: [] };
  const missions = listMissions(missionsDir);
  if (missions.length === 0) return result;

  // [B2 fix 2026-11-02] default work window: production tick callers use the
  // minimal invocation (protocol doc "Minimal" form) which never passed a
  // window — that left the estMinutes fit-gate permanently bypassed
  // (windowMs == null ⇒ every unit "fits") and the Wave 1.3 claim→die→stale
  // loop re-opened. Default to 25 min (the protocol's own "Full" example
  // value); pass an explicit windowMs (0 = gate fully off) to override.
  if (typeof opts.windowMs !== "number" || opts.windowMs < 0) {
    opts = { ...opts, windowMs: 25 * 60 * 1000 };
  }

  const scored = [];
  for (const m of missions) {
    let store;
    let data;
    try {
      store = new MissionStore({ dir: m.dir, id: m.id });
      data = store.load();
    } catch (e) {
      // A ledger that cannot even be constructed/loaded is a real condition:
      // it is surfaced as a candidate row AND voiced under debug, never dropped.
      _debugVoice("ledger-load", e, m.id);
      scored.push(_failedRow(m.id, `ledger-load-threw: ${_msg(e)}`));
      continue;
    }
    if (!data) {
      scored.push(_failedRow(m.id, "unreadable-ledger"));
      continue;
    }
    if (data.status && data.status !== MISSION_STATUS.ACTIVE) {
      scored.push(_failedRow(m.id, `mission-${data.status}`));
      continue;
    }
    let hrw;
    try {
      hrw = store.hasRunnableWork(opts);
    } catch (e) {
      _debugVoice("work-scan", e, m.id);
      scored.push(_failedRow(m.id, `scan-threw: ${_msg(e)}`));
      continue;
    }
    const nextUnit = hrw.next || null;
    const unit = nextUnit ? (data.units || []).find((u) => u.id === nextUnit.id) : null;
    scored.push({
      id: m.id,
      objective: data.objective || "",
      runnable: !!hrw.runnable,
      next: nextUnit,
      reason: hrw.reason || "",
      updatedAt: Number(data.updatedAt) || 0,
      // Ranking: cheapest-to-flip first (fewest attempts), then most recently
      // active mission (continuity beats random). A unit on attempt 4 is closer
      // to the cap and further from done — it is NOT the cheaper bet.
      attempts: unit && typeof unit.attempts === "number" ? unit.attempts : 0,
      estMinutes: unit && typeof unit.estMinutes === "number" ? unit.estMinutes : null,
    });
  }

  result.candidates = scored.map(({ id, runnable, reason, attempts }) => ({ id, runnable, reason, attempts }));

  const runnableRows = scored.filter((s) => s.runnable && s.next);
  if (runnableRows.length === 0) {
    const fenced = scored.find((s) => String(s.reason).startsWith("deterministic-failure"));
    const capBlocked = scored.find((s) => String(s.reason).startsWith("cap-blocked"));
    if (fenced) result.reason = `${fenced.id}: ${fenced.reason}`;
    else if (capBlocked) result.reason = `${capBlocked.id}: ${capBlocked.reason}`;
    else if (scored.every((s) => !s.runnable))
      result.reason = scored.map((s) => `${s.id}:${s.reason}`).join(" | ") || "no-runnable-work";
    return result;
  }

  runnableRows.sort((a, b) => {
    if (a.attempts !== b.attempts) return a.attempts - b.attempts;
    // [B2 fix 2026-11-02] fit-first tiebreaker: with equal attempt cost, a
    // unit that fits the window (or declares no estimate) must outrank a
    // longer one — otherwise the picker can hand a 45-min unit to a 10-min
    // window even when an 8-min sibling was runnable.
    const aFit = a.estMinutes == null ? 0 : a.estMinutes;
    const bFit = b.estMinutes == null ? 0 : b.estMinutes;
    if (aFit !== bFit) return aFit - bFit;
    return b.updatedAt - a.updatedAt;
  });
  const pick = runnableRows[0];
  result.runnable = true;
  result.missionId = pick.id;
  result.next = pick.next;
  result.objective = pick.objective || "";
  result.reason = "ok";
  return result;
}

/**
 * Run ONE full AME tick. This is the production entry point.
 *
 * @param {object} opts
 * @param {string} [opts.dataDir]            instance data dir (pattern-hub identity)
 * @param {string} [opts.missionsDir]        explicit missions dir (overrides dataDir)
 * @param {string} [opts.repoDir]            expected repo root (env self-check)
 * @param {string} [opts.homeDir]            expected home (env self-check)
 * @param {number} [opts.budgetRemaining]    actions left in this tick's budget
 * @param {number} [opts.minBudget=3]        floor below which we refuse to start
 * @param {number} [opts.windowMs]           remaining tick window (unit fit)
 * @param {number} [opts.maxUnitAttempts=5]  attempt cap
 * @param {object} [opts.learning]           {text, errorSignature?, dimension?, severity?}
 * @param {object} [opts.audit]              {ledgerMarkdown | ledgerPath, referenceBranch?}
 * @param {object} [opts.probes]             pass-through preflight probes (tests)
 * @param {object} [opts.step0]              raw opts override for preflight
 * @returns {Promise<object>} tick report + exitCode + instruction packet
 */
async function runTick(opts = {}) {
  const missionsDir = resolveMissionsDir(opts);
  const dataDir = opts.dataDir || "";
  const at = new Date().toISOString();
  const report = {
    ok: false,
    at,
    decision: DECISION.BLOCKED,
    exitCode: EXIT.ERROR,
    missionsDir,
    dataDir,
    preflight: null,
    work: null,
    patterns: [],
    learning: null,
    audit: null,
    metrics: null,
    instruction: "",
    errors: [],
  };

  if (!missionsDir) {
    report.errors.push("no missionsDir: pass --data-dir or --missions-dir");
    report.instruction = "AME tick REFUSED: no missions directory resolved. Nothing was run.";
    return report;
  }

  // ── 1. STEP 0 preflight — fail-closed ────────────────────────────────
  let pf;
  try {
    pf = runStep0Preflight({
      missionsDir,
      homeDir: opts.homeDir,
      repoDir: opts.repoDir,
      budgetRemaining: opts.budgetRemaining,
      minBudget: opts.minBudget,
      probes: opts.probes,
      ...(opts.step0 || {}),
    });
    if (pf && typeof pf.then === "function") pf = await pf;
  } catch (e) {
    report.errors.push(`preflight threw: ${_msg(e)}`);
    report.preflight = { pass: false, failures: [{ check: "preflight", reason: _msg(e) }], notes: [] };
    report.instruction = `AME tick BLOCKED: preflight crashed (${_msg(e)}). Do not open an LLM session.`;
    return report;
  }
  report.preflight = pf;

  if (!pf.pass) {
    report.decision = DECISION.BLOCKED;
    report.exitCode = EXIT.PREFLIGHT_FAIL;
    const failedChecks = (pf.failures || []).map((f) => f.check);
    report.budgetBlocked = failedChecks.includes("budget");
    report.instruction =
      `AME tick BLOCKED at STEP 0 — zero tokens spent, no session opened.\n` +
      `Failures:\n` +
      (pf.failures || []).map((f) => `  - [${f.check}] ${f.reason}`).join("\n") +
      `\nFix the above before the next tick. (Protocol: src/runtime/ame/AME-tick-protocol.md)`;
    report.metrics = _recordSafely(missionsDir, {
      budgetBlocked: report.budgetBlocked,
      reason: `blocked: ${failedChecks.join(",")}`,
    });
    return report;
  }

  // ── 2. ZERO-TOKEN work scan (dir level) ──────────────────────────────
  // [B2 fix] windowMs default now lives inside scanRunnableWork so every
  // caller (runTick, direct library use) gets an armed estMinutes gate.
  const work = scanRunnableWork(missionsDir, {
    windowMs: opts.windowMs,
    maxUnitAttempts: opts.maxUnitAttempts,
  });
  report.work = work;

  if (!work.runnable) {
    report.ok = true;
    report.decision = DECISION.STAND_DOWN;
    report.exitCode = EXIT.NO_WORK;
    report.instruction =
      `AME tick STAND-DOWN — no runnable work (zero tokens spent).\n` +
      `Reason: ${work.reason}\n` +
      `Candidates: ${JSON.stringify(work.candidates)}\n` +
      `Do NOT open an LLM session to rediscover this.`;
    report.metrics = _recordSafely(missionsDir, { reason: `stand-down: ${work.reason}` });
    report.learning = _learnSafely(dataDir, opts.learning);
    report.patterns = _patternsSafely(dataDir, work.reason);
    return report;
  }

  // ── 3. Work available: build the packet the agent will execute ───────
  report.ok = true;
  report.decision = DECISION.WORK;
  report.exitCode = EXIT.WORK;

  const contextText = `${work.objective || ""} ${(work.next && work.next.title) || ""}`.trim();
  report.patterns = _patternsSafely(dataDir, contextText);
  report.learning = _learnSafely(dataDir, opts.learning);

  const patternBlock = report.patterns.length
    ? report.patterns.map((p) => `  - [${p.dimension}/${p.severity} x${p.count}] ${p.note}`).join("\n")
    : "  (none — this beat derives fresh knowledge)";

  report.instruction =
    `AME tick — WORK AVAILABLE (mission ${work.missionId})\n` +
    `Objective: ${work.objective || "(none recorded)"}\n` +
    `Next unit: ${work.next.id} — ${work.next.title}\n` +
    `Injected institutional memory (do not re-derive):\n${patternBlock}\n` +
    `Discipline: run this ONE unit, verify with evidence, then mark it done.\n` +
    `Never re-run a fenced unit (deterministic failure) without reportNewEvidence().`;

  // ── 6. Optional ledger audit ─────────────────────────────────────────
  if (opts.audit) report.audit = _auditSafely(opts.audit);

  // ── 7. Metrics ───────────────────────────────────────────────────────
  report.metrics = _recordSafely(missionsDir, { reason: `work: ${work.missionId}/${work.next.id}` });
  return report;
}

/** recordLearning wrapper. */
function _learnSafely(dataDir, learning) {
  if (!dataDir || !learning || !learning.text) return null;
  return _safely(() => recordLearning({ dataDir, ...learning }), (e) => ({ ok: false, error: _msg(e) }));
}

/** getRelevantPatterns wrapper. */
function _patternsSafely(dataDir, contextText) {
  if (!dataDir) return [];
  const recall = () => {
    const p = getRelevantPatterns(dataDir, contextText || "");
    return Array.isArray(p) ? p : [];
  };
  return _safely(recall, (e) => { _debugVoice("pattern-recall", e, dataDir); return []; });
}

/** auditLedger wrapper — accepts inline markdown or a file path. */
function _auditSafely(audit) {
  return _safely(() => {
    const md = audit.ledgerMarkdown != null ? audit.ledgerMarkdown : fs.readFileSync(audit.ledgerPath, "utf-8");
    const repoDir = audit.repoDir || process.cwd();
    return auditLedger({ repoDir, referenceBranch: audit.referenceBranch, ledgerMarkdown: md, git: audit.git });
  }, (e) => ({ rows: 0, findings: [], cleanRows: 0, error: _msg(e) }));
}

/** recordTick wrapper. */
function _recordSafely(missionsDir, m) {
  return _safely(() => { recordTick(missionsDir, m); return summarizeMetrics(missionsDir, 24); }, (e) => ({ error: _msg(e) }));
}

// ── CLI ────────────────────────────────────────────────────────────────

const USAGE = `AME tick entry — one beat of the Autonomous Mission Engine.

Usage:
  node src/runtime/ame/ame-tick-entry.js --data-dir <dir> [options]

Options:
  --data-dir <dir>        instance data dir (missions dir derived from it)
  --missions-dir <dir>    explicit missions dir (overrides --data-dir)
  --repo-dir <dir>        expected repo root (env self-check)
  --home-dir <dir>        expected home (env self-check)
  --budget <n>            actions remaining this tick
  --min-budget <n>        floor below which the tick refuses to start (default 3)
  --window-min <n>        remaining window in minutes (unit fit)
  --max-attempts <n>      per-unit attempt cap (default 5)
  --learn <sentence>      record ONE honest learning for this beat
  --dimension <name>      dimension for --learn (default ame-tick)
  --severity <low|medium|high>
  --audit-ledger <path>   run the 3 ledger probes on this markdown ledger
  --json                  machine-readable output
  --help                  this text

Exit codes: 0 work · 2 stand-down · 3 preflight failed · 1 error

[Wave 4.1] Written 2026-11-01 because Waves 0-3 shipped with zero production
call sites: green tests, no ignition. See src/runtime/ame/AME-tick-protocol.md.
`;

/**
 * [B1-class guard] Parse argv safely.
 * The auto-port CLI bug (2026-11-01) was `process.argv.slice(2)` passed to
 * `.match()` — an array where a string was expected. Parse explicitly, never
 * assume a shape, and never index past the end.
 */
function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  const out = { flags: {}, learn: null, auditLedger: null };
  const valueFlags = new Set([
    "--data-dir",
    "--missions-dir",
    "--repo-dir",
    "--home-dir",
    "--budget",
    "--min-budget",
    "--window-min",
    "--max-attempts",
    "--learn",
    "--dimension",
    "--severity",
    "--audit-ledger",
  ]);
  const boolFlags = new Set(["--json", "--help"]);

  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (typeof raw !== "string") continue;
    const eq = raw.indexOf("=");
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    const inlineVal = eq > 0 ? raw.slice(eq + 1) : null;

    if (boolFlags.has(name)) {
      out.flags[name.slice(2)] = true;
      continue;
    }
    if (!valueFlags.has(name)) continue;

    let val = inlineVal;
    if (val === null) {
      if (i + 1 >= args.length) continue; // dangling flag: ignore, never crash
      val = args[i + 1];
      if (typeof val === "string" && val.startsWith("--")) continue; // next flag, no value
      i++;
    }
    out.flags[name.slice(2)] = val;
  }

  if (out.flags.learn) out.learn = out.flags.learn;
  if (out.flags["audit-ledger"]) out.auditLedger = out.flags["audit-ledger"];
  return out;
}

function _num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function buildTickOpts(parsed) {
  const f = parsed.flags || {};
  const opts = {
    dataDir: f["data-dir"],
    missionsDir: f["missions-dir"],
    repoDir: f["repo-dir"],
    homeDir: f["home-dir"],
    budgetRemaining: _num(f.budget),
    minBudget: _num(f["min-budget"]),
    maxUnitAttempts: _num(f["max-attempts"]),
  };
  const windowMin = _num(f["window-min"]);
  if (windowMin !== undefined) opts.windowMs = windowMin * 60000;
  if (parsed.learn) {
    opts.learning = {
      text: parsed.learn,
      dimension: f.dimension,
      severity: f.severity,
    };
  }
  if (parsed.auditLedger) opts.audit = { ledgerPath: parsed.auditLedger };
  return opts;
}

async function main(argv) {
  const parsed = parseArgs(argv == null ? process.argv.slice(2) : argv);
  if (parsed.flags.help) {
    process.stdout.write(USAGE);
    return EXIT.WORK;
  }
  let report;
  try {
    report = await runTick(buildTickOpts(parsed));
  } catch (e) {
    process.stderr.write(`ame-tick-entry: ${e && e.stack ? e.stack : e}\n`);
    return EXIT.ERROR;
  }
  if (parsed.flags.json) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else process.stdout.write(report.instruction + "\n");
  return typeof report.exitCode === "number" ? report.exitCode : EXIT.ERROR;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`ame-tick-entry fatal: ${e && e.stack ? e.stack : e}\n`);
    throw e;
  });
}

module.exports = {
  runTick,
  scanRunnableWork,
  listMissions,
  resolveMissionsDir,
  parseArgs,
  buildTickOpts,
  main,
  DECISION,
  EXIT,
  USAGE,
};
