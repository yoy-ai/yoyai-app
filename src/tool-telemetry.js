/**
 * tool-telemetry.js — YOY Tool Execution Telemetry
 *
 * Tracks per-tool invocations, success/failure rates, and timing.
 * Also captures structured failure packets for engineering debugging.
 *
 * Issues addressed:
 *   #13 — Per-capability reliability scoring
 *   #18 — Structured repro capture for engineering
 *   #24 — Quantitative health dashboard data
 */

const fs = require("fs");
const path = require("path");
const logger = require("./runtime/logger.js");
const { writeFileAtomicSync } = require("./runtime/util/atomic-write.js");

const { getPath, getDataDir } = require("./runtime/paths");
// The stats file lives on disk and can be truncated mid-write or hand-edited, so
// a bare JSON.parse here is exactly the class the json-parse-guard ratchet forbids:
// one corrupt file throws and the whole telemetry read dies. tryParseExternalJson
// returns {ok:false} instead, which _loadStats already treats as "no stats yet".
const { tryParseExternalJson } = require("./runtime/safe-json");
// Lazy-resolve DATA_DIR: prefer the runtime-set env var (written by main.js after app.ready)
// so we use the same path Electron uses (e.g. C:\YOY on Windows, ~/Library/...YOY AI on Mac).
// Falls back to getDataDir() for non-Electron contexts (tests, scripts).
function _getDataDir() {
  return (
    process.env.YOY_DATA_DIR ||
    (() => {
      try {
        return require("electron").app.getPath("userData");
      } catch (_) {
        return getDataDir();
      }
    })()
  );
}
// Evaluated lazily so app.setPath("userData") has already run by the time we first write
let _DATA_DIR = null;
function _dataDir() {
  if (!_DATA_DIR) _DATA_DIR = _getDataDir();
  return _DATA_DIR;
}
const TELEMETRY_FILE = () => getPath("toolTelemetry", _dataDir());
const FAILURE_LOG = () => getPath("failureLog", _dataDir());
// [P3-160 2026-11-01] Byte budget for the `args` field of one failure-log row.
// The log self-trims to 200 entries, so the file is bounded at ~1.2MB in the
// worst case — the same order as one agent's session log, and the price of
// keeping the command text that the post-mortem is made of.
const _FAILURE_LOG_ARGS_BUDGET = 6000;

// ── In-memory stats (loaded from disk on first access) ───────────────────
let _stats = null;

/**
 * [P3-30 2026-10-27 fleet audit] A failed tool call must never be recorded as
 * `error: undefined`.
 *
 * Fleet evidence (6h window, Brian + DavidParker): run_tests x2 and
 * request_user_confirmation x1 wrote failure-log rows whose `error` field was
 * literally absent — the audit printed "undefined" and an engineer reading the
 * row learned nothing (which tests failed? did the user decline? did the
 * tool throw?). Root cause: handlers signal failure with `success:false` plus
 * a shape-specific payload (`output`, `approved:false`, `failCode`) and only
 * SOME of them also set `error`; captureFailurePacket copied `result.error`
 * verbatim, so a missing field became a blank row.
 *
 * This is the same class the browser-governance normalisation fixed at the
 * executor boundary (34 blank rows/14h). Doing it here covers EVERY tool —
 * present and future — without touching 200 handler arms.
 *
 * Returns a non-empty, human-actionable string. Never throws.
 */
// [debt 2026-11-16] split from the monolith (sonarjs 33>30); byte-identical returns.
function _errorPayloadReason(result) {
  const e = result.error;
  if (typeof e === "string" && e.trim()) return e;
  if (e) {
    // Error instance, {message}, or a structured object — all must survive.
    if (typeof e.message === "string" && e.message.trim()) return e.message;
    try {
      const s = JSON.stringify(e);
      if (s && s !== "{}") return s.slice(0, 500);
    } catch (serErr) {
      // Circular/unserialisable error payload — say so instead of dropping it.
      return `Unserialisable error object (${serErr && serErr.message ? serErr.message : "circular"}) — check the handler's failure payload.`;
    }
  }
  // A "{}" error object (or no error at all) falls through to the synthesiser,
  // exactly as it did inside the pre-split monolith.
  return undefined;
}

function _synthesisedReason(result) {
  // No usable `error`: synthesise an honest reason from the payload.
  if (result.blocked) {
    return typeof result.blocked === "string"
      ? `Blocked: ${result.blocked}`
      : "Blocked: call refused by a policy guard (no reason string provided).";
  }
  if (result.approved === false) {
    return "Not approved: the user declined the confirmation (approved:false). Do not retry the same action unchanged — ask what they want instead.";
  }
  // Numeric/shape facts first — they are what the engineer actually needs,
  // and they must survive even when a raw output blob is also present.
  const counts = [];
  if (typeof result.failed === "number") counts.push(`failed=${result.failed}`);
  if (typeof result.passed === "number") counts.push(`passed=${result.passed}`);
  if (result.failCode) counts.push(`failCode=${result.failCode}`);
  if (typeof result.exitCode === "number") counts.push(`exitCode=${result.exitCode}`);
  const _countStr = counts.length ? ` (${counts.join(" ")})` : "";

  if (typeof result.message === "string" && result.message.trim()) {
    return (result.message.trim() + _countStr).slice(0, 500);
  }
  for (const k of ["output", "stdout", "stderr", "report"]) {
    const v = result[k];
    if (typeof v === "string" && v.trim()) {
      const tail = v.trim().split("\n").filter(Boolean).slice(-3).join(" | ");
      return `${k}${_countStr} (no error field): ${tail.slice(0, 400)}`;
    }
  }
  const keys = Object.keys(result).slice(0, 8).join(",");
  return `Tool reported success:false with no error field${_countStr} — result keys: ${keys || "none"}`;
}

function _failureReason(result) {
  try {
    if (result === null || result === undefined) {
      return "Tool returned no result object (handler resolved null/undefined) — treat as failure and check the handler.";
    }
    if (typeof result !== "object") {
      return `Tool returned a bare ${typeof result}: ${String(result).slice(0, 200)}`;
    }
    const fromError = _errorPayloadReason(result);
    if (fromError !== undefined) return fromError;
    return _synthesisedReason(result);
  } catch (_) {
    return "Tool failed and the failure payload could not be serialised — check the handler.";
  }
}

// Single owner for every best-effort site: bounded trail (8 x 200 chars),
// never retries. Replaces hand-copied swallow sites invisible at runtime.
const _BEST_EFFORT_RING = 8;
const _bestEffortTrail = [];
function _bestEffort(site, fn) {
  try {
    return fn();
  } catch (e) {
    const m = String((e && e.message) || e || "no-error").slice(0, 200);
    _bestEffortTrail.push(`${site}: ${m}`);
    if (_bestEffortTrail.length > _BEST_EFFORT_RING) _bestEffortTrail.shift();
    logger.debug(`[Telemetry] best-effort ${site} failed: ${m}`);
  }
}

function _ensureDir() {
  _bestEffort("best-effort dir prep", () => {
    const d = _dataDir();
    for (const dir of [d, path.join(d, "system")]) fs.mkdirSync(dir, { recursive: true });
  });
}

function _loadStats() {
  if (_stats) return _stats;
  _bestEffort("best-effort load of a corrupt/incomplete stats file", () => {
    const f = TELEMETRY_FILE();
    if (!fs.existsSync(f)) return;
    const r = tryParseExternalJson(fs.readFileSync(f, "utf8"), "tool-telemetry stats");
    if (r.ok && r.value && r.value.tools) _stats = r.value; // {ok,value} wrapper — #3000 regression: stats never reloaded
  });
  if (!_stats) _stats = { tools: {}, sessionStart: Date.now(), totalInvocations: 0 };
  return _stats;
}

function _saveStats() {
  // [debt 2026-11-16] hand-written prose catch folded into the _bestEffort
  // owner: same never-throw contract, now visible in the bounded trail.
  _bestEffort("best-effort stats save", () => {
    _ensureDir();
    writeFileAtomicSync(TELEMETRY_FILE(), JSON.stringify(_stats, null, 2));
  });
}

// ── Record a tool invocation result ──────────────────────────────────────
function record(toolName, result, elapsedMs) {
  const stats = _loadStats();
  // [debt 2026-11-16] 12-line init object collapsed to ||= single-owner init.
  stats.tools[toolName] ||= { invocations: 0, successes: 0, failures: 0, blocked: 0, totalMs: 0, lastRun: null, lastFailure: null, avgMs: 0, successRate: null };
  const t = stats.tools[toolName];
  t.invocations++;
  t.totalMs += elapsedMs || 0;
  t.avgMs = Math.round(t.totalMs / t.invocations);
  t.lastRun = Date.now();
  stats.totalInvocations++;

  if (result?.blocked) {
    t.blocked++;
  } else if (result?.success) {
    t.successes++;
  } else {
    t.failures++;
    // [P3-30] was result.error.substring(0, 200) — a non-string error
    // (Error instance / object / number) threw "substring is not a function"
    // INSIDE record(), losing the failure entirely. _failureReason never throws.
    t.lastFailure = { ts: Date.now(), error: _failureReason(result).slice(0, 200) };
  }

  t.successRate = t.invocations > 0 ? Math.round((t.successes / t.invocations) * 100) : null;

  // Throttle save: only persist every 10 invocations to avoid disk churn
  if (stats.totalInvocations % 10 === 0) _saveStats();
}

// ── Capture a structured failure packet (Issue #18) ──────────────────────
function captureFailurePacket(toolName, args, result, elapsedMs) {
  // [debt 2026-11-16] outer prose catch folded into _bestEffort (bounded trail).
  _bestEffort("failure-packet capture", () => {
    // Lazy require — avoids module-load cycle with failure-patterns.js
    const failurePatterns = require("./tools/failure-patterns");
    _ensureDir();
    const _reason = _failureReason(result);
    // [P3-160 2026-11-01] Two forms of the same args, on purpose:
    //   • the ROW keeps up to 6KB so `command` survives intact — it is the whole
    //     post-mortem for the biggest failure classes (fleet: 2,596-byte commands
    //     were being logged as 201 chars, i.e. 92% of the evidence dropped, and
    //     the surviving text ends mid-path so it reads as a command that stops there).
    //   • the pattern store keeps the old 500-char form, so `search_failures` and
    //     the on-disk pattern file stay the size they were sized for.
    const _argsForRow = args ? failurePatterns._safeStringify(args, _FAILURE_LOG_ARGS_BUDGET) : null;
    const _argsForStore = args ? failurePatterns._safeStringify(args) : null;
    // [debt 2026-11-16] hand-copied parse-guard IIFE folded into the single
    // tryParseExternalJson owner (same guard the stats load uses).
    const _rowParse = _argsForRow ? tryParseExternalJson(_argsForRow, "args echo") : null;
    const _argsTruncated =
      _rowParse && _rowParse.ok && _rowParse.value && _rowParse.value._truncated === true
        ? true
        : undefined;
    const packet = {
      ts: new Date().toISOString(),
      toolName,
      // P3a FIX: was "[object Object]" when args had circular refs / BigInt —
      // use safe stringify (JSON → util.inspect fallback), never loses shape
      args: _argsForRow,
      // [P3-160] Machine-readable twin of the in-band cut marker, so an audit can
      // tell "short command" from "long command that was cut" without regexing
      // the text. Undefined (dropped by JSON.stringify) on every complete row.
      argsTruncated: _argsTruncated,
      // [P3-30] never `undefined` — see _failureReason above.
      error: _reason,
      // true when the handler itself gave no error field and we synthesised one
      errorSynthesized: !(result && typeof result === "object" && !!result.error),
      // [P3-75 2026-10-29] Hints ride the tool RESULT (the shell-hints.js table
      // writes `hint`, the preflight ladder appends to `error`). This log kept
      // only `error`, so no audit since P3-11 could tell whether a hint was
      // delivered at all — a row that DID get the class hint looked hint-free,
      // which is how "the hint never fires" and "the hint fires and is ignored"
      // became indistinguishable. Record it (clipped; undefined keys are dropped
      // by JSON.stringify, so hint-free rows stay byte-identical).
      hint: (() => {
        const h = result && typeof result === "object" ? result.hint : "";
        return typeof h === "string" && h.trim() ? h.trim().slice(0, 500) : undefined;
      })(),
      failCode: result?.failCode,
      // [P3-83 2026-10-29] Split degenerate calls from real wrong values.
      // 53 fleet rows over 3 days arrived with args "{}" and were counted as
      // ordinary tool failures; they are not — no argument ever reached the
      // tool. runtime/empty-args.js tags them ("empty" | "blank"). Undefined
      // for every other row, so untouched rows stay byte-identical.
      argsSuspect: result?.argsSuspect,
      elapsedMs,
      platform: process.platform,
      nodeVersion: process.version,
      // Environment state snapshot
      env: {
        cwd: process.cwd(),
        memory: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + "MB",
      },
    };
    // Append to JSONL file (one JSON object per line)
    fs.appendFileSync(FAILURE_LOG(), JSON.stringify(packet) + "\n", "utf8");

    // ── P3a: aggregate into persistent failure patterns (agent-retrievable) ──
    // [P3-160] Re-stringified down to the 500-char pattern-store budget.
    _bestEffort("non-fatal failure-pattern ingest", () =>
      failurePatterns.ingestPacket({ ...packet, args: _argsForStore }),
    );

    // ── Cap failure log at 200 entries (auto-trim oldest) ──────────────────
    // Prevents unbounded growth. Old entries are simply dropped — patterns
    // are already captured in self-improvement milestone/failure files.
    _bestEffort("non-fatal best-effort trim", () => {
      const logPath = FAILURE_LOG();
      if (fs.statSync(logPath).size <= 100 * 1024) return; // ~100KB ≈ ~200 entries
      const lines = fs.readFileSync(logPath, "utf8").split("\n").filter(Boolean);
      if (lines.length <= 200) return;
      fs.writeFileSync(logPath, lines.slice(-200).join("\n") + "\n", "utf8");
      logger.debug(`[Telemetry] Failure log trimmed: ${lines.length} → 200 entries`);
    });
  });
}

// ── Generate dashboard report ─────────────────────────────────────────────
function getDashboard() {
  const stats = _loadStats();
  const tools = Object.entries(stats.tools).sort((a, b) => b[1].invocations - a[1].invocations);

  const lines = [
    "## YOY Tool Telemetry Dashboard",
    `Session started: ${new Date(stats.sessionStart).toLocaleString()}`,
    `Total invocations: ${stats.totalInvocations}`,
    "",
    "| Tool | Runs | Success% | Avg ms | Last Failure |",
    "|------|------|---------|--------|-------------|",
  ];

  for (const [name, t] of tools) {
    const pct = t.successRate !== null ? t.successRate + "%" : "n/a";
    const lastF = t.lastFailure ? new Date(t.lastFailure.ts).toLocaleTimeString() : "—";
    lines.push(`| ${name} | ${t.invocations} | ${pct} | ${t.avgMs}ms | ${lastF} |`);
  }

  // Recent failures
  const recentFailures = _getRecentFailures(10);
  if (recentFailures.length > 0) {
    lines.push("", "### Recent Failures", "```");
    for (const f of recentFailures) {
      lines.push(`${f.ts} | ${f.toolName} | ${f.error || "unknown error"}`);
    }
    lines.push("```");
  }

  return lines.join("\n");
}

// ── Read recent failures from JSONL ─────────────────────────────────────
// [debt 2026-11-16] LOAD-BEARING BUG: every fs call passed the FAILURE_LOG
// *function reference* instead of FAILURE_LOG() — existsSync threw on the
// non-string path, the bare catch swallowed it, and the dashboard's Recent
// Failures section was dead forever. Same fold: single _bestEffort owner,
// single tryParseExternalJson parse guard, and the log line it always owed.
function _getRecentFailures(limit = 20) {
  return (
    _bestEffort("best-effort recent-failures read", () => {
      if (!fs.existsSync(FAILURE_LOG())) return [];
      return fs
        .readFileSync(FAILURE_LOG(), "utf8")
        .split("\n")
        .filter(Boolean)
        .slice(-limit)
        .map((l) => {
          const r = tryParseExternalJson(l, "failure-log row");
          return r.ok ? r.value : null;
        })
        .filter(Boolean)
        .reverse();
    }) ?? []
  );
}

// ── Flush stats to disk on process exit ──────────────────────────────────
process.once("exit", () => {
  _bestEffort("best-effort final flush", _saveStats);
});

module.exports = { record, captureFailurePacket, getDashboard, _failureReason };
