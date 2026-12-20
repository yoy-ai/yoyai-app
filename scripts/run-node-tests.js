#!/usr/bin/env node
// run-node-tests.js — RUNS the files the vitest glob keeps out: the node:test-only files and the
// script-style files. The other half of the runner-marker gate.
//
// PORT (2026-12-19 mac-noderunner-1219) of the Windows lineage's runner (window-sandbox scripts/run-node-tests.js,
// 2026-12-07 + the script-style half of infra-1215). Same contract, same exit codes, same ledger rules, so a
// test file means the same thing on both lineages.
//
// WHY THIS FILE EXISTS ON THIS LINEAGE (measured on main 06f1c5027, not assumed):
// vitest.node-test-excludes.js keeps every node:test-only file OUT of the vitest glob (43 files under
// src/tests/unit) and the literal entries in vitest.config.js keep 11 script-style files out. Nothing ran
// them IN: no script, no workflow and no cron on this lineage invoked `node --test` or `node <file>`.
// The vitest exclude comments say "green via plain node", i.e. somebody ran each one by hand once.
// So 54 guard files were dead on every runner - and the scripts/guards/pin-changed.js hook only runs a
// file when a staged source file is named in it, which is not a CI gate.
//   - "dead guard" is not a figure of speech: on the Windows lineage web-lane-parity.test.js sat red for
//     twelve days while a broken call shipped (#1108), and it was found by finally running the file.
//
// CONTRACT
//   node scripts/run-node-tests.js                 # every covered file, one process each
//   node scripts/run-node-tests.js --filter <text> # only files whose path contains <text>
//   node scripts/run-node-tests.js --json          # machine-readable rows on stdout
//   node scripts/run-node-tests.js --triage        # report only: exit 0 even with unledgered reds
//   exit 0 = every file green, or red WITH a ledger entry
//   exit 1 = a red file with no ledger entry, or a ledger entry whose file is green now
//   exit 2 = the gate could not run (detector / ledger / script list unreadable) — never a silent pass
//
// LEDGER  scripts/node-test-ledger.json
//   { "<file.test.js>": { "reason": "...", "since": "YYYY-MM-DD" [, "skip": true] } }
//   A red file may only stay red with a reason, in the file, next to the run that shows it.
//   "skip": true runs nothing at all - for a test that would touch a machine-wide resource - and
//   is listed in every report so a skip cannot become a quiet permanent one.
//   The reason is not optional: an entry without one does not count (the file is an ordinary red), and a skip
//   without one fails the gate. A `{}` value must never be able to silence a guard.
//   An entry whose file is GREEN fails the run: a stale ledger is how a fixed bug's guard gets
//   forgotten, and a ledger that lies is worse than a red test.
//   Every key is a file name. There is no comment key: put the explanation in the entry's reason.
//
// The file list comes from the SAME detector vitest.config.js uses. One source of truth: a new
// node:test file is excluded there and run here with no config edit on either side. The script-style
// files cannot be detected by a marker (they are plain scripts), so they are named in
// scripts/node-script-tests.json; src/tests/unit/run-node-tests.test.js fails if that list and the
// literal excludes in vitest.config.js drift apart.
//
// A file that runs ZERO tests is red. Being excluded from vitest is only legitimate for a file that runs
// somewhere; a guard that ran nothing is exactly the false-green this gate exists for. On Node 24 that needs
// two rules, both measured (src/tests/unit/run-node-tests.test.js pins the real TAP): a file that registers
// nothing is reported as the file itself passing 1/1, and a file whose every test is skipped reports
// "# tests 1 / # pass 0 / # skipped 1". Both are red here.
//
// Node stdlib only. Test: src/tests/unit/run-node-tests.test.js (drives this script end to end).
"use strict";
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { pathToFileURL } = require("url");

const REPO = path.resolve(__dirname, "..");
const PER_FILE_TIMEOUT_MS = Number(process.env.YOY_NODE_TEST_TIMEOUT_MS) > 0 ? Number(process.env.YOY_NODE_TEST_TIMEOUT_MS) : 120000;
// Same environment vitest.config.js gives its files (its `test.env`), so a file is judged here on the
// same baseline it would have under vitest: isolated browser profile, no HQ build config, early access off.
const RUN_ENV = {
  ...process.env,
  YOY_BROWSER_MODE: "isolated",
  YOY_BUILD_CONFIG: "",
  YOY_EARLY_ACCESS: "0",
  FORCE_COLOR: "0",
  NO_COLOR: "1",
};

/** Repo-relative, forward-slashed on every platform - the one spelling used in reports and fixtures. */
function toPosix(p) {
  return path.relative(REPO, p).split(path.sep).join("/");
}

/** TAP summary lines from `node --test --test-reporter=tap`. */
function parseTap(stdout) {
  const text = String(stdout || "");
  const count = (key) => {
    const m = text.match(new RegExp("^# " + key + " (\\d+)", "m"));
    return m ? Number(m[1]) : 0;
  };
  const failures = [...text.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1].trim());
  return {
    tests: count("tests"),
    pass: count("pass"),
    fail: count("fail"),
    cancelled: count("cancelled"),
    skipped: count("skipped"),
    todo: count("todo"),
    failures,
  };
}

function firstErrorLine(output) {
  const lines = String(output || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  // node:test's TAP diagnostic block under a `not ok` carries the real message on a
  // `message:` / `error:` line - that beats the bare `not ok N - <name>` heading above it.
  // A multi-line message arrives as a block scalar (`message: |-`), with the text below.
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(?:message|error):\s*(.*)$/);
    if (!m) continue;
    const inline = m[1].replace(/^[|>][-+]?\s*/, "").trim();
    if (inline && !/^[|>][-+]?-?$/.test(inline)) return inline;
    const next = lines.slice(i + 1).find((l) => !/^\w[\w-]*:\s/.test(l) && !/^---$/.test(l) && !/^\.\.\.$/.test(l));
    return next ? next : "";
  }
  return (
    lines.find((l) => /^(?:AssertionError|Error|TypeError|ReferenceError|SyntaxError|Cannot find module)\b/.test(l)) ||
    lines.find((l) => /^not ok \d+/.test(l)) ||
    lines.find((l) => /error/i.test(l)) ||
    ""
  );
}

function verdictOf(green, ledgerEntry, counted) {
  // green: ANY entry is stale (it must go); red: only an entry WITH a reason is "ledgered"
  if (green) return ledgerEntry ? "stale" : "pass";
  return counted ? "ledgered" : "FAIL";
}

/** The `reason` a row prints: the stated one, or an explicit note that the entry does not count. Returns "" for none. */
function ledgerReasonText(entry, counted) {
  if (!entry) return "";
  if (counted) return counted.reason;
  return "(ledger entry without a reason - it does not count)";
}

/**
 * A ledger entry counts only with a stated reason. `{}` or `{"skip": true}` would otherwise turn a red (or a
 * permanent skip) into a green gate with nothing written down - the one thing the ledger exists to prevent.
 */
function hasReason(entry) {
  return !!(entry && typeof entry.reason === "string" && entry.reason.trim());
}

/**
 * True when the only test point in the TAP stream is the FILE ITSELF. MEASURED on Node 24: `node --test <file>`
 * on a file that registers nothing does not print "# tests 0" - it prints one passing subtest NAMED AFTER THE FILE
 * ("# Subtest: <abs path>" / "ok 1 - <abs path>", "# tests 1", "# pass 1", exit 0). The summary therefore reads
 * as a green 1/1 for a guard that ran nothing. The count cannot tell the two apart; the name can.
 */
function fileItselfIsTheOnlyTest(stdout, file) {
  const points = [...String(stdout || "").matchAll(/^(?:ok|not ok) \d+ - (.*)$/gm)].map((m) =>
    m[1].replace(/\s+#\s+(?:SKIP|TODO).*$/, "").trim(),
  );
  if (points.length !== 1 || !file) return false;
  // the reporter doubles the path's backslashes in the name; compare with none, case-insensitively
  const norm = (s) => String(s).replace(/\\/g, "").toLowerCase();
  return norm(points[0]) === norm(file);
}

/**
 * One node:test file -> one verdict. Pure over its inputs so the test can drive it with fixtures.
 * `file` is the path node was given; it is what tells "the file itself passed" from "a test passed".
 */
function judge({ status, timedOut, stdout, stderr, ledgerEntry, file }) {
  const summary = parseTap(stdout);
  const hollow = fileItselfIsTheOnlyTest(stdout, file);
  // Green means at least one test RAN and passed: a skip or a todo does not run, so an all-skipped file is red too.
  const green =
    !timedOut &&
    status === 0 &&
    summary.tests > 0 &&
    summary.pass > 0 &&
    summary.fail === 0 &&
    summary.cancelled === 0 &&
    !hollow;
  const counted = hasReason(ledgerEntry) ? ledgerEntry : null;
  const row = {
    verdict: verdictOf(green, ledgerEntry, counted),
    ...summary,
    status,
    timedOut: !!timedOut,
    reason: ledgerReasonText(ledgerEntry, counted),
  };
  if (!green) {
    const nothingRan =
      status === 0 && !timedOut && summary.tests > 0 && summary.pass === 0 && summary.fail === 0;
    row.error =
      (hollow ? "registered no tests (node reports the file itself as 1 passing test)" : "") ||
      (nothingRan ? `no test ran: ${summary.skipped} skipped, ${summary.todo} todo` : "") ||
      firstErrorLine(String(stderr || "") + "\n" + String(stdout || "")) ||
      (timedOut ? "timed out" : summary.tests === 0 ? "ran no tests" : `exit ${status}`);
  }
  return row;
}

function spawn(file, args) {
  const r = spawnSync(process.execPath, [...args, file], {
    cwd: REPO,
    env: RUN_ENV,
    encoding: "utf8",
    timeout: PER_FILE_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status === null ? -1 : r.status,
    timedOut: !!(r.error && r.error.code === "ETIMEDOUT"),
    stdout: r.stdout || "",
    stderr: r.stderr || "",
  };
}

function runFile(file) {
  return spawn(file, ["--test", "--test-reporter=tap"]);
}

/** Script-style tests (self-invoking `node <file>`, own PASS/FAIL counters). */
function runScriptFile(file) {
  return spawn(file, []);
}

/** Extract the pass/fail counts of a script-style test from its output. */
function parseScriptSummary(stdout) {
  const text = String(stdout || "");
  let pass = 0;
  let fail = 0;
  let found = false;
  // "r203: 26 PASS, 3 FAIL" / "w1123: 7 pass, 0 fail" / "15 passed, 2 failed"
  const m1 = text.match(/(\d+)\s*(?:PASS|pass(?:ed)?)\b[^\n]{0,60}?(\d+)\s*(?:FAIL|fail(?:ed)?)\b/i);
  if (m1) {
    pass = Number(m1[1]);
    fail = Number(m1[2]);
    found = true;
  } else {
    // "# 5/5 pins passed" / "# 5/5 pins green"
    const m2 = text.match(/(\d+)\s*\/\s*(\d+)\s*(?:pins?\s+)?(?:passed|green)/i);
    if (m2) {
      pass = Number(m2[1]);
      fail = Number(m2[2]) - pass;
      found = true;
    }
  }
  if (!found) {
    // No summary line: count the per-check lines ("  ok - x" / "  PASS x" / "  FAIL - x" / "not ok 1 - x").
    const lines = text.split(/\r?\n/);
    const passLines = lines.filter((l) => /^\s*(?:PASS\b|ok\s+-|✓|✔)/i.test(l)).length;
    const failLines = lines.filter((l) => /^\s*(?:FAIL\b|not ok\b|✗|✘)/i.test(l)).length;
    pass = passLines;
    fail = failLines;
  }
  return { tests: pass + fail, pass, fail };
}

function judgeScript({ status, timedOut, stdout, stderr, ledgerEntry }) {
  const summary = parseScriptSummary(stdout);
  // A script that exits 0 while printing FAIL lines is still red; zero tests is red too.
  const green = !timedOut && status === 0 && summary.tests > 0 && summary.fail === 0;
  const counted = hasReason(ledgerEntry) ? ledgerEntry : null;
  const row = {
    verdict: verdictOf(green, ledgerEntry, counted),
    ...summary,
    status,
    timedOut: !!timedOut,
    reason: ledgerReasonText(ledgerEntry, counted),
  };
  if (!green) row.error = firstErrorLine(String(stderr || "") + "\n" + String(stdout || "")) || (timedOut ? "timed out" : `exit ${status}`);
  return row;
}

/** __pins__/*.json whose stem is not referenced by ANY test under unitDir. */
function findOrphanPins(unitDir) {
  const pinsDir = path.join(unitDir, "__pins__");
  if (!fs.existsSync(pinsDir)) return [];
  const tests = [];
  (function walk(d) {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "__pins__") continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".test.js")) tests.push(full);
    }
  })(unitDir);
  const texts = tests.map((f) => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return "";
    }
  });
  const orphans = [];
  for (const p of fs.readdirSync(pinsDir)) {
    if (!p.endsWith(".json")) continue;
    const stem = p.replace(/\.json$/, "");
    if (!texts.some((t) => t.includes(stem))) orphans.push(p);
  }
  return orphans;
}

async function listNodeTestOnlyFiles(unitDir) {
  const detector = await import(pathToFileURL(path.join(REPO, "vitest.node-test-excludes.js")).href);
  // nodeTestOnlyFiles throws (by design) when it cannot read its directory - a gate that cannot
  // read its input is UNVERIFIED, not clean. Let that propagate: exit 2 below.
  return detector.nodeTestOnlyFiles(unitDir);
}

function formatMs(ms) {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : ms + "ms";
}

function printReport(rows, { json, elapsedMs, warnings }) {
  if (json) {
    process.stdout.write(JSON.stringify({ at: new Date().toISOString(), elapsedMs, rows, warnings: warnings || [] }) + "\n");
    return;
  }
  const pad = Math.max(...rows.map((r) => r.file.length), 8);
  for (const r of rows) {
    const mark = { pass: "PASS ", FAIL: "FAIL ", ledgered: "RED* ", stale: "STALE", skip: "SKIP " }[r.verdict];
    const counts = r.verdict === "skip" ? "" : ` ${r.pass}/${r.tests} pass`;
    const time = r.ms === undefined ? "" : ` ${formatMs(r.ms)}`;
    process.stdout.write(`  ${mark} ${r.file.padEnd(pad)}${counts.padEnd(12)}${time}\n`);
    if (r.reason) process.stdout.write(`         ${r.reason}\n`);
    if (r.error) process.stdout.write(`         ${r.error.slice(0, 200)}\n`);
    for (const f of (r.failures || []).slice(0, 3)) process.stdout.write(`         not ok: ${f.slice(0, 160)}\n`);
  }
}

/**
 * @returns {Promise<{code: number, rows: Array}>}
 */
async function main(argv) {
  const defaultUnitDir = path.join(REPO, "src", "tests", "unit");
  const opts = {
    filter: "",
    json: false,
    triage: false,
    unitDir: defaultUnitDir,
    ledgerPath: path.join(REPO, "scripts", "node-test-ledger.json"),
    scriptList: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--triage") opts.triage = true;
    else if (a === "--filter") opts.filter = String(argv[++i] || "");
    else if (a === "--unit-dir") opts.unitDir = path.resolve(String(argv[++i] || ""));
    else if (a === "--ledger") opts.ledgerPath = path.resolve(String(argv[++i] || ""));
    else if (a === "--script-list") opts.scriptList = path.resolve(String(argv[++i] || ""));
    else if (a === "--no-script-tests") opts.scriptList = "";
    else {
      process.stderr.write(`run-node-tests: unknown argument ${a}\n`);
      return { code: 2, rows: [] };
    }
  }
  // The repo script-style list applies only to the repo unit dir; fixture runs (--unit-dir)
  // get an explicit empty list unless they pass --script-list.
  if (opts.scriptList === null) {
    opts.scriptList = opts.unitDir === defaultUnitDir ? path.join(REPO, "scripts", "node-script-tests.json") : "";
  }
  let scriptNames = [];
  if (opts.scriptList) {
    try {
      const parsed = JSON.parse(fs.readFileSync(opts.scriptList, "utf8"));
      if (!Array.isArray(parsed.files)) throw new Error("missing files[] array");
      scriptNames = parsed.files.filter((f) => typeof f === "string" && f.endsWith(".test.js"));
    } catch (e) {
      process.stderr.write(`run-node-tests: script-style list unreadable (${e && e.message}) - gate UNVERIFIED\n`);
      return { code: 2, rows: [] };
    }
  }
  let files;
  try {
    files = await listNodeTestOnlyFiles(opts.unitDir);
  } catch (e) {
    process.stderr.write(`run-node-tests: cannot list node:test-only files (${e && e.message}) - gate UNVERIFIED\n`);
    return { code: 2, rows: [] };
  }
  let ledger = {};
  try {
    ledger = fs.existsSync(opts.ledgerPath) ? JSON.parse(fs.readFileSync(opts.ledgerPath, "utf8")) : {};
  } catch (e) {
    process.stderr.write(`run-node-tests: ledger unreadable (${e && e.message}) - gate UNVERIFIED\n`);
    return { code: 2, rows: [] };
  }
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger)) {
    // every key is read as a file name below: a comment key or a bare array would be judged as "stale" files
    process.stderr.write(`run-node-tests: ledger unreadable (not a { "<file.test.js>": { reason, since } } object) - gate UNVERIFIED\n`);
    return { code: 2, rows: [] };
  }
  if (opts.filter) files = files.filter((f) => f.includes(opts.filter));

  /**
   * A "skip" row for an entry with skip:true. WITH a reason it is a documented skip and nothing runs. WITHOUT one it
   * is a permanent silencer and fails the gate - and still nothing runs: a skip is usually there because running the
   * file touches something real.
   */
  function skipRow(base, rel, kind, entry) {
    return hasReason(entry)
      ? { file: base, path: rel, kind, verdict: "skip", reason: entry.reason }
      : { file: base, path: rel, kind, verdict: "FAIL", tests: 0, pass: 0, reason: "(skip entry without a reason - it does not count)" };
  }

  const rows = [];
  const t0 = Date.now();
  for (const file of files) {
    const base = path.basename(file);
    const rel = toPosix(file);
    const entry = ledger[base];
    if (entry && entry.skip) {
      rows.push(skipRow(base, rel, "node:test", entry));
      continue;
    }
    const started = Date.now();
    const res = runFile(file);
    rows.push({
      file: base,
      path: rel,
      ms: Date.now() - started,
      kind: "node:test",
      ...judge({ ...res, ledgerEntry: entry || null, file }),
    });
  }
  // Script-style tests: run with plain `node <file>` (they are not node:test files).
  let scriptRowFiles = scriptNames;
  if (opts.filter) scriptRowFiles = scriptRowFiles.filter((f) => f.includes(opts.filter));
  const known = new Set([...files.map((f) => path.basename(f)), ...scriptRowFiles]);
  for (const base of scriptRowFiles) {
    const full = path.join(opts.unitDir, base);
    const rel = toPosix(full);
    if (!fs.existsSync(full)) {
      rows.push({ file: base, path: rel, kind: "script", verdict: "stale", reason: "named in script-style list, file does not exist" });
      continue;
    }
    const entry = ledger[base];
    if (entry && entry.skip) {
      rows.push(skipRow(base, rel, "script", entry));
      continue;
    }
    const started = Date.now();
    const res = runScriptFile(full);
    rows.push({ file: base, path: rel, ms: Date.now() - started, kind: "script", ...judgeScript({ ...res, ledgerEntry: entry || null }) });
  }
  const elapsedMs = Date.now() - t0;

  // A ledger entry that names a file outside the known runner sets is a stale name.
  for (const [name, entry] of Object.entries(ledger)) {
    if (known.has(name)) continue;
    if (opts.filter && !name.includes(opts.filter)) continue; // filtered run: cannot judge entries outside the filter
    rows.push({ file: name, verdict: "stale", reason: "ledger entry, but not a runner-covered file any more: " + ((entry && entry.reason) || "") });
  }

  // __pins__/*.json referenced by no test is a dark pin: warn (never silent).
  const orphanPins = findOrphanPins(opts.unitDir);
  if (orphanPins.length && !opts.filter) {
    const msg = `${orphanPins.length} __pins__/*.json has no referencing test: ${orphanPins.join(", ")}`;
    if (!opts.json) process.stdout.write(`  warn: ${msg}\n`);
  }

  const hard = rows.filter((r) => r.verdict === "FAIL" || r.verdict === "stale");
  const counts = rows.reduce((acc, r) => ((acc[r.verdict] = (acc[r.verdict] || 0) + 1), acc), {});
  if (!opts.json) {
    process.stdout.write(`node:test + script-style files: ${rows.length}  pass=${counts.pass || 0}  fail=${counts.FAIL || 0}  red-with-reason=${counts.ledgered || 0}  stale=${counts.stale || 0}  skipped=${counts.skip || 0}  (${formatMs(elapsedMs)})\n`);
    if (!opts.filter && !opts.triage) {
      process.stdout.write(`  ledger: ${toPosix(opts.ledgerPath)} - a red file needs an entry with a reason; a green file must not have one\n`);
    }
  }
  printReport(rows, { json: opts.json, elapsedMs, warnings: orphanPins.map((p) => `orphan pin: ${p}`) });
  if (hard.length === 0) return { code: 0, rows };
  if (opts.triage) return { code: 0, rows };
  if (!opts.json) process.stderr.write(`run-node-tests: ${hard.length} file(s) need attention (see FAIL / STALE above)\n`);
  return { code: 1, rows };
}

if (require.main === module) {
  main(process.argv.slice(2)).then(({ code }) => process.exit(code)).catch((e) => {
    process.stderr.write("run-node-tests: crashed: " + ((e && e.stack) || e) + "\n");
    process.exit(2);
  });
}

module.exports = { parseTap, judge, judgeScript, parseScriptSummary, fileItselfIsTheOnlyTest, main };
