'use strict';
/**
 * watch-run.js — W32  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * The thing a scheduler actually calls.
 *
 * `live-verify-watch.js` can only report to a terminal. A launchd job has no
 * terminal, so for years-shaped reasons the verdict lived and died in a log
 * nobody opened. This wrapper is the smallest possible adapter:
 *
 *   1. run the verifier ONCE (bounded, no daemon, no zombie loop)
 *   2. append exactly one ledger row per run — success, drift, OR crash
 *   3. exit with the verifier's exit code, so a scheduler that cares also sees it
 *
 * Design notes worth defending:
 *   • `--once`, not `--watch`. The OS is already the loop. A long-lived node
 *     process adds restart semantics, orphan risk and a second clock that can
 *     disagree with launchd's. One bounded run per tick is strictly stronger:
 *     W31's escape-drift guarantee is preserved because every tick re-evaluates
 *     the escape surface from scratch rather than diffing a cached baseline.
 *   • A CRASH IS A ROW. If the verifier dies, we must still write a failing row;
 *     otherwise the ledger looks "empty" and empty is precisely what
 *     `watch-liveness` reports as NEVER. Silence must not be mistakable for health.
 *   • Never fabricate a verdict: if the child printed no parseable report we
 *     record `verdict: null` and the real exit code, rather than guessing OK.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const liveness = require('./watch-liveness');

const WATCHER = path.join(__dirname, 'live-verify-watch.js');
const FINGERPRINT = path.join(__dirname, 'live-fingerprint.js');
const DEFAULT_BASE = 'https://chat.yoyai.io';

/**
 * W195: the tick now records BYTES, not just build ids.
 *
 * Why: W194 measured that live /sw.js had been swapped while `swBuildId` and
 * `indexStamp` in the ledger stayed identical across three consecutive rows
 * (02:29:45Z / 02:31:14Z / 02:50:56Z). A build-id watcher cannot see a change
 * that keeps the id, so "when did the phone's shell change?" was unanswerable —
 * a 154-row ledger with no timestamp for the one event it exists to detect.
 *
 * Contract boundaries this deliberately does NOT cross:
 *   • The row's `exitCode` / `verdict` stay the VERIFIER's (W193 contract: 0 OK ·
 *     1 DRIFT · 2 cannot evaluate). The fingerprint is a second, separately
 *     labelled channel (`fp.*`). If the two ever disagree you can SEE it
 *     (`fp.verdict` vs `verdict`) instead of it being silently resolved.
 *   • The fingerprint is OFF unless the caller opts in explicitly
 *     (`fingerprint: true` from the scheduler path, or an injected function).
 *     Default-off is not laziness: W26's lesson was a silent fallback to global
 *     fetch making a unit test hit production. Existing tests inject a fake
 *     `spawnSync`; if the fingerprint defaulted on, those tests would quietly
 *     fetch chat.yoyai.io. Opt-in keeps every test hermetic.
 *   • A fingerprint that could not run is `state: 'UNAVAILABLE'` with the error
 *     text. Never `UNCHANGED`. This is the same rule as W193/W194: silence must
 *     not be mistakable for health.
 */
const FP_STATES = ['BASELINE', 'UNCHANGED', 'CHANGED', 'UNAVAILABLE', 'DISABLED'];

/**
 * The fingerprint snapshot lives NEXT TO the ledger it annotates, so the two
 * always move together: copy the ledger somewhere for analysis and the baseline
 * it was diffed against travels with it. Never a global/tmp path — a tmp path is
 * cleaned by the OS and the next tick would silently report BASELINE forever.
 */
function defaultSnapshotPath(ledger) {
  return path.join(path.dirname(ledger || liveness.defaultLedgerPath()), 'fingerprint-snapshot.json');
}

function arg(argv, name, fallback) {
  const flag = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(flag));
  if (hit) return hit.slice(flag.length);
  const idx = argv.indexOf(`--${name}`);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1];
  return fallback;
}

/** Pull the verifier's JSON report out of stdout without trusting its shape. */
function extractReport(stdout) {
  if (typeof stdout !== 'string' || stdout.trim() === '') return null;
  const text = stdout.trim();
  try {
    const whole = JSON.parse(text);
    return whole && typeof whole === 'object' ? whole : null;
  } catch {
    /* fall through: verifier may have printed human lines before the JSON */
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const sliced = JSON.parse(text.slice(start, end + 1));
    return sliced && typeof sliced === 'object' ? sliced : null;
  } catch {
    return null;
  }
}

/**
 * W193: separate "we measured and live is bad" (exit 1 / DRIFT) from "we could
 * not measure at all" (exit 2 / CONTRACT_VIOLATION).
 *
 * Why this exists: between 2026-10-24T17:06Z and 2026-10-27T02:20Z the ledger
 * collected 28 rows with `verdict:null, coherent:null` and exitCode 1 — i.e. a
 * MISSING verifier was recorded in the same channel and with the same exit code
 * as genuine live drift. Anyone reading that ledger could not tell "the probe
 * never ran" from "the probe ran and found the site broken". A missing report is
 * now a hard error class of its own, worst-case loud rather than ambiguous.
 *
 * @returns {string|null} violation text, or null when the report is usable
 */
function classifyContract(report, stderr) {
  if (!report) {
    const tail = stderr ? String(stderr).trim().split(/\r?\n/).slice(-1)[0].slice(0, 200) : '';
    return `CONTRACT_VIOLATION: verifier produced no parseable report${tail ? `: ${tail}` : ''}`;
  }
  if (!report.verdict) return 'CONTRACT_VIOLATION: verifier report carries no verdict';
  return null;
}

/**
 * Reduce a live-fingerprint report to the compact block that goes in the ledger.
 *
 * The block is small on purpose (one JSONL row per tick, forever) but must keep
 * everything needed to answer "did it change, when, and in which field":
 *   state    BASELINE | UNCHANGED | CHANGED | UNAVAILABLE | DISABLED
 *   verdict  OK | DRIFT | ERROR | null   (the fingerprint's own opinion)
 *   changed  [{name, bytesFrom, bytesTo, shaFrom, shaTo}]  — only when CHANGED
 *   artifacts[{name, bytes, sha}]        — the comparable surface, every tick
 */
function summariseFingerprint(report) {
  if (!report || typeof report !== 'object') {
    return {
      state: 'UNAVAILABLE',
      verdict: null,
      exitCode: null,
      coherent: null,
      changed: null,
      artifacts: null,
      error: 'CONTRACT_VIOLATION: fingerprint produced no parseable report',
    };
  }
  const change = report.change || {};
  // A report without a change.state has not told us whether anything changed.
  // That is UNAVAILABLE, not UNCHANGED — the W193 rule, applied here.
  const rawState = typeof change.state === 'string' ? change.state : null;
  let state;
  if (!rawState) state = 'UNAVAILABLE';
  else if (rawState === 'CHANGED' || rawState === 'BASELINE' || rawState === 'UNCHANGED') state = rawState;
  else state = 'UNAVAILABLE';

  const artifacts = Array.isArray(report.artifacts)
    ? report.artifacts.map((a) => ({ name: a.name, bytes: a.bytes === undefined ? null : a.bytes, sha: a.sha256 || null }))
    : null;

  return {
    state,
    verdict: report.verdict || null,
    exitCode: Number.isInteger(report.exitCode) ? report.exitCode : null,
    coherent: typeof report.coherent === 'boolean' ? report.coherent : null,
    changed:
      state === 'CHANGED' && Array.isArray(change.changed)
        ? change.changed.map((c) => ({
            name: c.name || null,
            bytesFrom: c.bytesFrom === undefined ? null : c.bytesFrom,
            bytesTo: c.bytesTo === undefined ? null : c.bytesTo,
            shaFrom: c.from || null,
            shaTo: c.to || null,
          }))
        : null,
    artifacts,
    error:
      report.snapshotError ||
      (state === 'UNAVAILABLE' ? `fingerprint could not state a change (fetcherrors: ${(report.driftFields || []).length ? 'drift' : 'see reason'})` : null) ||
      (report.ok === false ? String(report.reason || 'fingerprint could not read live') : null),
  };
}

/**
 * Spawn live-fingerprint.js once. Sync on purpose: the OS is the loop (see the
 * file header), so a tick is a bounded sequence of child processes, not a
 * promise graph. Injected in tests; the CLI path is the only place this runs
 * against production.
 */
function runFingerprint(input = {}) {
  const run = typeof input.spawnSync === 'function' ? input.spawnSync : spawnSync;
  const nodeBin = input.nodeBin || process.execPath;
  const script = input.script || FINGERPRINT;
  const base = input.base || DEFAULT_BASE;
  const snapshot = input.snapshotPath || null;
  // W195-FIX (measured defect, not a tidy-up): the first cut of this wiring passed
  // `--no-write` unconditionally, which is the exact opposite of what the comment
  // above it promised. live-fingerprint.js only persists a snapshot when
  // `opts.snapshot && !opts.noWrite` — so with `--no-write` the baseline was NEVER
  // created and EVERY tick reported `state:"BASELINE"`, forever.
  //
  // Two real ticks through the scheduler path proved it (2026-10-27T03:07:07Z and
  // 03:07:09Z, both `fp=BASELINE`, and /tmp/fingerprint-snapshot.json never
  // existed afterwards). The manual CLI with the same args minus `--no-write`
  // went BASELINE → UNCHANGED on the second run and left a 1912-byte snapshot
  // behind. That is why the write is now unconditional when a snapshot path is
  // given: an unpersisted fingerprint is a column that says "I am watching" while
  // watching nothing — strictly worse than having no column, because it invites
  // trust in the one event (a silent swap) the mission exists to catch.
  const args = [script, '--json', `--base=${base}`];
  if (snapshot) args.push(`--snapshot=${snapshot}`);
  // No snapshot asked for => nothing is supposed to be persisted, so say so
  // explicitly rather than relying on the absence of the flag.
  else args.push('--no-write');
  let res;
  try {
    res = run(nodeBin, args, { encoding: 'utf8', timeout: input.timeoutMs || 120000, env: process.env });
  } catch (err) {
    return {
      state: 'UNAVAILABLE',
      verdict: null,
      exitCode: null,
      coherent: null,
      changed: null,
      artifacts: null,
      error: `CONTRACT_VIOLATION: fingerprint spawn threw: ${err.message}`,
    };
  }
  const report = extractReport(typeof res.stdout === 'string' ? res.stdout : '');
  const summary = summariseFingerprint(report);
  if (!report) {
    const tail = typeof res.stderr === 'string' ? res.stderr.trim().split(/\r?\n/).slice(-1)[0].slice(0, 200) : '';
    summary.error = `CONTRACT_VIOLATION: fingerprint produced no parseable report${tail ? `: ${tail}` : ''}`;
  }
  return summary;
}

/** Map an unknown report to a ledger entry — absence of detail is recorded, not invented. */
function entryFromRun({ report, exitCode, now, startedAt, base, evidenceDir, pid, stderr, fp }) {
  const stamps = (report && report.stamps) || {};
  const violation = classifyContract(report, stderr);
  const effectiveExitCode = violation ? 2 : exitCode;
  const esc = report && report.escape;
  const inst = report && report.install;
  return liveness.buildEntry({
    now,
    mode: 'once',
    base: (report && report.base) || base,
    exitCode: effectiveExitCode,
    verdict: (report && report.verdict) || null,
    reason:
      (report && report.reason) ||
      (report ? null : `verifier produced no parseable report${stderr ? `: ${String(stderr).trim().split('\n').slice(-1)[0]}` : ''}`),
    indexStamp: stamps.indexStamp || null,
    swBuildId: stamps.swBuildId || null,
    coherent: typeof stamps.coherent === 'boolean' ? stamps.coherent : null,
    escapeOk: esc && typeof esc.ok === 'boolean' ? esc.ok : null,
    installOk: inst && typeof inst.ok === 'boolean' ? inst.ok : null,
    durationMs: stateNow(now) - startedAt,
    evidenceFile: (report && report.evidenceFile) || null,
    pid: pid || null,
    error: violation || (report && report.error) || null,
    fp: fp || null,
  });
}

function stateNow(now) {
  return typeof now === 'number' ? now : Date.now();
}

/**
 * One scheduled tick. Transport (`spawnSync`) is injected so tests never touch
 * production traffic — the same discipline as `cache-policy.js`'s required
 * transport (W26 lesson: a silent fallback to global fetch made a test hit prod).
 *
 * @returns {{exitCode:number, entry:object, ledger:{ok:boolean,file:string}, stdout:string, stderr:string}}
 */
function runOnce(input = {}) {
  const run = typeof input.spawnSync === 'function' ? input.spawnSync : spawnSync;
  const nodeBin = input.nodeBin || process.execPath;
  const watcher = input.watcher || WATCHER;
  const base = input.base || DEFAULT_BASE;
  const ledger = input.ledger || liveness.defaultLedgerPath();
  const evidenceDir = input.evidenceDir || path.join(path.dirname(ledger), 'runs');
  const nowFn = typeof input.nowFn === 'function' ? input.nowFn : () => Date.now();
  const startedAt = nowFn();

  const childArgs = [watcher, '--once', '--json', `--base=${base}`, `--out=${evidenceDir}`];
  let res;
  try {
    res = run(nodeBin, childArgs, { encoding: 'utf8', timeout: input.timeoutMs || 240000, env: process.env });
  } catch (err) {
    res = { status: 2, stdout: '', stderr: `spawn threw: ${err.message}` };
  }
  const stdout = typeof res.stdout === 'string' ? res.stdout : '';
  const stderr = typeof res.stderr === 'string' ? res.stderr : '';
  const exitCode = Number.isInteger(res.status) ? res.status : 2;
  const report = extractReport(stdout);

  // ---- W195: bytes, not just ids -------------------------------------------
  // Runs AFTER the verifier so a fingerprint hiccup can never suppress the
  // verifier's own row/exit code (that would recreate W193's defect in reverse).
  const fp = input.fingerprint === false || input.fingerprint === undefined
    ? { state: 'DISABLED', verdict: null, exitCode: null, coherent: null, changed: null, artifacts: null, error: null }
    : typeof input.fingerprint === 'function'
      ? summariseFingerprint(input.fingerprint({ base, snapshotPath: input.snapshotPath || null }))
      : runFingerprint({
          spawnSync: run,
          nodeBin,
          base,
          snapshotPath: input.snapshotPath || defaultSnapshotPath(ledger),
          timeoutMs: input.fingerprintTimeoutMs,
        });

  const entry = entryFromRun({
    report,
    exitCode,
    now: nowFn(),
    startedAt,
    base,
    evidenceDir,
    pid: typeof res.pid === 'number' ? res.pid : null,
    stderr,
    fp,
  });

  const appended = liveness.appendEntry(ledger, entry);
  appendHumanLog(path.join(path.dirname(ledger), 'watch.log'), entry, stderr);

  return { exitCode, entry, ledger: appended, stdout, stderr };
}

/** A second, human-first channel next to the machine ledger. Cheap; greppable at 3am. */
function appendHumanLog(file, entry, stderr) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lastErr = stderr
      ? ` | ${String(stderr).trim().split('\n').slice(-1)[0].slice(0, 200)}`
      : '';
    fs.appendFileSync(
      file,
      `${entry.ts} exit=${entry.exitCode} verdict=${entry.verdict || 'n/a'} stamps=${entry.indexStamp || 'none'}/${entry.swBuildId || 'none'} escape=${entry.escapeOk} install=${entry.installOk} fp=${(entry.fp && entry.fp.state) || 'none'}${fpChange(entry.fp)} dur=${entry.durationMs}ms${lastErr}\n`,
    );
  } catch {
    /* the machine ledger is the contract; the human log is a convenience */
  }
}

/** " ← sw.js 235104→256409B" when changed; empty otherwise. Never a fake dash-meaning-ok. */
function fpChange(fp) {
  if (!fp || !Array.isArray(fp.changed) || fp.changed.length === 0) return '';
  return ' ← ' + fp.changed.map((c) => `${c.name} ${c.bytesFrom}→${c.bytesTo}B`).join(', ');
}

function main(argv = process.argv.slice(2)) {
  const ledger = arg(argv, 'ledger', liveness.defaultLedgerPath()) || liveness.defaultLedgerPath();
  const base = arg(argv, 'base', DEFAULT_BASE) || DEFAULT_BASE;
  // W195: the SCHEDULER path is the one place that opts in to the real fetch.
  // `--no-fingerprint` exists so an operator can still take one id-only tick.
  const fingerprint = !argv.includes('--no-fingerprint');
  const result = runOnce({ ledger, base, fingerprint });
  const fpState = (result.entry.fp && result.entry.fp.state) || 'none';
  const line = `[${result.entry.ts}] exit=${result.entry.exitCode} verdict=${result.entry.verdict || 'n/a'} fp=${fpState}${fpChange(result.entry.fp)} reason=${result.entry.reason || 'n/a'}`;
  process.stdout.write(`${line}\n`);
  if (!result.ledger.ok) {
    process.stderr.write(`ledger append FAILED: ${result.ledger.reason}\n`);
    return 2;
  }
  process.stdout.write(`ledger: ${result.ledger.file}\n`);
  // W193: exit on the RECORDED code, so a contract violation (2) reaches launchd
  // and liveness instead of being masked by the child process status.
  return result.entry.exitCode;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  WATCHER,
  FINGERPRINT,
  DEFAULT_BASE,
  FP_STATES,
  extractReport,
  summariseFingerprint,
  runFingerprint,
  defaultSnapshotPath,
  fpChange,
  entryFromRun,
  appendHumanLog,
  runOnce,
  main,
};
