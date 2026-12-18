/**
 * A health probe must never be able to freeze the loop it measures.
 *
 * David, 2026-12-06: a provider call produced no log for 145 s while resource-guard went degraded and the turn died as
 * "user-stop". The probe used execFileSync("vm_stat") inside a 30-second poll — a synchronous child spawn in the
 * monitor. These tests pin the two properties that matter: the sync path does not spawn, and the value it returns is
 * still a usable memory reading.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);

function freshModule() {
  const p = path.join(ROOT, "src/chatroom/nerve-memory-family.js");
  delete require_.cache[require_.resolve(p)];
  return require_(p);
}

describe("_availableMemory never spawns synchronously", () => {
  let spawned;
  beforeEach(() => {
    spawned = [];
    // any synchronous spawn is a failure — record it instead of running the binary
    const real = require_("node:child_process");
    vi.spyOn(real, "execFileSync").mockImplementation((bin, ...rest) => {
      spawned.push(bin);
      return "";
    });
    vi.spyOn(real, "execFile").mockImplementation((bin, opts, cb) => {
      spawned.push(bin);
      if (typeof cb === "function")
        cb(null, "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.\nPages inactive: 50.\n");
      return { on() {}, kill() {} };
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("returns a sane reading", () => {
    const { _availableMemory } = freshModule();
    const m = _availableMemory();
    expect(m.total).toBeGreaterThan(0);
    expect(m.free).toBeGreaterThan(0);
    expect(m.freePct).toBeGreaterThan(0);
    expect(m.freePct).toBeLessThanOrEqual(1);
  });

  it("uses the async child, never execFileSync", () => {
    const { _availableMemory } = freshModule();
    _availableMemory();
    const cp = require_("node:child_process");
    expect(cp.execFileSync).not.toHaveBeenCalled();
  });

  it("a source-level check: the module does not import execFileSync", () => {
    const src = require_("node:fs").readFileSync(path.join(ROOT, "src/chatroom/nerve-memory-family.js"), "utf8");
    // strip comments first: the incident note names execFileSync on purpose, code must not call it
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/execFileSync/);
    expect(code).toMatch(/execFile\(/);
  });
});
