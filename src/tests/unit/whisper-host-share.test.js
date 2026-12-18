// whisper-host-share.test.js — [2026-11-29] row infra:whisper-server-per-instance-oom
//
// The 16GB mini2 OOM: every YOY instance resolved its OWN whisper model copy,
// the manager's port hash then differed per instance, and each spawned its own
// ~1.9GB whisper-server (two of those killed five agents). These tests pin the
// host-share contract WITHOUT spawning real whisper binaries:
//
//   T1  resolver: shared host copy wins over instance-local copy (one port)
//   T2  resolver: no shared copy → instance-local behavior unchanged (back-compat)
//   T3  two managers, same shared model → second is a CLIENT: exactly ONE
//       spawn, second never kills (acceptance #1)
//   T4  idle clock sees CLIENT requests via the shared activity file — an
//       owner past its own idle limit must NOT shutdown while a client
//       transcribed recently (acceptance #2)
//   T5  shared server dies → client's transcribe returns null, lifecycle
//       settles, next start spawns its OWN server (acceptance #3:
//       single-instance behavior unchanged)
//
// Hermetic: fake spawn injects a net server as "the child"; real ports on
// 127.0.0.1 in the isolated 184xx range (env set BEFORE require, same pattern
// as whisper-server-manager.test.js).
//
// [2026-12-11] Harness teardown (ledger row 181). This file used to kill its own
// fork worker. The fake child answered TCP but never HTTP, so the manager fell into
// its port-clash branch and returned an {external:true} handle for the server it had
// just spawned itself. _killEngine (whisper-server-manager.js:368) never kills an
// external handle, so lifecycle.stop() closed nothing and each test left its server
// listening. T5 then deletes the .serving sidecar and calls ensureReady(): the port
// still answers, the sidecar is gone, the manager takes its squatter path
// (_killPortOwner), lsof names the port owner — this test worker — and the worker
// kills itself ("Worker exited unexpectedly", exit 1, 3 passed (6)). That is the
// shard 2/4 red every PR carried. Three harness changes: the fake answers GET / and
// reports exitCode null like a real child, and the harness closes its servers before
// each test and again after all of them.

import fs from "fs";
import http from "http";
import { createRequire } from "module";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../../..");
process.env.YOY_WHISPER_SERVER_PORT = "18451";
const TEST_PORT = 18451;

const { WhisperServerManager } = require(path.join(ROOT, "src/runtime/whisper-server-manager.js"));
const { resolveWhisperModel } = require(path.join(ROOT, "src/runtime/whisper-model-resolver.js"));
const { ChildLifecycle, STATES } = require(path.join(ROOT, "src/runtime/child-lifecycle.js"));

// ── scratch dirs ───────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "whs-"));
const hostRoot = path.join(tmp, "YOY");
const fayModels = path.join(hostRoot, "Fay", "models", "whisper");
const ericModels = path.join(hostRoot, "Eric", "models", "whisper");
const sharedModels = path.join(hostRoot, "models", "whisper");
fs.mkdirSync(fayModels, { recursive: true });
fs.mkdirSync(ericModels, { recursive: true });
fs.mkdirSync(sharedModels, { recursive: true });
const fayModel = path.join(fayModels, "ggml-medium.bin");
const ericModel = path.join(ericModels, "ggml-medium.bin");
const sharedModel = path.join(sharedModels, "ggml-medium.bin");
fs.writeFileSync(fayModel, "fay-model-bytes");
fs.writeFileSync(ericModel, "eric-model-bytes");
fs.writeFileSync(sharedModel, "shared-model-bytes");

// ── fake spawn harness: a real net server stands in for the whisper child ───
// The manager probes the port with TCP, reads the sidecar, and transcribes via
// HTTP POST /inference — the fake answers all three faithfully.
// Every server this harness creates is tracked in `servers`, so the teardown can
// close the ones a test left behind.
const servers = [];
// closeServer never rejects: it drops any connection the fake still holds, then
// closes the server if it is still listening.
const closeServer = (srv) =>
  new Promise((resolve) => {
    if (!srv) return resolve();
    if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
    if (!srv.listening) return resolve();
    srv.close(() => resolve());
  });
const closeAllFakeServers = async () => {
  for (const srv of servers.splice(0)) {
    await closeServer(srv);
  }
};
function fakeServerManager({ modelPath, onKill }) {
  const m = new WhisperServerManager();
  let kills = 0;
  let spawns = 0;
  const realKill = m._killEngine.bind(m);
  m._killEngine = async (handle, why) => {
    kills += 1;
    if (onKill) onKill(handle, why);
    return realKill(handle, why);
  };
  m._spawnServer = async (opts) => {
    spawns += 1;
    // write the JSON sidecar exactly like the real one
    const tt = Number.isFinite(opts.threads) && opts.threads > 0 ? opts.threads : 8;
    fs.writeFileSync(opts.modelPath + ".serving", JSON.stringify({ model: opts.modelPath, threads: tt }));
    fs.writeFileSync(opts.modelPath + ".activity", "");
    // "ready" means the server answers (#4868): after spawning, the manager polls
    // GET / until it gets a response, so the fake answers like a whisper-server.
    const srv = http.createServer((_req, res) => {
      res.end("ok");
    });
    // A real child reports exitCode null while it runs.
    srv.exitCode = null;
    await new Promise((r) => srv.listen(m.port, "127.0.0.1", r));
    servers.push(srv);
    srv._fakeClose = () => closeServer(srv);
    srv.kill = async () => {
      await closeServer(srv);
    };
    return srv;
  };
  m._spawns = () => spawns;
  m._kills = () => kills;
  return m;
}

const realTotal = os.totalmem;
const withRam = async (fn) => {
  Object.defineProperty(os, "totalmem", { value: () => 32 * 1024 * 1024 * 1024, configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(os, "totalmem", { value: realTotal, configurable: true });
  }
};

// A fresh port for every test: a server left over from a previous test makes the
// manager reuse it as an external handle instead of spawning this test's own server.
beforeEach(async () => {
  await closeAllFakeServers();
});
afterAll(async () => {
  // The harness owns every fake server. A server still listening keeps the worker
  // alive, and vitest kills it.
  await closeAllFakeServers();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {}
});

// ── T1/T2: resolver ────────────────────────────────────────────────────────
describe("whisper host-share: model resolver", () => {
  it("T1: shared host copy wins (all instances → same path → one port)", () => {
    expect(resolveWhisperModel(fayModels)).toBe(sharedModel);
    expect(resolveWhisperModel(ericModels)).toBe(sharedModel);
  });
  it("T2: no shared copy → instance-local path, behavior unchanged", () => {
    fs.rmSync(sharedModels, { recursive: true, force: true });
    try {
      expect(resolveWhisperModel(fayModels)).toBe(fayModel);
      expect(resolveWhisperModel(ericModels)).toBe(ericModel);
    } finally {
      fs.mkdirSync(sharedModels, { recursive: true });
      fs.writeFileSync(sharedModel, "shared-model-bytes");
    }
  });
});

// ── T3/T4/T5: manager contract ─────────────────────────────────────────────
describe("whisper host-share: manager", () => {
  it("T3: second instance is a CLIENT — exactly ONE spawn, never kills", async () => {
    fs.rmSync(sharedModel + ".serving", { force: true });
    const killed = [];
    const m1 = fakeServerManager({ modelPath: sharedModel });
    const m2 = fakeServerManager({ modelPath: sharedModel, onKill: (h, w) => killed.push(w) });

    await withRam(async () => {
      const ok1 = await m1.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: sharedModel, threads: 8 });
      expect(ok1).toBe(true);
      const ok2 = await m2.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: sharedModel, threads: 8 });
      expect(ok2).toBe(true);
    });

    expect(m1._spawns()).toBe(1); // ONE owner spawn
    expect(m2._spawns()).toBe(0); // client spawns NOTHING
    const h2 = m2._lifecycle.handle;
    expect(h2?.external).toBe(true); // client mode
    expect(m2._kills()).toBe(0);
    expect(killed).toEqual([]);
    // cleanup: m1 owns the fake server
    await m1._lifecycle.stop("test_cleanup");
  });

  it("T4: client request vetoes owner idle-kill (idle counts from LAST client request)", async () => {
    const m1 = fakeServerManager({ modelPath: sharedModel });
    await withRam(async () => {
      await m1.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: sharedModel, threads: 8 });
    });
    const lc = m1._lifecycle;
    const act = sharedModel + ".activity";
    try {
      // simulate: owner idle for a long time…
      lc.lastWorkAt = Date.now() - 10 * 60 * 60 * 1000;
      // …but a CLIENT transcribed 5 minutes ago (fresh activity file)
      fs.writeFileSync(act, "");
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
      fs.utimesSync(act, fiveMinAgo, fiveMinAgo);

      // truthiness semantics: undefined = no shutdown (same as the original
      // evaluate contract — the key is it is NOT true)
      const v = lc.evaluate();
      expect(v.shouldShutdown).toBeFalsy(); // fresh client activity vetoes

      // and a STALE activity file (client quiet longer than idle limit) → kill
      const stale = new Date(Date.now() - 10 * 60 * 60 * 1000);
      fs.utimesSync(act, stale, stale);
      const v2 = lc.evaluate();
      expect(v2.shouldShutdown).toBe(true);
    } finally {
      await m1._lifecycle.stop("test_cleanup");
    }
  });

  it("T5: shared server dies → client returns null, then spawns its OWN (standalone intact)", async () => {
    fs.rmSync(sharedModel + ".serving", { force: true });
    const m1 = fakeServerManager({ modelPath: sharedModel });
    const m2 = fakeServerManager({ modelPath: sharedModel });
    await withRam(async () => {
      await m1.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: sharedModel, threads: 8 });
      await m2.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: sharedModel, threads: 8 });
    });
    expect(m2._lifecycle.handle.external).toBe(true);

    // the shared server DIES (owner's process gone — simulate by closing the
    // net server without telling m2 anything)
    await m1._lifecycle.handle._fakeClose();

    // client transcribe against a dead port → null + refused reclaim
    const tmpWav = path.join(tmp, "t5.wav");
    fs.writeFileSync(tmpWav, Buffer.from("RIFF-fake"));
    const out = await withRam(() => m2.transcribe({ wavPath: tmpWav, lang: "yue" }));
    expect(out).toBe(null);
    expect([STATES.STOPPED, STATES.FAILED, STATES.READY, STATES.STARTING]).toContain(m2._lifecycle.state);

    // single-instance behavior unchanged: next ensureReady spawns its OWN
    expect(m2._spawns()).toBe(0);
    const ok = await withRam(() =>
      m2.ensureReady({ whisperBin: "x", whisperDir: "x", modelPath: sharedModel, threads: 8 }),
    );
    expect(ok).toBe(true);
    expect(m2._spawns()).toBe(1);
    expect(m2._lifecycle.handle.external).toBe(undefined);
    await m2._lifecycle.stop("test_cleanup");
    await m1._lifecycle.stop("test_cleanup2");
  });
});

// ── ChildLifecycle activityProbe unit (the veto, in isolation) ─────────────
describe("child-lifecycle activityProbe", () => {
  it("probe fresh → no shutdown; probe throws → old semantics (never kills extra)", () => {
    let externalAt = 0;
    const lc = new ChildLifecycle({
      name: "t",
      spawn: async () => ({}),
      kill: () => {},
      limits: { idleShutdownMs: 1000, startTimeoutMs: 1000, stopTimeoutMs: 1000, unhealthyAfterMs: 1000 },
      activityProbe: () => externalAt,
    });
    // drive to READY
    return lc.start().then(() => {
      lc.lastWorkAt = Date.now() - 5000; // own idle exceeded (5s > 1s limit)
      externalAt = Date.now() - 100; // external client active 100ms ago
      let v = lc.evaluate();
      expect(v.shouldShutdown).toBeFalsy(); // undefined = no shutdown (truthiness contract)
      externalAt = Date.now() - 5000; // client also quiet
      v = lc.evaluate();
      expect(v.shouldShutdown).toBe(true);
      // throwing probe must never break evaluate
      const lc2 = new ChildLifecycle({
        name: "t2",
        spawn: async () => ({}),
        kill: () => {},
        limits: { idleShutdownMs: 1000, startTimeoutMs: 1000, stopTimeoutMs: 1000, unhealthyAfterMs: 1000 },
        activityProbe: () => {
          throw new Error("boom");
        },
      });
      return lc2.start().then(() => {
        lc2.lastWorkAt = Date.now() - 5000;
        const v2 = lc2.evaluate();
        expect(v2.shouldShutdown).toBe(true); // probe failure = old semantics
      });
    });
  });
});
