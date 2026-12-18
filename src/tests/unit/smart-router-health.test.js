import { describe, it, expect, afterAll } from "vitest";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import path from "path";
import os from "os";
import fs from "fs";
const require = createRequire(import.meta.url);

// [P6-SMART-ROUTER-HEALTH] Resolve the repo root from THIS file, not
// process.cwd(). With ROOT = process.cwd() every require below is
// CWD-relative, so the whole suite ENOENTs whenever vitest is invoked from a
// subdirectory or a different package root.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

// [P6-SMART-ROUTER-HEALTH] os.tmpdir()+mkdtemp() instead of the POSIX literal
// "/tmp/p1-unit-dir". On Windows a leading-slash path is DRIVE-RELATIVE, so it
// resolved to C:\tmp\p1-unit-dir and APIHealthMonitor._persist() would mkdir -p
// and write real state outside the test sandbox, permanently.
const _tmpDirs = [];
function mkDataDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "p1-unit-"));
  _tmpDirs.push(d);
  return d;
}
afterAll(() => {
  const skipped = [];
  for (const d of _tmpDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (e) {
      skipped.push(`${path.basename(d)}:${e.code || e.message}`);
    }
  }
  // Bounded log: one summary line, at most 3 names. A leaked sandbox must be
  // visible instead of silently swallowed, but cleanup must never become an
  // unbounded log source (one line per temp dir would be exactly that).
  if (skipped.length) {
    console.warn(
      `[smart-router-health] tmp cleanup skipped ${skipped.length}/${_tmpDirs.length}: ${skipped.slice(0, 3).join(", ")}`,
    );
  }
});
const { SmartRouter } = require(ROOT + "/src/chatroom/smart-router.js");
const hmMod = require(ROOT + "/src/runtime/sdk/api-health-monitor.js");
const APIHealthMonitor = hmMod.APIHealthMonitor || hmMod;

const keys = [
  { provider: "zai-coding", key: "aaaa1111bbbb2222cccc" },
  { provider: "zai-coding", key: "dddd3333eeee4444ffff" },
  { provider: "deepseek", key: "gggg5555hhhh6666iiii" },
];
const routing = {
  priorityList: ["zai-coding:0", "zai-coding:1", "deepseek:2"],
  autoFailover: true,
};

describe("SmartRouter x APIHealthMonitor (P1 circuit-breaker unification)", () => {
  it("leaves routing untouched when no monitor is injected", () => {
    const r = new SmartRouter();
    const res = r.resolve(keys, routing);
    expect(res.orderedKeys[0].key).toBe(keys[0].key);
    expect(res.reason).not.toContain("health");
  });

  it("sinks a cooling key to the end of the order", () => {
    const r = new SmartRouter();
    r.setHealthMonitor({ isCoolingDown: (k) => k.key === keys[0].key });
    const res = r.resolve(keys, routing);
    expect(res.orderedKeys[0].key).toBe(keys[1].key);
    expect(res.orderedKeys[2].key).toBe(keys[0].key);
    expect(res.orderedKeys).toHaveLength(3);
    expect(res.reason).toContain("+health");
  });

  it("does not reorder when every key is cooling (graceful degradation)", () => {
    const r = new SmartRouter();
    r.setHealthMonitor({ isCoolingDown: () => true });
    const res = r.resolve(keys, routing);
    expect(res.orderedKeys[0].key).toBe(keys[0].key);
    expect(res.reason).not.toContain("+health");
  });

  it("never breaks routing if the monitor throws", () => {
    const r = new SmartRouter();
    r.setHealthMonitor({
      isCoolingDown: () => {
        throw new Error("boom");
      },
    });
    const res = r.resolve(keys, routing);
    expect(res.orderedKeys).toHaveLength(3);
    expect(res.orderedKeys[0].key).toBe(keys[0].key);
  });

  it("reports cooling only for DEAD/HALF_OPEN with an active cooldown", () => {
    const mon = new APIHealthMonitor({ dataDir: mkDataDir(), apiKeys: keys });
    const id0 = mon._keyId(keys[0]);

    mon._state.set(id0, { status: "dead", cooldownUntil: Date.now() + 60000 });
    expect(mon.isCoolingDown(keys[0])).toBe(true);

    mon._state.set(id0, { status: "dead", cooldownUntil: Date.now() - 1000 });
    expect(mon.isCoolingDown(keys[0])).toBe(false);

    mon._state.set(id0, { status: "healthy" });
    expect(mon.isCoolingDown(keys[0])).toBe(false);

    mon._state.set(id0, { status: "half_open", cooldownUntil: Date.now() + 60000 });
    expect(mon.isCoolingDown(keys[0])).toBe(true);

    expect(mon.isCoolingDown({ provider: "zzz", key: "nope" })).toBe(false);
    expect(mon.isCoolingDown(null)).toBe(false);
  });

  it("routes off a genuinely dead key and back once recovered", () => {
    const mon = new APIHealthMonitor({ dataDir: mkDataDir(), apiKeys: keys });
    const id0 = mon._keyId(keys[0]);
    const r = new SmartRouter();
    r.setHealthMonitor(mon);

    mon._state.set(id0, { status: "dead", cooldownUntil: Date.now() + 60000 });
    expect(r.resolve(keys, routing).orderedKeys[0].key).toBe(keys[1].key);

    mon._state.set(id0, { status: "healthy" });
    expect(r.resolve(keys, routing).orderedKeys[0].key).toBe(keys[0].key);
  });
});
