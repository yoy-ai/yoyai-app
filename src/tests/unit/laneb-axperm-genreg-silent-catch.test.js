/**
 * [LaneB 2026-11-09] Pin tests — ax-permission probe + generation-registry load (Bible §5).
 *
 * Pins two fail-open fixes against regression:
 *   1. ax-permission: osascript probe throwing → {granted:true} unchanged,
 *      counter probeFailed++, warn EXACTLY once per process.
 *   2. generation-registry: corrupt registry file → entries={} unchanged,
 *      counter loadFailed++, warn EXACTLY once per instance, registry still usable.
 *
 * Plus zero-visibility-tax pins: happy paths must not warn or count.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ax = await import(path.join(here, "../../tools/ax-permission.js"));
const { createGenerationRegistry } = await import(path.join(here, "../../tools/generation-registry.js"));

let warnSpy;
beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  ax.__laneBResetForTest();
});
afterEach(() => {
  warnSpy.mockRestore();
  ax.__setLaneBExecFileForTest(null);
});

// [2026-12-06] ax-permission.js:70 — `if (process.platform !== "darwin") return
// { granted: true, stale: false }` happens BEFORE the osascript probe, so the
// probe-fail counter and the denied-path can only be exercised on darwin. The
// fail-open pin itself is unchanged; it just cannot be observed off macOS.
describe.skipIf(process.platform !== "darwin")("ax-permission probe silent-catch (fail-open pin)", () => {
  it("probe throw → still {granted:true,stale:false}, counted + warn-once", async () => {
    ax.__setLaneBExecFileForTest(() => {
      throw new Error("spawn EAGAIN");
    });
    const r = await ax.checkAx();
    // fail-open semantics pinned — a broken probe must never block typing
    expect(r).toEqual({ granted: true, stale: false });
    expect(ax.__laneBCounters.probeFailed).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toMatch(/ax-permission.*spawn EAGAIN.*granted=true/);

    // second check is cache-served → no second warn, no second count
    const r2 = await ax.checkAx();
    expect(r2).toEqual({ granted: true, stale: false });
    expect(ax.__laneBCounters.probeFailed).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("happy path (real probe says denied) → no warn, no counter", async () => {
    ax.__setLaneBExecFileForTest((_f, _a, _o, cb) => cb(null, "false\n"));
    const r = await ax.checkAx();
    expect(r).toEqual({ granted: false, stale: false });
    expect(ax.__laneBCounters.probeFailed).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe("generation-registry load silent-catch (fail-open pin)", () => {
  function tmpDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "laneb-genreg-"));
  }

  it("corrupt registry file → entries={} unchanged, counted + warn-once, still usable", () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "generation-registry.json"), "{corrupt not json!!");
    const reg = createGenerationRegistry(dir);
    // fail-open semantics pinned — callers get a working empty registry
    expect(reg.all).toEqual({});
    expect(reg.__laneBCounters.loadFailed).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toMatch(/generation-registry.*starting empty/);

    // registry remains fully functional after the wipe
    const key = reg.markInFlight({ type: "img", prompt: "hello" });
    expect(reg.get(key).state).toBe("in-flight");

    // self-heal pin: the flush above overwrote the corrupt file with valid
    // JSON, so a new registry loads it clean — no second warn, no counter.
    const reg2 = createGenerationRegistry(dir);
    expect(reg2.__laneBCounters.loadFailed).toBe(0);
    expect(reg2.get(key)).toBeTruthy();
    expect(reg2.get(key).state).toBe("in-flight");
  });

  it("happy path (valid registry) → no warn, no counter, entries preserved", () => {
    const dir = tmpDir();
    const regA = createGenerationRegistry(dir);
    const key = regA.markInFlight({ type: "img", prompt: "persist me" });
    regA.markCompleted(key, { localPath: "/tmp/x.png" });

    const regB = createGenerationRegistry(dir);
    expect(regB.get(key)).toBeTruthy();
    expect(regB.get(key).state).toBe("completed");
    expect(regB.__laneBCounters.loadFailed).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
