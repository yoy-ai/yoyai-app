"use strict";
/**
 * auto-restart.test.js — regression tests for the deploy-lag killer.
 *
 * Covers: idle-gated restart, busy never restarts, loop guard self-disable,
 * boot verification success/failure, build-info refresh clears cache.
 * Uses injected fake git/app/probes + tiny intervals — no electron, no network.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { AutoRestart } = require("../../runtime/auto-restart");
const buildInfo = require("../../runtime/build-info");

function makeTmpMarkerFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-ar-"));
  return path.join(dir, "auto-restart.json");
}

function makeFakeApp() {
  return {
    relaunchCalls: 0,
    exitCalls: 0,
    relaunch() {
      this.relaunchCalls += 1;
    },
    exit(code) {
      this.exitCalls += 1;
      this.lastExitCode = code;
    },
  };
}

// tiny intervals so tests run in ms
const FAST = { checkIntervalMs: 15, idleRequiredMs: 20, activityWindowMs: 10 };

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// [FIX T-020] Poll until a condition holds, with a deadline. The old tests used a
// single fixed wait(80)/wait(60) against 15/20/10ms ticks — a timing gamble that went
// flaky under load (the restart is armed on one tick and fires on a later one).
async function waitFor(fn, timeoutMs = 3000, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await wait(stepMs);
  }
  return fn();
}

// ⛔ 2026-10-11 policy: auto-restart is opt-in via YOY_ENABLE_AUTO_RESTART=1.
// Tests that exercise arming/restarting must set the env var first.
beforeAll(() => {
  process.env.YOY_ENABLE_AUTO_RESTART = "1";
});
afterAll(() => {
  delete process.env.YOY_ENABLE_AUTO_RESTART;
});

describe("AutoRestart (deploy-lag killer)", () => {
  test("POLICY GATE (2026-10-11): start() refuses to arm without YOY_ENABLE_AUTO_RESTART=1", async () => {
    const saved = process.env.YOY_ENABLE_AUTO_RESTART;
    delete process.env.YOY_ENABLE_AUTO_RESTART;
    const app = makeFakeApp();
    const logs = [];
    const ar = new AutoRestart({
      ...FAST,
      log: (l) => logs.push(l),
      markerPath: makeTmpMarkerFile(),
      app,
      driftProbe: async () => ({ behind: 9, hash: "a", originHash: "b" }),
      busyProbes: [() => false],
    });
    const r = ar.start();
    expect(r.started).toBe(false);
    expect(r.reason).toBe("disabled-by-policy");
    // give it a full window in which a buggy implementation WOULD have relaunched
    await waitFor(() => app.relaunchCalls > 0, 400);
    expect(app.relaunchCalls).toBe(0); // NEVER relaunches without human opt-in
    ar.stop();
    if (saved !== undefined) process.env.YOY_ENABLE_AUTO_RESTART = saved;
  }, 5000);

  test("restarts when behind + continuously idle; writes loop-guard marker", async () => {
    const markerPath = makeTmpMarkerFile();
    const app = makeFakeApp();
    const logs = [];
    const ar = new AutoRestart({
      ...FAST,
      log: (l) => logs.push(l),
      markerPath,
      app,
      git: null,
      driftProbe: async () => ({ behind: 5, hash: "aaa1111", originHash: "bbb2222" }),
      busyProbes: [() => false], // always idle
    });
    const r = ar.start();
    expect(r.started).toBe(true);
    // several ticks are required: first arms the idle timer, a later one fires restart
    const restarted = await waitFor(() => app.relaunchCalls === 1, 3000);
    expect(restarted).toBe(true);
    expect(app.relaunchCalls).toBe(1);
    const m = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    expect(m.attempts).toBe(1);
    expect(m.expectHash).toBe("bbb2222");
    expect(m.reason).toContain("5 new commit");
    ar.stop();
  }, 5000);

  test("NEVER restarts while busy (tool activity)", async () => {
    const markerPath = makeTmpMarkerFile();
    const app = makeFakeApp();
    const ar = new AutoRestart({
      ...FAST,
      log: () => {},
      markerPath,
      app,
      driftProbe: async () => ({ behind: 2, hash: "aaa1111", originHash: "bbb2222" }),
      busyProbes: [() => true], // always busy
    });
    ar.start();
    await waitFor(() => app.relaunchCalls > 0, 400); // window in which a bug WOULD fire
    expect(app.relaunchCalls).toBe(0);
    ar.stop();
  }, 5000);

  test("no restart when up-to-date (behind=0)", async () => {
    const app = makeFakeApp();
    const ar = new AutoRestart({
      ...FAST,
      log: () => {},
      markerPath: makeTmpMarkerFile(),
      app,
      driftProbe: async () => ({ behind: 0, hash: "x", originHash: "x" }),
      busyProbes: [() => false],
    });
    ar.start();
    await waitFor(() => app.relaunchCalls > 0, 400); // window in which a bug WOULD fire
    expect(app.relaunchCalls).toBe(0);
    ar.stop();
  }, 5000);

  test("loop guard: 3 prior attempts in 24h → self-disable, no relaunch", async () => {
    const markerPath = makeTmpMarkerFile();
    fs.writeFileSync(markerPath, JSON.stringify({ v: 1, attempts: 3, lastAt: Date.now(), expectHash: "zzz" }));
    const app = makeFakeApp();
    const logs = [];
    const ar = new AutoRestart({
      ...FAST,
      log: (l) => logs.push(l),
      markerPath,
      app,
      driftProbe: async () => ({ behind: 9, hash: "a", originHash: "b" }),
      busyProbes: [() => false],
    });
    const r = ar.start();
    expect(r.started).toBe(false); // refuses to arm
    await wait(50);
    expect(app.relaunchCalls).toBe(0);
    ar.stop();
  }, 5000);

  test("verifyOnBoot: hash matches marker → success + counter reset", () => {
    const markerPath = makeTmpMarkerFile();
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        v: 1,
        attempts: 1,
        lastAt: Date.now(),
        fromHash: "old",
        expectHash: buildInfo.getBuildInfo().hash, // simulate: we ARE on new code
        reason: "auto-loaded 1 new commit(s) while agent idle",
      }),
    );
    const logs = [];
    const ar = new AutoRestart({ log: (l) => logs.push(l), markerPath });
    const res = ar.verifyOnBoot();
    expect(res.verified).toBe(true);
    const m = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    expect(m.attempts).toBe(0);
    expect(logs.some((l) => l.includes("restart succeeded"))).toBe(true);
  });

  test("verifyOnBoot: hash mismatch → warns, keeps attempt count", () => {
    const markerPath = makeTmpMarkerFile();
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        v: 1,
        attempts: 2,
        lastAt: Date.now(),
        fromHash: "old",
        expectHash: "deadbee",
      }),
    );
    const logs = [];
    const ar = new AutoRestart({ log: (l) => logs.push(l), markerPath });
    const res = ar.verifyOnBoot();
    expect(res.verified).toBe(false);
    const m = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    expect(m.attempts).toBe(2); // untouched
    expect(logs.some((l) => l.includes("restart verification"))).toBe(true);
  });

  test("verifyOnBoot: no marker → quiet no-op", () => {
    const logs = [];
    const ar = new AutoRestart({ log: (l) => logs.push(l), markerPath: makeTmpMarkerFile() });
    const res = ar.verifyOnBoot();
    expect(res.verified).toBe(false);
    expect(res.reason).toBe("no-marker");
    expect(logs.length).toBe(0);
  });

  test("busy probe failure → treated as busy (safe default)", () => {
    const ar = new AutoRestart({
      busyProbes: [
        () => {
          throw new Error("boom");
        },
      ],
    });
    expect(ar._isBusyNow()).toBe(true);
  });

  test("build-info refresh() clears cache so next read is fresh", () => {
    const first = buildInfo.getBuildInfo();
    buildInfo.refresh();
    const second = buildInfo.getBuildInfo();
    expect(second).toBeTruthy();
    expect(second.version).toBe(first.version);
    expect(typeof second.hash).toBe("string");
  });
});
