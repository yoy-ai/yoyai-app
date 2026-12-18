// dup-main-guard-live-instance.test.js — [Row 260 2026-11-21] A6/DUP-MAIN-GUARD-KILLS-LIVE-INSTANCE
//
// Defect (reproduced 12:39:30-38 on Eric inst0:9300, PID 1722, uptime 2h37m, CDP
// healthy): a second launch with identical YOY_BUILD_CONFIG + port killed the
// LIVE, healthy first main instead of refusing to start. The guard's kill
// decision used a "stale generation" heuristic that cannot distinguish a live
// healthy main from a zombie: it treats "port held" + TCP-connectable as
// sufficient evidence of staleness — NO liveness handshake, NO port-probe of
// the holder before killing. Worse, it runs AFTER the successor has already
// failed its devtools bind, so the guard destroys the working instance on
// behalf of a successor that can never serve.
//
// User-visible outcome of a double-click / duplicate launch today: the app
// appears to restart itself and ends up BROKEN (no remote debugging, degraded
// IPC), instead of either refusing the second launch or focusing the existing
// window.
//
// Wrong decision being pinned: treating `port held` + `TCP accept` as proof of
// staleness. Required fix contract:
//   1. LIVENESS PROBE — before killing, probe the holder's CDP HTTP endpoint
//      (GET /json/version). A holder that answers 200 is ALIVE: DO NOT kill it;
//      the second launch must refuse/exit non-zero (or focus the existing).
//   2. A holder that accepts TCP but NEVER answers the probe within the window
//      is a true zombie: the guard MUST still kill it (P3-68 RAM-storm
//      protection is preserved).
//
// REGRESSION: test 1 fails on main (guard SIGTERMs the healthy child);
// both tests pass once the liveness probe lands.
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const http = require("http");
const { spawn } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..", "..");
const GUARD = path.join(REPO, "src", "main", "duplicate-main-guard.js");

const BOOT_MS = 15000; // wait for child fixture to serve
const PROBE_WINDOW_MS = 2500; // liveness-probe budget the fix is allowed

function httpProbe(port, timeoutMs = PROBE_WINDOW_MS) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/json/version", timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
  });
}

function freePort() {
  return new Promise((res) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });
}

function waitUntil(fn, ms, step = 150) {
  return new Promise(async (resolve) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return resolve(true);
      await new Promise((r) => setTimeout(r, step));
    }
    resolve(false);
  });
}

/** Spawn a fixture child that binds the port: mode "healthy" | "zombie". */
function spawnHolder(mode, port) {
  const script =
    mode === "healthy"
      ? `const http=require("http");const s=http.createServer((q,r)=>{` +
        `if(q.url==="/json/version"){r.writeHead(200,{"Content-Type":"application/json"});` +
        `r.end(JSON.stringify({Browser:"Chrome/132.0.6834.210-fixture",webSocketDebuggerUrl:"ws://127.0.0.1:${port}"}));}` +
        `else{r.writeHead(404);r.end();}});s.listen(${port},"127.0.0.1");`
      : `const net=require("net");const s=net.createServer((c)=>{` + // accepts TCP, NEVER answers HTTP
        `c.on("data",()=>{});});s.listen(${port},"127.0.0.1");`;
  const file = path.join(os.tmpdir(), `row260-${mode}-${process.pid}-${port}.js`);
  fs.writeFileSync(file, script);
  const child = spawn(process.execPath, [file], { stdio: "ignore" });
  child.unref();
  return { child, file };
}

// [2026-12-03] Cleaning by scanning os.tmpdir() is not a hook that can be given 10s: on a dev machine
// /tmp holds thousands of entries (worktrees, probe dirs) and the scan timed out, failing the whole
// file in a parallel run while it passed in isolation. Timeout raised, and a failed scan is now a
// no-op instead of an error — cleanup of a temp file must never fail a suite.
afterAll(() => {
  let entries = [];
  try {
    entries = fs.readdirSync(os.tmpdir());
  } catch (_e) {
    return;
  }
  for (const f of entries) {
    if (f.startsWith("row260-")) {
      try {
        fs.unlinkSync(path.join(os.tmpdir(), f));
      } catch (_e) {
        /* best-effort cleanup */
      }
    }
  }
}, 30000);

describe("Row 260: DupMainGuard must not kill a LIVE healthy instance", () => {
  const g = require(GUARD);

  test(
    "L1: holder answering GET /json/version 200 is ALIVE — guard must NOT kill it; " +
      "second launch refuses instead (killed[] excludes healthy pid, endpoint still serves)",
    async () => {
      const port = await freePort();
      const { child } = spawnHolder("healthy", port);
      try {
        const up = await waitUntil(() => httpProbe(port), BOOT_MS);
        expect(up).toBe(true); // fixture is a faithful "healthy main"
        const pidBefore = child.pid;

        const logs = [];
        const r = await g.guardDuplicateMain(
          ["electron", ".", `--remote-debugging-port=${port}`],
          (m) => logs.push(m),
        );

        // 1) the healthy holder survived
        expect(r.killed).not.toContain(pidBefore);
        let aliveAfter = true;
        try {
          process.kill(pidBefore, 0);
        } catch (_e) {
          aliveAfter = false;
        }
        expect(aliveAfter).toBe(true);

        // 2) the endpoint STILL answers 200 — working instance was left serving
        expect(await httpProbe(port)).toBe(true);

        // 3) the guard must have DETECTED health, not silently proceeded to kill:
        //    result must record that the existing instance was preserved.
        const flat = JSON.stringify(r) + logs.join("|");
        expect(flat).toMatch(/healthy|alive|refus|focus|existing/i);
      } finally {
        try {
          child.kill("SIGKILL");
        } catch (_e) {
          /* fixture cleanup */
        }
      }
    },
    40000,
  );

  test(
    "L2: holder that accepts TCP but never answers the liveness probe is a ZOMBIE — " +
      "guard MUST still kill it and free the port (P3-68 RAM-storm protection kept)",
    async () => {
      const port = await freePort();
      const { child } = spawnHolder("zombie", port);
      try {
        // port is LISTENing (TCP accept works)...
        const listening = await waitUntil(async () => {
          return new Promise((res) => {
            const s = net.connect({ port, host: "127.0.0.1" });
            const done = (ok) => {
              s.destroy();
              res(ok);
            };
            s.setTimeout(500, () => done(false));
            s.once("connect", () => done(true));
            s.once("error", () => done(false));
          });
        }, BOOT_MS);
        expect(listening).toBe(true);
        // ...but the CDP endpoint is dead (this is what makes it a zombie)
        expect(await httpProbe(port)).toBe(false);

        const r = await g.guardDuplicateMain(
          ["electron", ".", `--remote-debugging-port=${port}`],
          () => {},
        );

        expect(r.guarded).toBe(true);
        expect(r.killed).toContain(child.pid);
        // socket actually cleared
        const cleared = await waitUntil(async () => {
          return new Promise((res) => {
            const s = net.connect({ port, host: "127.0.0.1" });
            const done = (clearedNow) => {
              s.destroy();
              res(clearedNow);
            };
            s.setTimeout(400, () => done(true));
            s.once("connect", () => done(false)); // connect OK = still held
            s.once("error", () => done(true)); // refused = socket cleared
          });
        }, 8000);
        expect(cleared).toBe(true);
      } finally {
        try {
          child.kill("SIGKILL");
        } catch (_e) {
          /* fixture cleanup */
        }
      }
    },
    40000,
  );
});
