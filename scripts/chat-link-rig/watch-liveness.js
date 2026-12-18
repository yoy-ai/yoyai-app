'use strict';
/**
 * watch-liveness.js — W32  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * WHY THIS EXISTS
 * ---------------
 * W31 taught the unattended verifier (`live-verify-watch.js`) to SHOUT when the
 * escape path closes. But an alarm nobody reads is not an alarm, and a watcher
 * nobody starts is not a watcher.
 *
 * Before W32 the only references to `live-verify-watch.js` anywhere in the repo
 * were comments, docs and tests (verified 2026-10-25 03:5x on this machine):
 *   • crontab            → "no crontab for andyliteco.com.au"
 *   • ~/Library/LaunchAgents → no chatlink/live-verify agent
 *   • package.json        → no npm script naming the watcher
 *   • launchctl list      → only david/brian-keepalive + hq-hub + deferred-restart
 * i.e. it was W11-class dead code: correct, tested, and never executed.
 *
 * THE ONE RULE THIS MODULE ENFORCES
 * ---------------------------------
 *   NEVER ≠ FRESH.
 * An absent ledger is a FAILURE, not a clean bill of health. Silence and health
 * are indistinguishable unless something is allowed to fail on silence — which
 * is the entire point of a liveness check. (Same discipline as W25's
 * "install contract was not evaluated ⇒ refuse to mint a verdict".)
 *
 * Nothing in here talks to the network. It judges evidence written by
 * `watch-run.js`, so every rule below is testable with an injected clock.
 */

const fs = require('fs');
const path = require('path');

const STATE = {
  FRESH: 'FRESH',
  STALE: 'STALE',
  NEVER: 'NEVER',
  FAILING: 'FAILING',
  CORRUPT: 'CORRUPT',
  CLOCK_SKEW: 'CLOCK_SKEW',
};

/** Default cadence for the scheduled run. Kept in one place so plist and checks agree. */
const DEFAULT_INTERVAL_SEC = 900; // 15 min
/** How many missed intervals before "late" becomes "broken". 2 ⇒ 30 min of silence. */
const DEFAULT_TOLERANCE = 2;
/** Clock skew allowance: a record "from the future" is a bug, not freshness. */
const MAX_SKEW_SEC = 120;

/**
 * Interval parsing that REFUSES instead of guessing.
 * `Number('10m') || 0` would silently turn a typo into "disabled" — the exact
 * self-deception W31 removed from `--reverify-every`.
 * @returns {{ok: boolean, value: number|null, reason?: string}}
 */
function parseIntervalSec(raw, fallbackSec = DEFAULT_INTERVAL_SEC) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: fallbackSec };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return { ok: false, value: null, reason: `interval must be a positive number of seconds, got ${JSON.stringify(raw)}` };
  }
  return { ok: true, value: n };
}

/**
 * One ledger row. Deliberately flat and boring: this file is read at 3am by a
 * human who is already having a bad day.
 */
function buildEntry(input = {}) {
  const now = typeof input.now === 'number' ? input.now : Date.now();
  const exitCode = Number.isInteger(input.exitCode) ? input.exitCode : 2;
  return {
    ts: new Date(now).toISOString(),
    ms: now,
    mode: input.mode || 'once',
    base: input.base || null,
    exitCode,
    ok: exitCode === 0,
    verdict: input.verdict || null,
    reason: input.reason || null,
    indexStamp: input.indexStamp || null,
    swBuildId: input.swBuildId || null,
    coherent: typeof input.coherent === 'boolean' ? input.coherent : null,
    escapeOk: typeof input.escapeOk === 'boolean' ? input.escapeOk : null,
    installOk: typeof input.installOk === 'boolean' ? input.installOk : null,
    durationMs: Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : null,
    evidenceFile: input.evidenceFile || null,
    error: input.error || null,
    pid: input.pid || null,
    // W195: byte fingerprint of the live artifact set (state/verdict/artifacts/
    // changed). Optional because 154 historical rows predate it and a legacy
    // reader must not be forced to invent a value: absent = null, honestly.
    fp: input.fp || null,
  };
}

function serialiseEntry(entry) {
  return `${JSON.stringify(entry)}\n`;
}

/**
 * Tolerant reader that does NOT lose the distinction between "no rows" and
 * "rows I could not read". A corrupt TAIL is the dangerous case: the newest
 * evidence is unreadable, so an older healthy row must not be presented as
 * current health.
 * @returns {{entries: Array, corrupt: number, corruptAtEnd: boolean, missing: boolean}}
 */
function parseLedger(text) {
  if (typeof text !== 'string') {
    return { entries: [], corrupt: 0, corruptAtEnd: false, missing: true };
  }
  const lines = text.split('\n');
  const entries = [];
  let corrupt = 0;
  let corruptAtEnd = false;
  let sawNonEmpty = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    sawNonEmpty = true;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.ms !== 'number') {
        throw new Error('row has no numeric ms');
      }
      entries.push(parsed);
      corruptAtEnd = false;
    } catch {
      corrupt += 1;
      corruptAtEnd = true;
    }
  }
  return { entries, corrupt, corruptAtEnd: sawNonEmpty && corruptAtEnd, missing: false };
}

function appendEntry(file, entry) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, serialiseEntry(entry));
    return { ok: true, file };
  } catch (err) {
    return { ok: false, file, reason: err.message };
  }
}

function readLedgerFile(file) {
  try {
    return parseLedger(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return { entries: [], corrupt: 0, corruptAtEnd: false, missing: true };
    return { entries: [], corrupt: 0, corruptAtEnd: false, missing: true, error: err.message };
  }
}

/**
 * Judge whether the scheduled verifier is actually alive AND healthy.
 *
 * @param {object} input
 * @param {Array}  input.entries      rows from parseLedger
 * @param {number} input.now          injected clock (ms)
 * @param {number} input.intervalSec  expected cadence
 * @param {number} [input.tolerance]  missed intervals tolerated
 * @param {number} [input.corrupt]    unreadable row count
 * @param {boolean}[input.corruptAtEnd]
 * @returns {{ok:boolean,status:string,ageSec:number|null,reason:string}}
 */
function evaluateLiveness(input = {}) {
  const intervalSec = input.intervalSec;
  // Refuse rather than assume: without a positive cadence "staleness" is undefined,
  // and a checker that cannot define staleness must never answer "fine".
  if (!Number.isFinite(intervalSec) || intervalSec <= 0) {
    throw new TypeError(`evaluateLiveness needs a positive intervalSec, got ${JSON.stringify(intervalSec)}`);
  }
  const tolerance = Number.isFinite(input.tolerance) && input.tolerance > 0 ? input.tolerance : DEFAULT_TOLERANCE;
  const now = typeof input.now === 'number' ? input.now : Date.now();
  const entries = Array.isArray(input.entries) ? input.entries.slice() : [];
  const budgetSec = Math.round(intervalSec * tolerance);

  if (entries.length === 0) {
    const why =
      input.corrupt > 0
        ? `ledger exists but none of its ${input.corrupt} row(s) are readable`
        : 'no run has ever been recorded (scheduled verifier is NOT running)';
    return { ok: false, status: STATE.NEVER, ageSec: null, reason: why };
  }

  // Newest evidence is unreadable ⇒ we cannot claim current health from older rows.
  if (input.corruptAtEnd) {
    return {
      ok: false,
      status: STATE.CORRUPT,
      ageSec: null,
      reason: 'newest ledger row is unreadable — older rows cannot stand in for current health',
    };
  }

  const last = entries.reduce((a, b) => (b.ms > a.ms ? b : a), entries[0]);
  const ageSec = Math.max(0, Math.round((now - last.ms) / 1000));
  const skewSec = Math.round((last.ms - now) / 1000);

  if (skewSec > MAX_SKEW_SEC) {
    return {
      ok: false,
      status: STATE.CLOCK_SKEW,
      ageSec,
      reason: `newest row is ${skewSec}s in the future — freshness cannot be trusted (clock skew or forged row)`,
    };
  }

  if (last.exitCode !== 0) {
    return {
      ok: false,
      status: STATE.FAILING,
      ageSec,
      reason: `verifier ran ${ageSec}s ago and FAILED with exit ${last.exitCode}${last.reason ? ` — ${last.reason}` : ''}`,
    };
  }

  if (ageSec > budgetSec) {
    return {
      ok: false,
      status: STATE.STALE,
      ageSec,
      reason: `last run was ${ageSec}s ago; budget is ${budgetSec}s (${intervalSec}s × ${tolerance}) — the schedule has stopped firing`,
    };
  }

  return {
    ok: true,
    status: STATE.FRESH,
    ageSec,
    reason: `ran ${ageSec}s ago, exit 0${last.verdict ? ` (${last.verdict})` : ''}`,
  };
}

function summarise(result, extra = {}) {
  const ledger = extra.ledger ? ` ledger=${extra.ledger}` : '';
  const rows = Number.isInteger(extra.rows) ? ` rows=${extra.rows}` : '';
  return `watch liveness: ${result.status}${result.ok ? '' : ' — ALARM'} — ${result.reason}${rows}${ledger}`;
}

// ─────────────────────────────────────────────────────────────── CLI ──

function arg(argv, name, fallback) {
  const flag = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(flag));
  if (hit) return hit.slice(flag.length);
  const idx = argv.indexOf(`--${name}`);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1];
  return fallback;
}

function defaultLedgerPath() {
  return process.env.YOY_CHAT_WATCH_LEDGER || path.join(__dirname, 'evidence', 'watch-ledger.jsonl');
}

function main(argv = process.argv.slice(2)) {
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'check';
  if (cmd !== 'check' && cmd !== 'tail') {
    process.stderr.write(`unknown command "${cmd}" — use: check | tail\n`);
    return 2;
  }
  const ledger = arg(argv, 'ledger', defaultLedgerPath()) || defaultLedgerPath();
  const interval = parseIntervalSec(arg(argv, 'interval', undefined));
  if (!interval.ok) {
    process.stderr.write(`bad --interval: ${interval.reason}\n`);
    return 2;
  }
  const toleranceRaw = arg(argv, 'tolerance', String(DEFAULT_TOLERANCE));
  const tolerance = Number(toleranceRaw);
  if (!Number.isFinite(tolerance) || tolerance <= 0) {
    process.stderr.write(`bad --tolerance=${toleranceRaw} — must be a positive number\n`);
    return 2;
  }

  const parsed = readLedgerFile(ledger);

  if (cmd === 'tail') {
    const n = Math.max(1, Number(arg(argv, 'n', '10')) || 10);
    for (const row of parsed.entries.slice(-n)) {
      process.stdout.write(
        `${row.ts}  exit=${row.exitCode}  verdict=${row.verdict || 'n/a'}  escapeOk=${row.escapeOk}  ${row.reason || ''}\n`,
      );
    }
    process.stdout.write(`(${parsed.entries.length} row(s), ${parsed.corrupt} unreadable)\n`);
    return 0;
  }

  const result = evaluateLiveness({
    entries: parsed.entries,
    now: Date.now(),
    intervalSec: interval.value,
    tolerance,
    corrupt: parsed.corrupt,
    corruptAtEnd: parsed.corruptAtEnd,
  });

  if (argv.includes('--json')) {
    process.stdout.write(
      `${JSON.stringify({ ...result, ledger, rows: parsed.entries.length, corrupt: parsed.corrupt, intervalSec: interval.value, tolerance }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(`${summarise(result, { ledger, rows: parsed.entries.length })}\n`);
  }
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  STATE,
  DEFAULT_INTERVAL_SEC,
  DEFAULT_TOLERANCE,
  MAX_SKEW_SEC,
  parseIntervalSec,
  buildEntry,
  serialiseEntry,
  parseLedger,
  appendEntry,
  readLedgerFile,
  evaluateLiveness,
  summarise,
  defaultLedgerPath,
  main,
};
