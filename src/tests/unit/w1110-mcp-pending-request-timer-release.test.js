/**
 * W1110 — MCP pending-request lifecycle: settle-once must release the watchdog.
 *
 * WHY THIS EXISTS
 * ---------------
 * `_sendRequest` arms a 12s/30s watchdog for every JSON-RPC call. The response
 * path only did `_pendingRequests.delete(id)` — it never called clearTimeout.
 * So a request ANSWERED IN 1ms still left a live, referenced timer for the rest
 * of its timeout window.
 *
 * Measured pre-fix (single answered request, 12000ms budget):
 *   RESOLVED at +1ms   →   PROCESS EXIT at +12002ms
 * i.e. the timer, not the work, decided how long the process lived. With MCP
 * tool calls being a hot path (one timer per call) this is a steady leak plus a
 * shutdown stall, and it is the exact `settle-once + clearTimeout` family the
 * W1109/W1110 sweep exists to remove.
 *
 * Second defect, same lifecycle: the child `exit`/`error` handlers marked the
 * server stopped but never settled in-flight requests. A dead child cannot
 * answer, so the caller burned its whole timeout before failing.
 *
 * HOW IT IS TESTED
 * ----------------
 * Real module source, real MCPManager class, real timers — nothing is stubbed
 * away except the two OS seams (spawn + fs) and the electron/logger imports.
 * The sandbox instruments setTimeout/clearTimeout so "the timer was released"
 * is an asserted fact, not a comment.
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { describe, expect, it, beforeEach } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src/mcp/mcp-manager.js");

/** Build a sandbox that loads the REAL mcp-manager.js with only OS seams faked. */
function loadManager() {
  const liveTimers = new Map(); // handle -> ms  (instruments the watchdog)
  const clearedTimers = [];
  const realSetTimeout = setTimeout;
  const realClearTimeout = clearTimeout;

  const spawned = [];
  function fakeSpawn() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      written: [],
      write(s) {
        child.stdin.written.push(s);
        return true;
      },
    };
    child.kill = () => {
      child.killed = true;
    };
    spawned.push(child);
    return child;
  }

  const fakeLogger = { info() {}, debug() {}, warn() {}, error() {} };
  const fakeFs = {
    existsSync: () => false,
    mkdirSync: () => {},
    readFileSync: () => {
      throw new Error("sandbox: no fs reads");
    },
    writeFileSync: () => {},
    copyFileSync: () => {},
  };

  const shim = (spec) => {
    switch (spec) {
      case "child_process":
        return { spawn: fakeSpawn, execSync: () => "/usr/bin:/bin" };
      case "http":
        return require("node:http");
      case "https":
        return require("node:https");
      case "fs":
        return fakeFs;
      case "path":
        return path;
      case "os":
        return require("node:os");
      // mcp-manager does `const EventEmitter = require("events")` and extends it
      // directly, so the shim must BE the constructor (not a wrapper object).
      case "events":
        return EventEmitter;
      case "../runtime/paths":
        return { getPath: () => "/tmp/yoy-w1110", getDataDir: () => "/tmp/yoy-w1110" };
      case "../runtime/logger.js":
        return fakeLogger;
      case "./mcp-mount":
        return {
          MountManager: class {
            constructor() {}
          },
        };
      // [2026-12-05] #4911 moved the child-env sanitiser into its own module; the sandbox shim must answer it
      // or the real manager cannot load (Cannot find module). Pass-through: env filtering is tested elsewhere.
      case "./mcp-child-env":
        return { sanitizeChildEnv: (env) => env };
      case "./jsdoc-schema-extractor":
        return { extractSchema: () => ({}) };
      case "./mcp-execution-methods":
        return { applyExecutionMethods: () => {} };
      // [row142] mcp-manager fs ops moved to the boundary-fs single owner
      case "../runtime/util/boundary-fs":
        return {
          exists: (p) => fakeFs.existsSync(p),
          read: (p, e) => fakeFs.readFileSync(p, e),
          mkdirp: (p) => fakeFs.mkdirSync(p, { recursive: true }),
          write: (p, d, e) => fakeFs.writeFileSync(p, d, e),
          copy: fakeFs.copyFileSync,
        };
      case "electron":
        return { app: { getPath: () => "/tmp" } };
      default:
        return require(spec);
    }
  };

  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: shim,
    process,
    console,
    Buffer,
    Promise,
    setImmediate,
    JSON,
    Error,
    setTimeout: (fn, ms) => {
      const h = realSetTimeout(fn, ms);
      liveTimers.set(h, ms);
      return h;
    },
    clearTimeout: (h) => {
      if (liveTimers.delete(h)) clearedTimers.push(h);
      realClearTimeout(h);
    },
  };
  sandbox.global = sandbox;
  sandbox.__filename = SRC;
  sandbox.__dirname = path.dirname(SRC);

  const code = fs.readFileSync(SRC, "utf8");
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: SRC });

  return { MCPManager: sandbox.module.exports.MCPManager, liveTimers, clearedTimers, spawned };
}

/** A server whose "process" is a live fake child we can drive by hand. */
function attachFakeServer(mgr) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {
    written: [],
    write(s) {
      child.stdin.written.push(s);
      return true;
    },
  };
  child.kill = () => {
    child.killed = true;
  };
  mgr.servers.set("probe", { id: "probe", status: "connected", tools: [], process: child, config: {} });
  return child;
}

describe("W1110 MCP pending-request timer release", () => {
  let env;
  beforeEach(() => {
    env = loadManager();
  });

  it("A — a resolved request releases its watchdog timer", () => {
    const { MCPManager, liveTimers, clearedTimers } = env;
    const mgr = new MCPManager({ projectRoot: "/tmp" });
    const child = attachFakeServer(mgr);

    let settled = false;
    const p = mgr._sendRequest("probe", { jsonrpc: "2.0", method: "tools/call" }, 12000);
    p.then(() => {
      settled = true;
    });

    // Timer armed, request id is in flight, nothing settled yet.
    expect(liveTimers.size).toBe(1);

    const id = JSON.parse(child.stdin.written[0]).id;
    mgr._handleMessage("probe", { id, result: { ok: true } });

    return p.then(() => {
      expect(settled).toBe(true);
      // THE PIN: the watchdog must be gone the moment the answer lands.
      expect(liveTimers.size, "watchdog timer still live after resolve — leak").toBe(0);
      expect(clearedTimers.length).toBe(1);
      expect(mgr._pendingRequests.size).toBe(0);
    });
  });

  it("B — an in-flight request fails fast when the child exits (no full timeout burn)", async () => {
    const { MCPManager, liveTimers, spawned } = env;
    const mgr = new MCPManager({ projectRoot: "/tmp" });
    mgr._saveServerConfigs = () => {};

    // Drive the REAL startServer() path so the module itself registers the
    // exit handler on the spawned child (the defect lived in that closure).
    mgr.servers.set("probe", {
      id: "probe",
      status: "lazy",
      tools: [],
      process: null,
      config: { command: "node", args: ["fake-server.js"] },
    });

    const inFlight = mgr.startServer("probe"); // arms initialize (12s budget) on the spawned child
    await new Promise((r) => setTimeout(r, 20));
    const child = spawned[spawned.length - 1];
    expect(child, "startServer never spawned").toBeTruthy();

    const t0 = Date.now();
    child.emit("exit", 1); // server dies with the handshake outstanding
    await expect(inFlight).rejects.toThrow(/exited before responding/i);
    const elapsed = Date.now() - t0;

    expect(elapsed, `dead child should fail the call in ~0ms, took ${elapsed}ms`).toBeLessThan(1000);
    expect(liveTimers.size, "watchdog leaked after child death").toBe(0);
    expect(mgr._pendingRequests.size).toBe(0);
  });

  it("C — timeout path still rejects, cleans the map and releases the timer (no regression)", async () => {
    const { MCPManager, liveTimers } = env;
    const mgr = new MCPManager({ projectRoot: "/tmp" });
    attachFakeServer(mgr);

    await expect(mgr._sendRequest("probe", { jsonrpc: "2.0", method: "x" }, 30)).rejects.toThrow(/timeout/i);
    expect(mgr._pendingRequests.size).toBe(0);
    expect(liveTimers.size, "timer must be released by its own fire path").toBe(0);
  });

  it("D — settle-once: a duplicate/late response cannot double-settle or throw", async () => {
    const { MCPManager } = env;
    const mgr = new MCPManager({ projectRoot: "/tmp" });
    const child = attachFakeServer(mgr);

    const p = mgr._sendRequest("probe", { jsonrpc: "2.0", method: "x" }, 12000);
    const id = JSON.parse(child.stdin.written[0]).id;
    mgr._handleMessage("probe", { id, result: { ok: 1 } });
    await p;

    // Second delivery of the same id: must be a silent no-op (was: resolve on a
    // settled promise + a second delete of an already-removed entry).
    expect(() => mgr._handleMessage("probe", { id, result: { ok: 2 } })).not.toThrow();
    expect(mgr._settle(id, "resolve", { ok: 3 })).toBe(false);
  });

  it("E — a write to a closed stdin rejects now instead of leaking until the timeout", async () => {
    const { MCPManager, liveTimers } = env;
    const mgr = new MCPManager({ projectRoot: "/tmp" });
    const child = attachFakeServer(mgr);
    child.stdin.write = () => {
      throw new Error("EPIPE: write after end");
    };

    await expect(mgr._sendRequest("probe", { jsonrpc: "2.0", method: "x" }, 30000)).rejects.toThrow(
      /MCP write failed \(probe\).*EPIPE/i,
    );
    expect(mgr._pendingRequests.size).toBe(0);
    expect(liveTimers.size, "watchdog leaked after failed write").toBe(0);
  });

  it("F — a request to a dead server rejects without arming any timer", async () => {
    const { MCPManager, liveTimers } = env;
    const mgr = new MCPManager({ projectRoot: "/tmp" });
    await expect(mgr._sendRequest("ghost", { jsonrpc: "2.0", method: "x" }, 12000)).rejects.toThrow(/not running/i);
    expect(liveTimers.size).toBe(0);
  });
});
