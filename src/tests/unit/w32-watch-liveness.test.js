import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * w32-watch-liveness.test.js — W32  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * What this unit exists to prevent
 * --------------------------------
 * W26 proved `live-verify-watch.js` exists, is correct, and had NO scheduler:
 * no crontab, no LaunchAgent, no npm script. W31 then taught it to shout on a
 * zero-commit escape break — into a void. "An alarm nobody reads" is not better
 * than "no alarm"; both are silence with extra steps.
 *
 * So W32 has to answer two questions that look similar and are not:
 *   Q1 does a schedule exist?      (cheap, and worthless on its own)
 *   Q2 did the job actually RUN, and did anyone notice when it did not?
 *
 * Every test below is on the side of Q2. The load-bearing ones:
 *   • L1  an EMPTY ledger is a FAILURE, not a clean bill of health
 *   • L4  a run that stops happening FAILS even though every past row is green
 *   • L6  a FRESH red run is not health — freshness and correctness are orthogonal
 *   • L7  a corrupt NEWEST row cannot be papered over by older healthy rows
 *   • R2  a crashed verifier still writes a row (crash ≠ "never ran", both red, different fixes)
 *   • I3  installation alone is refused: the installer must observe a run
 *
 * Determinism: injected clocks everywhere, no production traffic, temp-dir ledgers.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const LIVENESS = path.join(ROOT, "scripts", "chat-link-rig", "watch-liveness.js");
const RUNNER = path.join(ROOT, "scripts", "chat-link-rig", "watch-run.js");
const INSTALLER = path.join(ROOT, "scripts", "chat-link-rig", "install-watch-agent.js");

const liveness = require(LIVENESS);
const watchRun = require(RUNNER);
const installer = require(INSTALLER);

const MIN = 60 * 1000;
const BASE_NOW = Date.UTC(2026, 9, 25, 4, 0, 0);

const tmpDir = () => mkTmpDir("w32-");

function rowsToText(rows) {
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

function healthyRow(overrides = {}) {
  return {
    ts: new Date(BASE_NOW).toISOString(),
    ms: BASE_NOW,
    mode: "once",
    base: "https://chat.yoyai.io",
    exitCode: 0,
    ok: true,
    verdict: "VERIFIED",
    reason: "all invariants hold",
    indexStamp: "3a7414be1b",
    swBuildId: "3a7414be1b",
    coherent: true,
    escapeOk: true,
    installOk: true,
    durationMs: 4200,
    evidenceFile: null,
    error: null,
    pid: 1,
    ...overrides,
  };
}

// ─────────────────────────────────────────────────── liveness (pure) ──
describe("W32 liveness — the difference between silence and health", () => {
  it('L1: an EMPTY ledger is NEVER, not FRESH — "no runs" must never read as healthy', () => {
    const r = liveness.evaluateLiveness({ entries: [], now: BASE_NOW, intervalSec: 900 });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.NEVER);
    expect(r.reason).toMatch(/NOT running|no run/i);
    expect(r.ageSec).toBeNull();
  });

  it("L1b: a ledger whose every row is unreadable is still NEVER (and says so)", () => {
    const parsed = liveness.parseLedger("garbage\n{broken\n");
    const r = liveness.evaluateLiveness({
      entries: parsed.entries,
      corrupt: parsed.corrupt,
      corruptAtEnd: parsed.corruptAtEnd,
      now: BASE_NOW,
      intervalSec: 900,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.NEVER);
    // Product wording is "none of its N row(s) are readable" — the expectation was
    // wrong, not the behaviour (the two load-bearing assertions above are untouched).
    expect(r.reason).toMatch(/none of its \d+ row\(s\) are readable/);
  });

  it("L2: a fresh, green run is FRESH — the checker must be able to say OK (W6 lesson)", () => {
    const r = liveness.evaluateLiveness({ entries: [healthyRow()], now: BASE_NOW + 5 * MIN, intervalSec: 900 });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(liveness.STATE.FRESH);
    expect(r.ageSec).toBe(300);
  });

  it("L3: exactly at the tolerance budget still counts as alive (no off-by-one alarm)", () => {
    const r = liveness.evaluateLiveness({ entries: [healthyRow()], now: BASE_NOW + 30 * MIN, intervalSec: 900 });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(liveness.STATE.FRESH);
  });

  it("L4: one second past budget is STALE — a run that stopped is a failure with green history", () => {
    const r = liveness.evaluateLiveness({ entries: [healthyRow()], now: BASE_NOW + 30 * MIN + 1000, intervalSec: 900 });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.STALE);
    expect(r.reason).toMatch(/schedule has stopped|budget/i);
  });

  it("L4b: a long healthy history does NOT buy forgiveness — only the newest row counts", () => {
    const history = Array.from({ length: 50 }, (_, i) => healthyRow({ ms: BASE_NOW - (50 - i) * MIN }));
    const r = liveness.evaluateLiveness({ entries: history, now: BASE_NOW + 120 * MIN, intervalSec: 900 });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.STALE);
  });

  it("L5: tolerance is honoured (1× interval is stale when tolerance=1)", () => {
    const rows = [healthyRow()];
    expect(
      liveness.evaluateLiveness({ entries: rows, now: BASE_NOW + 16 * MIN, intervalSec: 900, tolerance: 1 }).ok,
    ).toBe(false);
    expect(
      liveness.evaluateLiveness({ entries: rows, now: BASE_NOW + 16 * MIN, intervalSec: 900, tolerance: 2 }).ok,
    ).toBe(true);
  });

  it("L6: FRESH but red is FAILING — freshness and correctness are orthogonal", () => {
    const r = liveness.evaluateLiveness({
      entries: [healthyRow({ exitCode: 1, ok: false, verdict: "DRIFT", reason: "escape path closed" })],
      now: BASE_NOW + MIN,
      intervalSec: 900,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.FAILING);
    expect(r.reason).toMatch(/exit 1/);
    expect(r.reason).toMatch(/escape path closed/);
  });

  it("L6b: the newest row wins even when an older red row exists (recovery is visible)", () => {
    const rows = [
      healthyRow({ ms: BASE_NOW, exitCode: 1, ok: false, verdict: "DRIFT" }),
      healthyRow({ ms: BASE_NOW + 10 * MIN, exitCode: 0, ok: true }),
    ];
    const r = liveness.evaluateLiveness({ entries: rows, now: BASE_NOW + 11 * MIN, intervalSec: 900 });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(liveness.STATE.FRESH);
  });

  it("L6c: newest is chosen by ms, not by file order", () => {
    const rows = [
      healthyRow({ ms: BASE_NOW + 10 * MIN, exitCode: 0, ok: true }),
      healthyRow({ ms: BASE_NOW, exitCode: 1, ok: false }),
    ];
    const r = liveness.evaluateLiveness({ entries: rows, now: BASE_NOW + 11 * MIN, intervalSec: 900 });
    expect(r.ok).toBe(true);
  });

  it("L7: an unreadable NEWEST row is CORRUPT — older healthy rows cannot stand in for current health", () => {
    const text = `${rowsToText([healthyRow()])}{"ts":"half-writ`;
    const parsed = liveness.parseLedger(text);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.corruptAtEnd).toBe(true);
    const r = liveness.evaluateLiveness({
      entries: parsed.entries,
      corrupt: parsed.corrupt,
      corruptAtEnd: parsed.corruptAtEnd,
      now: BASE_NOW + MIN,
      intervalSec: 900,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.CORRUPT);
  });

  it("L7b: a corrupt row in the MIDDLE is counted but does not masquerade as the newest state", () => {
    const text = `{"ts":"broken"\n${rowsToText([healthyRow({ ms: BASE_NOW + 5 * MIN })])}`;
    const parsed = liveness.parseLedger(text);
    expect(parsed.corrupt).toBe(1);
    expect(parsed.corruptAtEnd).toBe(false);
    expect(
      liveness.evaluateLiveness({
        entries: parsed.entries,
        corrupt: 1,
        corruptAtEnd: false,
        now: BASE_NOW + 6 * MIN,
        intervalSec: 900,
      }).ok,
    ).toBe(true);
  });

  it('L8: a row "from the future" is CLOCK_SKEW, never a free FRESH', () => {
    const r = liveness.evaluateLiveness({
      entries: [healthyRow({ ms: BASE_NOW + 3600 * 1000 })],
      now: BASE_NOW,
      intervalSec: 900,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.CLOCK_SKEW);
  });

  it("L8b: small skew (inside allowance) does not trip the alarm", () => {
    const r = liveness.evaluateLiveness({
      entries: [healthyRow({ ms: BASE_NOW + 30 * 1000 })],
      now: BASE_NOW,
      intervalSec: 900,
    });
    expect(r.ok).toBe(true);
  });

  it('L9: no interval ⇒ refuse (a checker that cannot define staleness must not answer "fine")', () => {
    expect(() => liveness.evaluateLiveness({ entries: [healthyRow()], now: BASE_NOW })).toThrow(TypeError);
    expect(() => liveness.evaluateLiveness({ entries: [healthyRow()], now: BASE_NOW, intervalSec: 0 })).toThrow(
      TypeError,
    );
    expect(() => liveness.evaluateLiveness({ entries: [healthyRow()], now: BASE_NOW, intervalSec: "abc" })).toThrow(
      TypeError,
    );
  });

  it("L10: parseIntervalSec refuses typos instead of coercing them to 0 (W31 lesson)", () => {
    expect(liveness.parseIntervalSec("10m")).toMatchObject({ ok: false, value: null });
    expect(liveness.parseIntervalSec("0")).toMatchObject({ ok: false });
    expect(liveness.parseIntervalSec("-5")).toMatchObject({ ok: false });
    expect(liveness.parseIntervalSec("")).toMatchObject({ ok: true, value: liveness.DEFAULT_INTERVAL_SEC });
    expect(liveness.parseIntervalSec(undefined)).toMatchObject({ ok: true, value: 900 });
    expect(liveness.parseIntervalSec("60")).toMatchObject({ ok: true, value: 60 });
  });

  it("L11: summarise always names the status so a log line cannot be read as green by omission", () => {
    const never = liveness.evaluateLiveness({ entries: [], now: BASE_NOW, intervalSec: 900 });
    const line = liveness.summarise(never, { rows: 0 });
    expect(line).toMatch(/NEVER/);
    expect(line).toMatch(/ALARM/);
  });
});

// ─────────────────────────────────────────────── runner writes evidence ──
describe("W32 watch-run — every tick leaves a row, including the bad ones", () => {
  function fakeSpawn(result) {
    return () => result;
  }

  function runWith(payload, opts = {}) {
    const dir = tmpDir();
    const ledger = path.join(dir, "watch-ledger.jsonl");
    const out = watchRun.runOnce({
      ledger,
      spawnSync: fakeSpawn(payload),
      nodeBin: "/usr/bin/false",
      nowFn: () => BASE_NOW,
      ...opts,
    });
    return { dir, ledger, out };
  }

  it("R1: a VERIFIED run records verdict, stamps, escape and install in one row", () => {
    const report = {
      base: "https://chat.yoyai.io",
      verdict: "VERIFIED",
      reason: "gate IN_SYNC + coherent stamps",
      stamps: { indexStamp: "3a7414be1b", swBuildId: "3a7414be1b", coherent: true },
      escape: { ok: true },
      install: { ok: true },
      evidenceFile: "/tmp/ev.json",
    };
    const { ledger, out } = runWith({ status: 0, stdout: JSON.stringify(report), stderr: "" });
    expect(out.exitCode).toBe(0);
    expect(out.ledger.ok).toBe(true);
    const parsed = liveness.parseLedger(fs.readFileSync(ledger, "utf8"));
    expect(parsed.entries).toHaveLength(1);
    const row = parsed.entries[0];
    expect(row).toMatchObject({
      exitCode: 0,
      ok: true,
      verdict: "VERIFIED",
      escapeOk: true,
      installOk: true,
      indexStamp: "3a7414be1b",
    });
  });

  it("R1b: the child is invoked with --once (never --watch) — the OS is the loop, not a daemon", () => {
    const dir = tmpDir();
    let captured = null;
    watchRun.runOnce({
      ledger: path.join(dir, "l.jsonl"),
      spawnSync: (_bin, args) => {
        captured = args;
        return { status: 0, stdout: "{}", stderr: "" };
      },
      nowFn: () => BASE_NOW,
    });
    expect(captured).toContain("--once");
    expect(captured).not.toContain("--watch");
    expect(captured.some((a) => a.startsWith("--out="))).toBe(true);
  });

  it('R2: a CRASH still writes a row — "never ran" and "ran and died" are both red but need different fixes', () => {
    const { ledger, out } = runWith({ status: 2, stdout: "", stderr: "TypeError: boom" });
    expect(out.exitCode).toBe(2);
    const row = liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries[0];
    expect(row.exitCode).toBe(2);
    expect(row.verdict).toBeNull();
    expect(row.reason).toMatch(/no parseable report/i);
    expect(row.reason).toMatch(/boom/);
  });

  it("R2b: a signal kill (status null) is recorded as a failure, not as success-by-default", () => {
    const { ledger } = runWith({ status: null, signal: "SIGKILL", stdout: "", stderr: "" });
    const row = liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries[0];
    expect(row.exitCode).toBe(2);
    expect(row.ok).toBe(false);
  });

  it("R2c: spawn throwing is caught and still leaves a row", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    const out = watchRun.runOnce({
      ledger,
      spawnSync: () => {
        throw new Error("ENOENT");
      },
      nowFn: () => BASE_NOW,
    });
    expect(out.exitCode).toBe(2);
    const row = liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries[0];
    expect(row.reason).toMatch(/ENOENT/);
  });

  it("R3: DRIFT is preserved verbatim — a red verdict must survive the adapter", () => {
    const report = {
      verdict: "DRIFT",
      reason: "escape path closed: / is cacheable",
      stamps: { indexStamp: "aaa", swBuildId: "aaa", coherent: true },
      escape: { ok: false },
      install: { ok: true },
    };
    const { ledger } = runWith({ status: 1, stdout: JSON.stringify(report), stderr: "" });
    const row = liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries[0];
    expect(row).toMatchObject({ exitCode: 1, verdict: "DRIFT", escapeOk: false });
    expect(row.reason).toMatch(/cacheable/);
  });

  it("R4: noisy stdout still yields the report (verifier may print before JSON)", () => {
    const stdout = `some human line\n${JSON.stringify({ verdict: "VERIFIED", reason: "ok" })}\ntrailing`;
    const { ledger } = runWith({ status: 0, stdout, stderr: "" });
    const row = liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries[0];
    expect(row.verdict).toBe("VERIFIED");
  });

  it("R5: two ticks produce two rows (append, never overwrite)", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    const spawn = () => ({ status: 0, stdout: '{"verdict":"VERIFIED"}', stderr: "" });
    watchRun.runOnce({ ledger, spawnSync: spawn, nowFn: () => BASE_NOW });
    watchRun.runOnce({ ledger, spawnSync: spawn, nowFn: () => BASE_NOW + 15 * MIN });
    expect(liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries).toHaveLength(2);
  });

  it("R6: the human log is written next to the ledger", () => {
    const { dir } = runWith({ status: 0, stdout: '{"verdict":"VERIFIED"}', stderr: "" });
    const log = fs.readFileSync(path.join(dir, "watch.log"), "utf8");
    expect(log).toMatch(/exit=0/);
    expect(log).toMatch(/VERIFIED/);
  });

  it("R7: end-to-end — a crashed tick makes liveness FAIL (not FRESH, not NEVER)", () => {
    const { ledger } = runWith({ status: 2, stdout: "", stderr: "boom" });
    const parsed = liveness.parseLedger(fs.readFileSync(ledger, "utf8"));
    const r = liveness.evaluateLiveness({ entries: parsed.entries, now: BASE_NOW + MIN, intervalSec: 900 });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(liveness.STATE.FAILING);
  });

  it("R8: never fabricates a verdict when the child says nothing", () => {
    const { ledger } = runWith({ status: 0, stdout: "", stderr: "" });
    const row = liveness.parseLedger(fs.readFileSync(ledger, "utf8")).entries[0];
    expect(row.verdict).toBeNull();
    expect(row.reason).toMatch(/no parseable report/i);
  });
});

// ──────────────────────────────────────────── installer: exists ≠ ran ──
describe("W32 installer — an installed agent that never fired is a lie", () => {
  it("I1: plist pins an ABSOLUTE node and the runner (launchd has a minimal PATH)", () => {
    const text = installer.buildPlist({
      nodeBin: "/opt/homebrew/bin/node",
      runner: "/repo/scripts/chat-link-rig/watch-run.js",
      ledger: "/repo/scripts/chat-link-rig/evidence/watch-ledger.jsonl",
      logDir: "/repo/scripts/chat-link-rig/evidence/logs",
    });
    expect(text).toContain("<string>/opt/homebrew/bin/node</string>");
    expect(text).toContain("<string>/repo/scripts/chat-link-rig/watch-run.js</string>");
    expect(text).toContain("<key>StartInterval</key>");
    expect(text).toMatch(/<key>StartInterval<\/key>\s*<integer>900<\/integer>/);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toContain(installer.LABEL);
    expect(text).toContain("StandardErrorPath");
  });

  it('I1b: a relative interpreter path is refused (this is the W30/W31 "node: command not found" trap)', () => {
    const base = { runner: "/r/watch-run.js", ledger: "/r/l.jsonl", logDir: "/r/logs" };
    expect(() => installer.buildPlist({ ...base, nodeBin: "node" })).toThrow(TypeError);
    expect(() => installer.buildPlist({ ...base, nodeBin: "./node" })).toThrow(TypeError);
  });

  it("I1c: a sub-minute interval is refused rather than silently clamped by launchd", () => {
    expect(() =>
      installer.buildPlist({ nodeBin: "/n", runner: "/r.js", ledger: "/l", logDir: "/d", intervalSec: 5 }),
    ).toThrow(TypeError);
  });

  it("I2: the interval in the plist matches liveness.DEFAULT_INTERVAL_SEC (two clocks, one truth)", () => {
    expect(installer.INTERVAL_SEC).toBe(liveness.DEFAULT_INTERVAL_SEC);
  });

  it("I3: awaitFirstRun FAILS when no row appears — installation alone is not proof", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    let t = 0;
    const res = installer.awaitFirstRun({
      ledger,
      sinceMs: 1000,
      timeoutMs: 5000,
      clock: () => (t += 1000),
      sleep: () => {},
    });
    expect(res.ran).toBe(false);
  });

  it("I3b: awaitFirstRun SUCCEEDS only on a row at/after the install timestamp", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    fs.writeFileSync(ledger, rowsToText([healthyRow({ ms: 500 })]));
    // Advancing clock on purpose: a FROZEN one is what hung the first W32 run at
    // 100% CPU for minutes. The iteration cap in awaitFirstRun now bounds that too
    // (see I5), but a test must not lean on the guard it is meant to be testing around.
    let t = 0;
    const ticking = () => (t += 500);
    expect(
      installer.awaitFirstRun({ ledger, sinceMs: 1000, timeoutMs: 2000, clock: ticking, sleep: () => {} }).ran,
    ).toBe(false);
    fs.appendFileSync(ledger, rowsToText([healthyRow({ ms: 2000 })]));
    const res = installer.awaitFirstRun({ ledger, sinceMs: 1000, timeoutMs: 2000, clock: () => 0, sleep: () => {} });
    expect(res.ran).toBe(true);
    expect(res.newest).toBe(2000);
  });

  it("I5: a FROZEN clock cannot hang the wait — bounded by iteration cap, not only by deadline", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    const started = Date.now();
    const res = installer.awaitFirstRun({ ledger, sinceMs: 1000, timeoutMs: 10000, clock: () => 0, sleep: () => {} });
    expect(res.ran).toBe(false);
    expect(res.polls).toBeLessThanOrEqual(7);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("I4: newestRowMs ignores corrupt rows but never misses a valid newer one", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    fs.writeFileSync(
      ledger,
      `${rowsToText([healthyRow({ ms: 100 })])}not-json\n${JSON.stringify(healthyRow({ ms: 900 }))}\n`,
    );
    expect(installer.newestRowMs(ledger)).toBe(900);
  });

  it("I4b: a missing ledger reads as null (not 0, which would look like an ancient run)", () => {
    expect(installer.newestRowMs(path.join(tmpDir(), "nope.jsonl"))).toBeNull();
  });
});

// ─────────────────────────────────────────── wiring + real CLI exit codes ──
describe("W32 wiring — the pieces must point at each other", () => {
  it("S1: npm exposes a single entry point for each claim", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.scripts["watch:chat"]).toMatch(/watch-run\.js/);
    expect(pkg.scripts["liveness:chat"]).toMatch(/watch-liveness\.js check/);
    expect(pkg.scripts["watch:chat:install"]).toMatch(/install-watch-agent\.js/);
  });

  it("S2: the installer targets THIS runner and the shared ledger (no private copy of the truth)", () => {
    expect(installer.RUNNER).toBe(RUNNER);
    expect(installer.LEDGER).toBe(liveness.defaultLedgerPath().replace(/\.jsonl$/, ".jsonl"));
    const text = installer.buildPlist({
      nodeBin: "/opt/homebrew/bin/node",
      runner: installer.RUNNER,
      ledger: installer.LEDGER,
      logDir: installer.LOG_DIR,
    });
    expect(text).toContain(installer.LEDGER);
  });

  it("S3: CLI exits 1 on a missing ledger — silence is an alarm, not a pass", () => {
    const dir = tmpDir();
    const res = spawnSync(process.execPath, [LIVENESS, "check", `--ledger=${path.join(dir, "none.jsonl")}`], {
      timeout: 120000,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toMatch(/NEVER/);
  });

  it("S4: CLI exits 0 on a fresh green row (the check can go green — no permanent red)", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    fs.writeFileSync(ledger, rowsToText([{ ...healthyRow(), ms: Date.now() }]));
    const res = spawnSync(process.execPath, [LIVENESS, "check", `--ledger=${ledger}`], {
      timeout: 120000,
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/FRESH/);
  });

  it("S5: CLI refuses a malformed --interval instead of assuming 15 minutes", () => {
    const dir = tmpDir();
    const res = spawnSync(
      process.execPath,
      [LIVENESS, "check", `--ledger=${path.join(dir, "x.jsonl")}`, "--interval=15m"],
      {
        timeout: 120000,
        encoding: "utf8",
      },
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toMatch(/bad --interval/);
  });

  it("S6: CLI reports a stale ledger as exit 1 with the budget spelled out", () => {
    const dir = tmpDir();
    const ledger = path.join(dir, "l.jsonl");
    fs.writeFileSync(ledger, rowsToText([healthyRow({ ms: Date.now() - 3 * 60 * 60 * 1000 })]));
    const res = spawnSync(process.execPath, [LIVENESS, "check", `--ledger=${ledger}`], {
      timeout: 120000,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toMatch(/STALE/);
    expect(res.stdout).toMatch(/1800s/);
  });
});
