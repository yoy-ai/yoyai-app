/**
 * [p27-u003 2026-11-06 Mac parity] _killPortOwner must resolve the port
 * owner per platform. The original Windows-only PowerShell call made the
 * squatter guard a silent no-op on macOS (ENOENT swallowed by the catch),
 * so a foreign full-medium server on :8931 was never killed there.
 */
import { describe, it, beforeEach, afterEach } from "vitest";
const assert = require("node:assert");
const cp = require("node:child_process");

const { WhisperServerManager } = require("../../runtime/whisper-server-manager");

const REAL_PLATFORM = process.platform;
const REAL_EXEC = cp.execSync;
const REAL_KILL = process.kill;

describe("p27-u003 _killPortOwner platform parity (unit)", () => {
  let mgr;
  let cmds;
  let kills;

  beforeEach(() => {
    mgr = new WhisperServerManager();
    mgr.child = null;
    cmds = [];
    kills = [];
    process.kill = (pid) => {
      kills.push(pid);
    };
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: REAL_PLATFORM, configurable: true });
    cp.execSync = REAL_EXEC;
    process.kill = REAL_KILL;
  });

  const fakeExec = (out) => (cmd) => {
    cmds.push(String(cmd));
    return Buffer.from(out);
  };

  it("win32: uses PowerShell Get-NetTCPConnection (unchanged path)", () => {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    cp.execSync = fakeExec("43384");
    mgr._killPortOwner();
    assert.strictEqual(cmds.length, 1, "one lookup call");
    assert.ok(cmds[0].includes("Get-NetTCPConnection"), "win path uses Get-NetTCPConnection");
    assert.deepStrictEqual(kills, [43384]);
    assert.strictEqual(mgr.lastError, "killed foreign server pid 43384");
  });

  it("darwin: falls back to lsof (was a silent ENOENT no-op before p27-u003)", () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    cp.execSync = fakeExec("501\n");
    mgr._killPortOwner();
    assert.strictEqual(cmds.length, 1, "one lookup call");
    assert.ok(cmds[0].startsWith("lsof"), "mac path uses lsof");
    assert.ok(!cmds[0].includes("powershell"), "no powershell on the mac path");
    assert.deepStrictEqual(kills, [501]);
    assert.strictEqual(mgr.lastError, "killed foreign server pid 501");
  });

  it("darwin: multiple listener PIDs are all killed (lsof lists one per line)", () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    cp.execSync = fakeExec("111\n222\n");
    mgr._killPortOwner();
    assert.deepStrictEqual(kills, [111, 222]);
  });

  it("darwin: ESRCH (already dead) is tolerated without failing the guard", () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    cp.execSync = fakeExec("999");
    process.kill = () => {
      const e = new Error("kill ESRCH");
      e.code = "ESRCH";
      throw e;
    };
    mgr._killPortOwner(); // must not throw
    assert.strictEqual(mgr.lastError, null);
  });

  it("[MISSION-B 2026-11-13] owned child is killed via the lifecycle (_killEngine), no port lookup, and external handles are never killed", async () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    let childKilled = 0;
    mgr._lifecycle.handle = { kill: () => (childKilled += 1), external: false };
    await mgr._killEngine(mgr._lifecycle.handle, "test");
    assert.strictEqual(childKilled, 1);
    assert.strictEqual(cmds.length, 0, "no exec when we own the child");
    let externalKilled = 0;
    await mgr._killEngine({ external: true, kill: () => (externalKilled += 1) }, "test");
    assert.strictEqual(externalKilled, 0, "never kill what we don't own (client contract)");
  });
});
