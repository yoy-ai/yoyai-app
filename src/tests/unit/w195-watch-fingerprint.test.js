/**
 * w195-watch-fingerprint.test.js — W195  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * THE DEFECT THIS FILE LOCKS DOWN
 * -------------------------------
 * W194 shipped `live-fingerprint.js` because a build-id watcher is structurally
 * blind to a version swap that keeps the id: the 154-row ledger showed three
 * consecutive rows with identical `swBuildId`/`indexStamp` while live /sw.js
 * bytes had actually changed between them. W195 was meant to fix that by
 * recording a byte fingerprint (`fp.*`) on every tick.
 *
 * The first cut of that wiring passed `--no-write` to live-fingerprint.js,
 * directly contradicting the comment above the flag ("the write is what gives
 * the NEXT tick something to diff against"). live-fingerprint.js only persists a
 * snapshot when `opts.snapshot && !opts.noWrite`, so:
 *
 *   baseline never created  ⇒  every tick forever reports state:"BASELINE"
 *
 * Measured on the scheduler path before the fix, 2026-10-27T03:07:07Z and
 * 03:07:09Z: both ticks `fp=BASELINE`, and the snapshot file did not exist
 * afterwards. The same CLI minus `--no-write` went BASELINE → UNCHANGED and left
 * a 1912-byte snapshot. After the fix the scheduler path went BASELINE →
 * UNCHANGED (03:07:39Z / 03:07:41Z).
 *
 * WHY THIS MATTERED MORE THAN A NORMAL BUG
 * ----------------------------------------
 * A permanently-BASELINE column is worse than no column: it says "I am watching"
 * while watching nothing, and it invites exactly the trust that the mission
 * exists to deny — that a silent swap would be noticed.
 *
 * These tests drive the CONSUMER (`watch-run`) with a fake transport that
 * faithfully emulates the producer's write contract, so the regression is locked
 * without touching production traffic.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const watchRun = require(path.join(__dirname, "..", "..", "..", "scripts", "chat-link-rig", "watch-run.js"));
const liveness = require(path.join(__dirname, "..", "..", "..", "scripts", "chat-link-rig", "watch-liveness.js"));

const NOW = 1770000000000;
const VERIFIER = "live-verify-watch.js";

function verifierReport(overrides = {}) {
  return {
    base: "https://chat.yoyai.io",
    verdict: "OK",
    reason: null,
    stamps: { indexStamp: "326590cb41", swBuildId: "326590cb41", coherent: true },
    escape: { ok: true },
    install: { ok: true },
    evidenceFile: "/tmp/live-verify-x.json",
    ...overrides,
  };
}

function fpReport(changeState, extra = {}) {
  return {
    ok: true,
    base: "https://chat.yoyai.io",
    verdict: "OK",
    exitCode: 0,
    coherent: true,
    artifacts: [
      { name: "buildid.txt", bytes: 11, sha256: "aa" },
      { name: "sw.js", bytes: 17097, sha256: "bb" },
      { name: "index.html", bytes: 60833, sha256: "cc" },
      { name: "chat.js", bytes: 235104, sha256: "dd" },
    ],
    change: { state: changeState, changed: changeState === "CHANGED" ? extra.changed || [] : null },
    ...extra,
  };
}

const isFingerprintCall = (args) => String(args[0]).endsWith("live-fingerprint.js");

/** Fake transport: verifier vs fingerprint distinguished by the script path. */
function makeSpawn({
  verifier = verifierReport(),
  verifierExit = 0,
  fp = fpReport("UNCHANGED"),
  fpExit = 0,
  onFp,
} = {}) {
  const calls = [];
  const fn = (bin, args) => {
    calls.push(args);
    if (isFingerprintCall(args)) {
      const custom = onFp ? onFp(args) : null;
      if (custom) return custom;
      return { status: fpExit, stdout: JSON.stringify(fp), stderr: "" };
    }
    return { status: verifierExit, stdout: JSON.stringify(verifier), stderr: "" };
  };
  fn.calls = calls;
  fn.fpCalls = () => calls.filter(isFingerprintCall);
  return fn;
}

function tmpLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w195-"));
  return { dir, ledger: path.join(dir, "ledger.jsonl") };
}

describe("W195 — the fingerprint is argument-correct (the --no-write regression)", () => {
  it("does NOT pass --no-write when a snapshot path is given (the exact defect)", () => {
    const spawn = makeSpawn();
    watchRun.runFingerprint({ spawnSync: spawn, base: "https://chat.yoyai.io", snapshotPath: "/tmp/w195-snap.json" });

    const [args] = spawn.fpCalls();
    expect(args).toBeDefined();
    // The assertion that would have failed on the pre-fix code:
    expect(args).not.toContain("--no-write");
  });

  it("passes --snapshot=<the path it was given> so the next tick has a baseline", () => {
    const spawn = makeSpawn();
    watchRun.runFingerprint({ spawnSync: spawn, base: "https://chat.yoyai.io", snapshotPath: "/tmp/w195-snap.json" });

    expect(spawn.fpCalls()[0]).toContain("--snapshot=/tmp/w195-snap.json");
  });

  it("passes --no-write only when NO snapshot path is given (nothing is meant to persist)", () => {
    const spawn = makeSpawn();
    watchRun.runFingerprint({ spawnSync: spawn, base: "https://chat.yoyai.io", snapshotPath: null });

    const [args] = spawn.fpCalls();
    expect(args).toContain("--no-write");
    expect(args.some((a) => a.startsWith("--snapshot="))).toBe(false);
  });

  it("forwards --json and --base so the report is machine-read and origin-pinned", () => {
    const spawn = makeSpawn();
    watchRun.runFingerprint({ spawnSync: spawn, base: "https://example.test", snapshotPath: "/tmp/s.json" });

    const [args] = spawn.fpCalls();
    expect(args).toContain("--json");
    expect(args).toContain("--base=https://example.test");
  });
});

describe("W195 — a fingerprint that could not run is never 'UNCHANGED'", () => {
  it("spawn throwing yields UNAVAILABLE with a CONTRACT_VIOLATION, not silence", () => {
    const spawn = () => {
      throw new Error("EAGAIN: fork failed");
    };
    const summary = watchRun.runFingerprint({ spawnSync: spawn, snapshotPath: "/tmp/s.json" });

    expect(summary.state).toBe("UNAVAILABLE");
    expect(summary.state).not.toBe("UNCHANGED");
    expect(summary.error).toContain("CONTRACT_VIOLATION");
    expect(summary.error).toContain("EAGAIN: fork failed");
  });

  it("unparseable stdout yields UNAVAILABLE + CONTRACT_VIOLATION and carries the stderr tail", () => {
    const spawn = () => ({ status: 2, stdout: "not json at all", stderr: "TypeError: fetch failed\n" });
    const summary = watchRun.runFingerprint({ spawnSync: spawn, snapshotPath: "/tmp/s.json" });

    expect(summary.state).toBe("UNAVAILABLE");
    expect(summary.error).toContain("CONTRACT_VIOLATION");
    expect(summary.error).toContain("TypeError: fetch failed");
  });

  it("a report with no change.state is UNAVAILABLE, never UNCHANGED", () => {
    const summary = watchRun.summariseFingerprint({ ok: true, artifacts: [] });
    expect(summary.state).toBe("UNAVAILABLE");
  });

  it("an unknown change.state is UNAVAILABLE (no invented vocabulary)", () => {
    const summary = watchRun.summariseFingerprint({ change: { state: "PROBABLY_FINE" } });
    expect(summary.state).toBe("UNAVAILABLE");
  });

  it("a corrupt snapshot is surfaced as an error, not swallowed into a clean verdict", () => {
    const summary = watchRun.summariseFingerprint(
      fpReport("UNCHANGED", { snapshotError: "cannot read snapshot /tmp/x: Unexpected end of JSON" }),
    );
    expect(summary.error).toContain("cannot read snapshot");
  });
});

describe("W195 — CHANGED is recorded with the numbers needed to answer 'what moved'", () => {
  it("maps changed[] to name + bytesFrom/bytesTo + sha pair", () => {
    const summary = watchRun.summariseFingerprint(
      fpReport("CHANGED", {
        changed: [{ name: "chat.js", bytesFrom: 235104, bytesTo: 256409, from: "oldsha", to: "newsha" }],
      }),
    );

    expect(summary.state).toBe("CHANGED");
    expect(summary.changed).toEqual([
      { name: "chat.js", bytesFrom: 235104, bytesTo: 256409, shaFrom: "oldsha", shaTo: "newsha" },
    ]);
  });

  it("keeps artifacts on every tick so byte drift is comparable across rows", () => {
    const summary = watchRun.summariseFingerprint(fpReport("UNCHANGED"));
    expect(summary.artifacts).toHaveLength(4);
    expect(summary.artifacts[3]).toEqual({ name: "chat.js", bytes: 235104, sha: "dd" });
  });

  it("changed[] is null unless state is CHANGED (no half-true diff blocks)", () => {
    const summary = watchRun.summariseFingerprint(fpReport("UNCHANGED", { changed: [{ name: "sw.js" }] }));
    expect(summary.changed).toBeNull();
  });

  it("fpChange renders '← chat.js 235104→256409B' and stays empty when nothing changed", () => {
    expect(watchRun.fpChange({ changed: [{ name: "chat.js", bytesFrom: 235104, bytesTo: 256409 }] })).toBe(
      " ← chat.js 235104→256409B",
    );
    expect(watchRun.fpChange({ changed: null })).toBe("");
    expect(watchRun.fpChange(null)).toBe("");
  });
});

describe("W195 — the fingerprint can never suppress the verifier's own verdict", () => {
  it("keeps the verifier's exit code and verdict when the fingerprint is CHANGED", () => {
    const { ledger } = tmpLedger();
    const spawn = makeSpawn({
      verifier: verifierReport({ verdict: "DRIFT", reason: "C5 chat.js bytes" }),
      verifierExit: 1,
      fp: fpReport("CHANGED", { changed: [{ name: "chat.js", bytesFrom: 1, bytesTo: 2 }] }),
      fpExit: 1,
    });

    const result = watchRun.runOnce({ ledger, spawnSync: spawn, fingerprint: true, nowFn: () => NOW });

    expect(result.entry.exitCode).toBe(1);
    expect(result.entry.verdict).toBe("DRIFT");
    expect(result.entry.reason).toBe("C5 chat.js bytes");
    // ...and the second channel is reported separately rather than resolved into it.
    expect(result.entry.fp.state).toBe("CHANGED");
  });

  it("records the verifier's row even when the fingerprint fails entirely", () => {
    const { ledger } = tmpLedger();
    const spawn = makeSpawn({
      verifier: verifierReport({ verdict: "OK" }),
      verifierExit: 0,
      onFp: () => ({ status: 3, stdout: "", stderr: "kaboom\n" }),
    });

    const result = watchRun.runOnce({ ledger, spawnSync: spawn, fingerprint: true, nowFn: () => NOW });

    expect(result.entry.verdict).toBe("OK");
    expect(result.entry.exitCode).toBe(0);
    expect(result.entry.fp.state).toBe("UNAVAILABLE");
  });
});

describe("W195 — opt-in only: hermetic by default", () => {
  it("fingerprint omitted => DISABLED and NO fingerprint child is spawned", () => {
    const { ledger } = tmpLedger();
    const spawn = makeSpawn();

    const result = watchRun.runOnce({ ledger, spawnSync: spawn, nowFn: () => NOW });

    expect(result.entry.fp.state).toBe("DISABLED");
    expect(spawn.fpCalls()).toHaveLength(0);
  });

  it("an injected fingerprint function is used directly (no child process)", () => {
    const { ledger } = tmpLedger();
    const spawn = makeSpawn();
    let asked = null;

    const result = watchRun.runOnce({
      ledger,
      spawnSync: spawn,
      nowFn: () => NOW,
      fingerprint: (ctx) => {
        asked = ctx;
        return fpReport("UNCHANGED");
      },
    });

    expect(spawn.fpCalls()).toHaveLength(0);
    expect(result.entry.fp.state).toBe("UNCHANGED");
    expect(asked).toHaveProperty("base", "https://chat.yoyai.io");
  });

  it("the snapshot lives NEXT TO its ledger, never in a global temp path", () => {
    const { dir, ledger } = tmpLedger();
    expect(watchRun.defaultSnapshotPath(ledger)).toBe(path.join(dir, "fingerprint-snapshot.json"));
  });

  it("historical rows without fp read as null, not as a fabricated state", () => {
    const entry = liveness.buildEntry({ now: NOW, mode: "once", base: "https://chat.yoyai.io", exitCode: 1 });
    expect(entry.fp).toBeNull();
  });
});

describe("W195 — end-to-end: a baseline that persists (the regression, in one test)", () => {
  /**
   * Emulates live-fingerprint.js's persistence contract exactly:
   *   --no-write present        => never persists, always BASELINE
   *   snapshot + no --no-write  => read previous (if any) → report → WRITE
   *
   * On the pre-fix code the first branch is taken on every tick, so tick 2 is
   * still BASELINE and this test fails. That is the point.
   */
  function emulatingSpawn(snapshotExpected) {
    return (bin, args) => {
      if (!isFingerprintCall(args)) {
        return { status: 0, stdout: JSON.stringify(verifierReport()), stderr: "" };
      }
      const noWrite = args.includes("--no-write");
      const snapArg = args.find((a) => a.startsWith("--snapshot="));
      const snapPath = snapArg ? snapArg.slice("--snapshot=".length) : null;

      let state = "BASELINE";
      if (snapPath && !noWrite && fs.existsSync(snapPath)) state = "UNCHANGED";

      if (snapPath && !noWrite) {
        fs.writeFileSync(snapPath, JSON.stringify({ artifacts: [] }));
        expect(snapPath).toBe(snapshotExpected);
      }
      return { status: 0, stdout: JSON.stringify(fpReport(state)), stderr: "" };
    };
  }

  it("tick 1 persists a baseline and tick 2 reports UNCHANGED (pre-fix: BASELINE forever)", () => {
    const { dir, ledger } = tmpLedger();
    const expectedSnapshot = path.join(dir, "fingerprint-snapshot.json");
    const spawn = emulatingSpawn(expectedSnapshot);

    const tick1 = watchRun.runOnce({ ledger, spawnSync: spawn, fingerprint: true, nowFn: () => NOW });
    expect(tick1.entry.fp.state).toBe("BASELINE");
    expect(fs.existsSync(expectedSnapshot)).toBe(true);

    const tick2 = watchRun.runOnce({ ledger, spawnSync: spawn, fingerprint: true, nowFn: () => NOW });
    expect(tick2.entry.fp.state).toBe("UNCHANGED");

    // The machine ledger is the contract: both rows carry their own fp block.
    const rows = fs
      .readFileSync(ledger, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.fp.state)).toEqual(["BASELINE", "UNCHANGED"]);
  });

  it("a real byte swap between ticks surfaces as CHANGED with both byte counts", () => {
    const { dir, ledger } = tmpLedger();
    const snapPath = path.join(dir, "fingerprint-snapshot.json");
    let liveBytes = 235104;

    const spawn = (bin, args) => {
      if (!isFingerprintCall(args)) return { status: 0, stdout: JSON.stringify(verifierReport()), stderr: "" };
      const prev = fs.existsSync(snapPath) ? JSON.parse(fs.readFileSync(snapPath, "utf8")) : null;
      const state = !prev ? "BASELINE" : prev.chatBytes === liveBytes ? "UNCHANGED" : "CHANGED";
      const changed = state === "CHANGED" ? [{ name: "chat.js", bytesFrom: prev.chatBytes, bytesTo: liveBytes }] : [];
      fs.writeFileSync(snapPath, JSON.stringify({ chatBytes: liveBytes }));
      return { status: 1, stdout: JSON.stringify(fpReport(state, { changed })), stderr: "" };
    };

    watchRun.runOnce({ ledger, spawnSync: spawn, fingerprint: true, nowFn: () => NOW });
    liveBytes = 256409; // the desktop version lands on live between ticks
    const tick2 = watchRun.runOnce({ ledger, spawnSync: spawn, fingerprint: true, nowFn: () => NOW });

    expect(tick2.entry.fp.state).toBe("CHANGED");
    expect(tick2.entry.fp.changed[0]).toMatchObject({ name: "chat.js", bytesFrom: 235104, bytesTo: 256409 });
    // This is the sentence W194 could not answer: the swap now has a timestamp.
    expect(tick2.entry.ts).toBe(new Date(NOW).toISOString());
  });
});
