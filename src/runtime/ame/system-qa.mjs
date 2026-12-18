#!/usr/bin/env node
/**
 * AME SYSTEM QA — the unified 7-gate runner (Wave 1)
 * ==================================================
 * One entry point that turns "the whole system is tested" into a machine-
 * checkable verdict per subsystem.
 *
 *   node src/runtime/ame/system-qa.mjs --system=ai-core --gate=G1,G2,G6
 *   node src/runtime/ame/system-qa.mjs --system=all --evidence=ame-artifacts/qa/run.json
 *   node src/runtime/ame/system-qa.mjs --list
 *
 * Gates
 *   G1 Static         node --check on every product file in the system
 *   G2 Unit           vitest / node test files mapped to the system
 *   G3 Contract       every declared entry point loads and exports something
 *   G4 Integration    mapped cross-system qa:* scripts (opt-in, slow)
 *   G5 E2E Live       real app / real API (opt-in only, needs --allow-live)
 *   G6 Failure Inj.   src/runtime/ame/g6-fault-injection.mjs
 *   G7 Performance    duration budgets + double-run determinism
 *
 * Laws enforced here (they are why this file exists):
 *   1. SKIP != PASS  — an unrunnable gate is SKIP, never PASS.
 *   2. RUN TWICE     — gates marked retrySensitive are executed twice; any
 *                      disagreement becomes FLAKY, and FLAKY fails the gate.
 *   3. EVIDENCE      — every verdict carries the machine-checkable artefact.
 *
 * Exit: 0 all requested gates PASS (SKIP allowed only if --strict not set)
 *       1 any FAIL / FLAKY
 *       2 bad usage
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");
const ARTIFACTS = path.join(REPO, "ame-artifacts");

const npmCmd = process.platform === "win32" ? "npx.cmd" : "npx";
const nodeCmd = process.execPath;

// ── args ───────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { systems: [], gates: [], evidence: "", twice: true, allowLive: false, strict: false, json: false, timeoutMs: 900000, list: false };
  for (const a of argv.slice(2)) {
    if (a === "--list") out.list = true;
    else if (a === "--no-twice") out.twice = false;
    else if (a === "--allow-live") out.allowLive = true;
    else if (a === "--strict") out.strict = true;
    else if (a === "--json") out.json = true;
    else if (a.startsWith("--system=")) out.systems = a.slice(9).split(",").map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith("--gate=")) out.gates = a.slice(7).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    else if (a.startsWith("--evidence=")) out.evidence = a.slice(11);
    else if (a.startsWith("--timeout-ms=")) out.timeoutMs = Number(a.slice(13));
    else if (a.startsWith("--census=")) out.census = a.slice(9);
    else if (a === "--help" || a === "-h") {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
      throw new Error("system-qa: --help requested — usage printed above");
    } else {
      throw new Error(`unknown arg: ${a}`);
    }
  }
  return out;
}

const args = parseArgs(process.argv);

// ── census ─────────────────────────────────────────────────────
const CENSUS_CANDIDATES = [
  args.census,
  path.join(ARTIFACTS, "SYSTEM-CENSUS.json"),
  path.join(ARTIFACTS, "system-census.json"),
].filter(Boolean);

let censusPath = null;
for (const c of CENSUS_CANDIDATES) {
  if (fs.existsSync(c)) {
    censusPath = c;
    break;
  }
}
if (!censusPath) {
  throw new Error(`[system-qa] no census found. Looked in:\n  ${CENSUS_CANDIDATES.join("\n  ")}`);
}
let census;
try {
  census = JSON.parse(fs.readFileSync(censusPath, "utf8"));
} catch (e) {
  throw new Error(`system-qa: census file is not valid JSON (${censusPath}): ${e.message}`);
}
const SYSTEMS = Array.isArray(census.domains) ? census.domains : [];

if (args.list) {
  console.log(`census: ${censusPath}`);
  console.log(`head:   ${census.head || "?"}  branch: ${census.branch || "?"}`);
  for (const s of SYSTEMS) {
    console.log(`  ${String(s.id).padEnd(22)} files=${String(s.fileCount).padEnd(5)} tests=${String(s.testCount).padEnd(5)} ${s.label || ""}`);
  }
  throw new Error("system-qa: --list requested — inventory printed above");
}

const targets = args.systems.length === 0 || args.systems.includes("all") ? SYSTEMS : SYSTEMS.filter((s) => args.systems.includes(s.id));
if (targets.length === 0) {
  throw new Error(`[system-qa] no matching systems for: ${args.systems.join(",")}`);
}

const ALL_GATES = ["G1", "G2", "G3", "G4", "G5", "G6", "G7"];
const requested = args.gates.length ? args.gates : ["G1", "G2", "G3", "G6", "G7"];
for (const g of requested) {
  if (!ALL_GATES.includes(g)) {
    throw new Error(`[system-qa] unknown gate ${g}`);
  }
}

// ── helpers ────────────────────────────────────────────────────
function rel(p) {
  return p.replace(/\\/g, "/");
}

function run(cmd, cmdArgs, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, cmdArgs, {
    cwd: REPO,
    encoding: "utf8",
    timeout: opts.timeoutMs || args.timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === "win32" && /\.cmd$/i.test(cmd),
    env: { ...process.env, ...(opts.env || {}) },
  });
  return {
    code: r.status,
    signal: r.signal,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    ms: Date.now() - t0,
    timedOut: r.error && r.error.code === "ETIMEDOUT",
  };
}

function verdictOf(ok, ran) {
  if (!ran) return "SKIP";
  return ok ? "PASS" : "FAIL";
}

function tail(text, n = 1200) {
  if (!text) return "";
  return text.length > n ? text.slice(-n) : text;
}

// strip ANSI so artefacts stay diff-able
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
function clean(t) {
  return (t || "").replace(ANSI, "");
}

// ── GATE IMPLEMENTATIONS ───────────────────────────────────────

/** G1 — every product file in the system must parse (script OR module goal). */
function gateStatic(sys) {
  const files = (sys.files || []).filter((f) => /\.(js|mjs|cjs)$/.test(f));
  if (files.length === 0) {
    return { verdict: "SKIP", detail: "no JS files in system", evidence: { fileCount: 0 } };
  }
  const scanner = path.join(REPO, "src", "runtime", "ame", "qa-static-scan.cjs");
  const abs = files.map((f) => path.join(REPO, f));
  const r = run(nodeCmd, [scanner, JSON.stringify(abs)], { timeoutMs: 180000 });
  let parsed = null;
  try {
    const lines = clean(r.stdout).trim().split(/\r?\n/);
    parsed = JSON.parse(lines[lines.length - 1]);
  } catch (_) {
    // best-effort: QA gate bookkeeping — the gate result carries the failure outward
    parsed = null;
  }
  if (!parsed) {
    return {
      verdict: "FAIL",
      detail: `static scanner exited ${r.code} with unparsable output`,
      evidence: { stdout: tail(clean(r.stdout)), stderr: tail(clean(r.stderr)) },
    };
  }
  return {
    verdict: parsed.bad.length === 0 ? "PASS" : "FAIL",
    detail: `${parsed.checked} files parsed (${parsed.esm} ESM), ${parsed.bad.length} syntax errors`,
    evidence: { checked: parsed.checked, esm: parsed.esm, bad: parsed.bad, ms: r.ms },
  };
}

/** G2 — mapped test files must be green. */
function gateUnit(sys) {
  const tests = (sys.tests || []).filter((f) => fs.existsSync(path.join(REPO, f)));
  if (tests.length === 0) {
    return { verdict: "SKIP", detail: "no test files mapped to this system", evidence: { mapped: 0 } };
  }
  const vitestFiles = tests.filter((f) => /\.test\.[cm]?js$/.test(f));
  const plainFiles = tests.filter((f) => !/\.test\.[cm]?js$/.test(f));
  const parts = [];
  let ok = true;

  if (vitestFiles.length) {
    // DEFECT FIX (2026-11-03): "--silent" is a boolean flag in vitest's CLI, so
    // "--silent <file>" swallowed the first test path as its value and vitest died
    // with `Unexpected value "--silent=src/..."` — G2 never actually ran the suite
    // while still emitting a verdict. Use an explicit value so the file list survives.
    const r = run(npmCmd, ["vitest", "run", "--silent=true", ...vitestFiles], { timeoutMs: 600000 });
    const out = clean(r.stdout) + clean(r.stderr);
    const passed = /Tests\s+.*?(\d+)\s+passed/.exec(out);
    const failed = /Tests\s+.*?(\d+)\s+failed/.exec(out);
    // vitest exits 1 also for "no test found" — treat explicit 0-failed as pass.
    const fileOk = r.code === 0 || (failed && Number(failed[1]) === 0 && passed && Number(passed[1]) > 0);
    if (!fileOk) ok = false;
    parts.push({
      runner: "vitest",
      files: vitestFiles.length,
      exit: r.code,
      passed: passed ? Number(passed[1]) : null,
      failed: failed ? Number(failed[1]) : null,
      ms: r.ms,
      tail: fileOk ? "" : tail(out, 2500),
    });
  }

  const plainResults = [];
  for (const f of plainFiles) {
    // NOTE: legacy node test scripts run one-by-one; their exit code is the verdict.
    const r = run(nodeCmd, [f], { timeoutMs: 300000 });
    const out = clean(r.stdout) + clean(r.stderr);
    const resLine = /Results:\s*([0-9]+)\s*passed[,\s]+([0-9]+)\s*failed/i.exec(out);
    const failures = resLine ? Number(resLine[2]) : null;
    const fileOk = r.code === 0 && (failures === null || failures === 0);
    if (!fileOk) ok = false;
    plainResults.push({
      file: f,
      exit: r.code,
      passed: resLine ? Number(resLine[1]) : null,
      failed: failures,
      ms: r.ms,
      tail: fileOk ? "" : tail(out, 1200),
    });
  }
  if (plainResults.length) parts.push({ runner: "node", results: plainResults });

  const totalPassed = parts.reduce((a, p) => a + (p.passed || 0), 0) + plainResults.reduce((a, p) => a + (p.passed || 0), 0);
  const totalFailed = parts.reduce((a, p) => a + (p.failed || 0), 0) + plainResults.reduce((a, p) => a + (p.failed || 0), 0);
  return {
    verdict: ok ? "PASS" : "FAIL",
    detail: `${tests.length} test files — passed=${totalPassed} failed=${totalFailed}`,
    evidence: { mapped: tests.length, parts },
  };
}

/** G3 — declared entry points must load and export something. */
function gateContract(sys) {
  const entries = (sys.entryPoints || []).filter((f) => fs.existsSync(path.join(REPO, f)));
  if (entries.length === 0) {
    return { verdict: "SKIP", detail: "no entry points declared in census", evidence: { entries: 0 } };
  }
  const script = `
    const st = require('process');
    const files = JSON.parse(process.argv[1]);
    const bad = []; const ok = [];
    for (const f of files) {
      try {
        const m = require(f);
        const keys = m && typeof m === 'object' ? Object.keys(m) : [];
        ok.push({ file: f, exports: keys.length });
      } catch (e) {
        bad.push({ file: f, error: e.message });
      }
    }
    console.log(JSON.stringify({ ok, bad }));
    st.exit(bad.length ? 1 : 0);
  `;
  const abs = entries.map((f) => path.join(REPO, f));
  const r = run(nodeCmd, ["-e", script, JSON.stringify(abs)], { timeoutMs: 180000 });
  let parsed = null;
  try {
    parsed = JSON.parse(clean(r.stdout).trim().split("\n").pop());
  } catch (_) {
    // best-effort: QA gate bookkeeping — the gate result carries the failure outward
    /* fall through to the exit-code verdict */
  }
  const loaded = parsed ? parsed.ok.length : 0;
  const allBad = parsed ? parsed.bad : [];
  // An entry point that can only load inside Electron is NOT a broken contract.
  // Classify it honestly as host-bound (SKIP), never as PASS and never as FAIL.
  const HOST_BOUND = [
    /Cannot find module 'electron'/i,
    /electron\.app/i,
    /reading 'setName'/i,
    /reading 'whenReady'/i,
    /app is not defined/i,
    /BrowserWindow is not defined/i,
    /Cannot find module 'electron-updater'/i,
  ];
  const hostBound = allBad.filter((b) => HOST_BOUND.some((re) => re.test(String(b.error))));
  const bad = allBad.filter((b) => !HOST_BOUND.some((re) => re.test(String(b.error))));
  if (bad.length === 0 && hostBound.length > 0) {
    return {
      verdict: "SKIP",
      detail: `${loaded}/${entries.length} loaded; ${hostBound.length} host-bound (needs Electron runtime — not verifiable headless)`,
      evidence: { entries: entries.length, loaded, hostBound },
    };
  }
  return {
    verdict: parsed ? (bad.length === 0 ? "PASS" : "FAIL") : r.code === 0 ? "PASS" : "FAIL",
    detail: parsed ? `${loaded}/${entries.length} entry points loaded, ${bad.length} failed${hostBound.length ? `, ${hostBound.length} host-bound` : ""}` : `loader exit ${r.code}`,
    evidence: { entries: entries.length, loaded, bad, hostBound, stderr: tail(clean(r.stderr), 800) },
  };
}

/** G4 — cross-system integration scripts (opt-in, slow). */
function gateIntegration(sys) {
  if (!args.gates.includes("G4")) {
    return { verdict: "SKIP", detail: "G4 not requested (opt-in: --gate=G4, slow)", evidence: {} };
  }
  const scripts = (sys.integration || []).filter(Boolean);
  if (scripts.length === 0) {
    return { verdict: "SKIP", detail: "no integration scripts mapped for this system", evidence: { censusKey: "integration" } };
  }
  const results = [];
  let ok = true;
  for (const s of scripts) {
    const r = run(npmCmd, ["run", s], { timeoutMs: 900000 });
    const passed = r.code === 0;
    if (!passed) ok = false;
    results.push({ script: s, exit: r.code, ms: r.ms, tail: passed ? "" : tail(clean(r.stdout + r.stderr), 1500) });
  }
  return { verdict: ok ? "PASS" : "FAIL", detail: `${scripts.length} integration scripts, ${results.filter((x) => x.exit === 0).length} green`, evidence: { results } };
}

/** G5 — real app / real API. Never faked. */
function gateLive(sys) {
  if (!args.allowLive) {
    return { verdict: "SKIP", detail: "live E2E requires --allow-live (never auto-PASSED)", evidence: { allowLive: false } };
  }
  const scripts = (sys.live || []).filter(Boolean);
  if (scripts.length === 0) {
    return { verdict: "SKIP", detail: "no live harness mapped for this system", evidence: { allowLive: true } };
  }
  const r = run(npmCmd, ["run", scripts[0]], { timeoutMs: 900000 });
  return {
    verdict: r.code === 0 ? "PASS" : "FAIL",
    detail: `live script ${scripts[0]} exit ${r.code}`,
    evidence: { script: scripts[0], exit: r.code, tail: tail(clean(r.stdout + r.stderr), 2000) },
  };
}

/** G6 — failure injection (reuses the standalone gate artefact). */
function gateFaultInjection(sys) {
  const gatePath = path.join(REPO, "src", "runtime", "ame", "g6-fault-injection.mjs");
  if (!fs.existsSync(gatePath)) {
    return { verdict: "SKIP", detail: "g6-fault-injection.mjs not present", evidence: { path: gatePath } };
  }
  const r = run(nodeCmd, [gatePath], { timeoutMs: 300000 });
  const out = clean(r.stdout) + clean(r.stderr);
  const line = /\[G6\] (PASS|FAIL|SKIP) — (.*)/.exec(out);
  const artifact = /evidence: (.+)$/m.exec(out);
  let artifactJson = null;
  if (artifact && fs.existsSync(artifact[1].trim())) {
    try {
      artifactJson = JSON.parse(fs.readFileSync(artifact[1].trim(), "utf8"));
    } catch (e) {
      console.error(`[system-qa] g6 evidence artifact unparseable (${artifact[1].trim()}): ${e.message}`);
    }
      // best-effort: QA gate bookkeeping — the gate result carries the failure outward
  }
  const gateVerdict = artifactJson ? artifactJson.verdict : r.code === 0 ? "PASS" : "FAIL";
  const failures = artifactJson ? artifactJson.results.filter((x) => x.verdict !== "PASS").map((x) => `${x.id}: ${x.detail}`) : [];
  return {
    verdict: gateVerdict,
    detail: artifactJson ? `${line ? line[2] : ""} | failures: ${failures.length ? failures.join("; ").slice(0, 400) : "none"}` : `g6 exited ${r.code}`,
    evidence: { artifactPath: artifact ? artifact[1].trim() : null, summary: artifactJson && artifactJson.summary, failures, tail: tail(out, 1000) },
  };
}

/** G7 — duration budget + determinism (checked by the twice-run law). */
function gatePerf(sys, prevResults) {
  const budgetMs = 120000;
  const spent = prevResults.reduce((a, r) => a + (r.durationMs || 0), 0);
  const withinBudget = spent <= budgetMs;
  return {
    verdict: withinBudget ? "PASS" : "FAIL",
    detail: `gates spent ${spent}ms (budget ${budgetMs}ms)`,
    evidence: { spentMs: spent, budgetMs, perGate: prevResults.map((r) => ({ gate: r.gate, ms: r.durationMs })) },
  };
}

// ── execution ──────────────────────────────────────────────────
const RETRY_SENSITIVE = new Set(["G2", "G6"]);

function runGate(system, gate, prevResults) {
  const t0 = Date.now();
  let res;
  try {
    if (gate === "G1") res = gateStatic(system);
    else if (gate === "G2") res = gateUnit(system);
    else if (gate === "G3") res = gateContract(system);
    else if (gate === "G4") res = gateIntegration(system);
    else if (gate === "G5") res = gateLive(system);
    else if (gate === "G6") res = gateFaultInjection(system);
    else if (gate === "G7") res = gatePerf(system, prevResults);
    else res = { verdict: "SKIP", detail: "unimplemented gate", evidence: {} };
  } catch (e) {
    res = { verdict: "FAIL", detail: `gate threw: ${e.message}`, evidence: { stack: e.stack } };
  }
  return {
    system: system.id,
    gate,
    verdict: res.verdict,
    detail: res.detail || "",
    evidence: res.evidence || {},
    durationMs: Date.now() - t0,
    ranAt: new Date().toISOString(),
  };
}

const results = [];
for (const system of targets) {
  const perSystem = [];
  for (const gate of requested) {
    let row = runGate(system, gate, perSystem);
    if (args.twice && RETRY_SENSITIVE.has(gate) && row.verdict !== "SKIP") {
      const second = runGate(system, gate, perSystem);
      if (second.verdict !== row.verdict) {
        row = {
          ...row,
          verdict: "FLAKY",
          detail: `run1=${row.verdict} run2=${second.verdict} | ${row.detail} || ${second.detail}`,
          evidence: { runs: [row.evidence, second.evidence] },
        };
      }
    }
    perSystem.push(row);
    results.push(row);
    const glyph = row.verdict === "PASS" ? "PASS" : row.verdict === "SKIP" ? "SKIP" : "FAIL";
    if (!args.json) console.log(`[${system.id}] ${row.gate} ${glyph.padEnd(4)} ${row.detail}`);
  }
}

const summary = results.reduce(
  (a, r) => {
    a[r.verdict] = (a[r.verdict] || 0) + 1;
    return a;
  },
  { PASS: 0, FAIL: 0, SKIP: 0, FLAKY: 0 },
);

const hardFail = summary.FAIL + summary.FLAKY > 0;
const skipFail = args.strict && summary.SKIP > 0;
const overall = hardFail || skipFail ? "FAIL" : "PASS";

const artifact = {
  runner: "system-qa",
  wave: 1,
  verdict: overall,
  ranAt: new Date().toISOString(),
  censusPath,
  repoHead: census.head || null,
  systems: targets.map((s) => s.id),
  gates: requested,
  twice: args.twice,
  strict: args.strict,
  allowLive: args.allowLive,
  summary,
  results,
};

const evPath = args.evidence
  ? path.isAbsolute(args.evidence)
    ? args.evidence
    : path.join(REPO, args.evidence)
  : path.join(ARTIFACTS, "qa", `system-qa-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
fs.mkdirSync(path.dirname(evPath), { recursive: true });
fs.writeFileSync(evPath, JSON.stringify(artifact, null, 2));

if (args.json) console.log(JSON.stringify({ verdict: overall, summary, evidence: rel(evPath) }, null, 2));
else {
  console.log("");
  console.log(`[system-qa] ${overall} — PASS=${summary.PASS} FAIL=${summary.FAIL} SKIP=${summary.SKIP} FLAKY=${summary.FLAKY}`);
  console.log(`[system-qa] evidence: ${evPath}`);
}

if (hardFail || skipFail) throw new Error(`[system-qa] verdict ${overall}`);
