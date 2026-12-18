/**
 * MCP child teardown on quit — src/mcp/mcp-manager.js + src/main/shutdown-orchestrator.js
 *
 * Measured 2026-12-10 on isolated bed PID 97265 (ledger rows 1489 + ROUND 4):
 *   native App Menu Quit ran the whole before-quit handler to the end (.clean-exit
 *   rewritten, history saved) and then the process never exited. sample(1) showed the
 *   main thread idle in NSApplication run; what held it open were the two un-reaped
 *   MCP children (npm exec server-sequential-thinking, npm exec context7-mcp) plus
 *   3 listening sockets.
 *
 * Root cause (source, not inference): MCPManager has stopServer(serverId) only — it has
 * NO stopAll(). shutdown-orchestrator.js guards with `if (mcp && mcp.stopAll)`, so the
 * MCP branch is dead code and no MCP child is ever killed on quit.
 *
 * Contract pinned here (REAL MCPManager + REAL orchestrator, real child processes):
 *  M1 MCPManager exposes a stopAll function
 *  M2 stopAll() kills every running server child (real process, really dead)
 *  M3 stopAll() is safe with nothing running and idempotent
 *  M4 the shutdown orchestrator's quit path really kills the MCP children
 */

const path = require("path");
const os = require("os");
const fs = require("fs");
const { spawn } = require("child_process");

// Hermetic data dir: the orchestrator writes .clean-exit into getDataDir().
// Passing null there makes it fall back to the repo root (the first run of this
// test did exactly that), so every run gets its own tmp dir and removes it after.
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w1210b-"));
afterAll(() => {
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

const { MCPManager } = require(path.join(__dirname, "..", "..", "mcp", "mcp-manager"));
const { createShutdownOrchestrator } = require(path.join(__dirname, "..", "..", "main", "shutdown-orchestrator"));

// A child that is guaranteed to sit still until it is killed.
const SLEEP_CMD = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : process.execPath;
const SLEEP_ARGS =
  process.platform === "win32" ? ["/c", "ping -n 600 127.0.0.1 > NUL"] : ["-e", "setTimeout(()=>{}, 600000)"];

function liveChild() {
  const p = spawn(SLEEP_CMD, SLEEP_ARGS, { stdio: "ignore" });
  p.unref();
  return p;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function untilDead(pid, ms = 4000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (!alive(pid)) return resolve(Date.now() - t0);
      if (Date.now() - t0 > ms) return reject(new Error(`child ${pid} still alive after ${ms}ms`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

function managerWith(children) {
  const m = new MCPManager({ projectRoot: path.join(__dirname, "..", "..") });
  children.forEach((proc, i) => {
    m.servers.set(`probe-${i}`, { process: proc, tools: [], status: "running", config: {} });
  });
  return m;
}

// Every probe child is tracked here and SIGKILLed after each test, so a failing
// assertion can never leak a sleeper into the rest of the run.
const spawnedPids = [];

function tracked() {
  const child = liveChild();
  spawnedPids.push(child.pid);
  return child;
}

afterEach(() => {
  for (const pid of spawnedPids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  spawnedPids.length = 0;
});

describe("MCP child teardown on quit", () => {
  it("M1: MCPManager exposes a stopAll function", () => {
    const m = new MCPManager({ projectRoot: path.join(__dirname, "..", "..") });
    expect(typeof m.stopAll).toBe("function");
  });

  it("M2: stopAll() kills every running server child", async () => {
    const a = tracked();
    const b = tracked();
    expect(alive(a.pid) && alive(b.pid)).toBe(true);
    const m = managerWith([a, b]);
    const stopped = [];
    m.on("server-stopped", (d) => stopped.push(d.serverId));

    m.stopAll();

    await untilDead(a.pid);
    await untilDead(b.pid);
    expect(stopped.sort()).toEqual(["probe-0", "probe-1"]);
    expect(m.servers.get("probe-0").status).toBe("stopped");
    expect(m.servers.get("probe-1").process).toBeNull();
  });

  it("M3: stopAll() is safe with nothing running and idempotent", () => {
    const m = new MCPManager({ projectRoot: path.join(__dirname, "..", "..") });
    m.servers.set("idle", { process: null, tools: [], status: "stopped", config: {} });
    expect(() => m.stopAll()).not.toThrow();
    expect(() => m.stopAll()).not.toThrow();
  });

  it("M4: the shutdown orchestrator's quit path really kills the MCP children", async () => {
    const a = tracked();
    const b = tracked();
    const m = managerWith([a, b]);
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.map(String).join(" "));
    try {
      const app = {
        handlers: {},
        on(evt, fn) {
          this.handlers[evt] = fn;
        },
        quit() {},
      };
      const orch = createShutdownOrchestrator({
        app,
        getAw: () => ({ shutdownAudioWorkers() {} }),
        getMcpManager: () => m,
        getDataDir: () => tmpDataDir,
      });
      app.handlers["before-quit"]();
    } finally {
      console.warn = origWarn;
    }

    await untilDead(a.pid);
    await untilDead(b.pid);
    expect(warnings.filter((w) => /MCP/.test(w))).toEqual([]);
  });
});
