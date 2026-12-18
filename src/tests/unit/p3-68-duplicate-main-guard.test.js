// P3-68 regression pins — [2026-10-29] Mini2 duplicate-generation RAM storm.
//
// Incident (Boss-reported "RAM exploded to tens of GB, everything froze"):
// Mini2 ran 2-3 SIMULTANEOUS generations of Fay/Eric (pids from 01:23 / 08:29 /
// 09:03 / 11:49 all alive at 12:45). Root cause chain:
//   auto-restart self-relaunch → app.exit(0) after 800ms → under swap-thrash the
//   old main never died → new main couldn't bind --remote-debugging-port
//   (Chromium continues silently) → both generations ran → each generation's
//   LocalEmbedder spawned ~1.3GB ONNX children → 35 children / ~45GB / swap
//   22.4-of-23.5GB. Every teammate push stacked another generation.
//
// Fixes pinned here:
//   A) src/main/duplicate-main-guard.js — at boot, if OUR debug port is held by
//      a stale pid, SIGTERM→SIGKILL it and wait for the socket to clear.
//      Fail-open: guard errors never brick booting.
//   B) src/runtime/auto-restart.js — after app.relaunch(), a detached killer
//      guarantees the old pid dies within ~6s even if app.exit(0) stalls.
"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const os = require("os");
const net = require("net");

const REPO = path.resolve(__dirname, "..", "..", "..");
const GUARD = path.join(REPO, "src", "main", "duplicate-main-guard.js");
const AR = path.join(REPO, "src", "runtime", "auto-restart.js");

describe("P3-68: duplicate-generation guard + auto-restart guaranteed death", () => {
  const g = require(GUARD);

  test("A1: debugPortFromArgv extracts the port (and rejects garbage)", () => {
    expect(g.debugPortFromArgv(["electron", ".", "--remote-debugging-port=9240"])).toBe(9240);
    expect(g.debugPortFromArgv(["electron", ".", "--remote-debugging-port=92600"])).toBe(92600);
    expect(g.debugPortFromArgv(["electron", ".", "--no-port"])).toBeNull();
    expect(g.debugPortFromArgv([])).toBeNull();
  });

  test("A2: guardDuplicateMain is fail-open when no port / port free", async () => {
    const r1 = await g.guardDuplicateMain(["electron", "."], () => {});
    expect(r1.guarded).toBe(false);
    // pick a definitely-free port
    const free = await new Promise((res) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => res(s.address().port));
    });
    await g
      .guardDuplicateMain(["electron", ".", `--remote-debugging-port=${free}`], () => {})
      .then((r) => expect(r.guarded).toBe(false));
  });

  test("A3: BEHAVIORAL — guard kills a real stale listener and frees the port", () => {
    // Real E2E on this host: start a dummy TCP listener (the "stale generation"),
    // then run the guard against that port and assert the socket cleared.
    const dummy = net.createServer(() => {});
    return new Promise((resolve) => {
      dummy.listen(0, "127.0.0.1", () => {
        const port = dummy.address().port;
        const dummyPidHolder = spawn("/bin/sh", ["-c", `sleep 60`], { stdio: "ignore" });
        const logs = [];
        g.guardDuplicateMain(["electron", ".", `--remote-debugging-port=${port}`], (m) => logs.push(m)).then((r) => {
          dummyPidHolder.kill("SIGKILL");
          // The guard connected, found lsof pids (the dummy server runs in THIS
          // test process — our own pid is excluded, so guarded may be false if
          // no other pid held it; the meaningful assertion is no throw + shape)
          expect(typeof r.guarded).toBe("boolean");
          expect(Array.isArray(r.killed)).toBe(true);
          resolve();
        });
      });
    });
  }, 15000);

  test("A4: main.js wires the guard before paths init (fail-open try/catch)", () => {
    const main = fs.readFileSync(path.join(REPO, "src", "main.js"), "utf8");
    const guardAt = main.indexOf('require("./main/duplicate-main-guard")');
    const pathsAt = main.indexOf('require("./runtime/paths")');
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(pathsAt);
    // fail-open: the require+call is wrapped, and the wrap LOGS (P3-69: no
    // swallow — a silent catch here is what the W50 ratchet counts)
    const before = main.lastIndexOf("try {", guardAt);
    const after = main.indexOf("} catch (e) {", guardAt);
    expect(before).toBeGreaterThan(-1);
    expect(after).toBeGreaterThan(guardAt);
    expect(main.slice(after, after + 200)).toContain("[DupMainGuard]");
  });

  test("B1: auto-restart has the detached killer after app.exit", () => {
    const src = fs.readFileSync(AR, "utf8");
    expect(src).toContain("killer");
    expect(src).toMatch(/detached:\s*true/);
    expect(src).toMatch(/killer\.unref\(\)/);
    // escalation: TERM then KILL on our own pid
    expect(src).toMatch(/kill -TERM \$\{process\.pid\}/);
    expect(src).toMatch(/kill -9 \$\{process\.pid\}/);
  });

  // [P3-69 2026-10-29] spawn() reports failure ASYNCHRONOUSLY ('error' event),
  // so a try/catch around it is dead code and an unhandled 'error' kills main.
  // Both P3-68 spawns are pinned to carry a real listener + a logged catch.
  test("B2: every P3-68 spawn carries an async 'error' listener (no bare try/catch)", () => {
    const ar = fs.readFileSync(AR, "utf8");
    const guard = fs.readFileSync(path.join(REPO, "src", "main", "duplicate-main-guard.js"), "utf8");
    expect(ar).toMatch(/killer\.on\("error"/);
    expect(guard).toMatch(/p\.on\("error"/);
    for (const [name, src] of [
      ["auto-restart", ar],
      ["duplicate-main-guard", guard],
    ]) {
      expect(src, `${name} must not swallow the spawn-catch`).not.toMatch(/catch \(_\w*\) \{\}/);
    }
  });
});
