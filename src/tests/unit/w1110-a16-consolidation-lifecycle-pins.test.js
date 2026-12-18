"use strict";
/**
 * w1110-a16-consolidation-lifecycle-pins.test.js
 *
 * Pins the W1110-A16 consolidation-scheduler lifecycle fix in src/init-subsystems.js.
 *
 * Background (why this lane existed): commit c81600463 / W1109-A3 already bound the
 * hourly consolidation interval and unref'd it, which is what the census audit checks.
 * But the handle was FUNCTION-LOCAL and the 5s warm-up timeout was DISCARDED outright,
 * so:
 *   A16-1  a second initMemorySystem() silently STACKED a second hourly poll — the
 *          first one kept running forever against the previous memorySystem.
 *   A16-2  no caller (shutdown / profile switch / test) could release either handle.
 *   A16-3  the 5s warm-up `setTimeout(...)` was never bound and never unref'd — a
 *          quit inside the first 5s was pinned by it, then consolidation ran after
 *          shutdown had already begun.
 *
 * Contract pinned here:
 *  1. literal — hourly poll is mirrored into a module-level ref (clearable).
 *  2. literal — replace-not-stack: clearInterval(previous) BEFORE arming the next.
 *  3. literal — the 5s warm-up is bound, settle-once (nulled on fire) and unref'd.
 *  4. literal — stopConsolidationScheduler is exported from the factory.
 *  5. census  — auditFile(init-subsystems.js) still reports ZERO timer-leak findings.
 *  6. behaviour — double init leaves exactly ONE live hourly poll (fail-first: two).
 *  7. behaviour — teardown releases both handles, returns the count, and is idempotent.
 *  8. behaviour — a fired warm-up is settle-once (teardown returns 1, not 2).
 *
 * Style: node:test-style brace extraction (as init-subsystems-timer-release-pins.test.js)
 * + a vm sandbox with fake timers, so we exercise the REAL source without pulling the
 * ONNX/DCI stack into the unit run.
 */

import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const PART = path.resolve(__dirname, "../../init-subsystems.js");
const src = fs.readFileSync(PART, "utf8");

// --- brace-match a top-level `function name(` / `async function name(` ---
function extractFunction(source, name) {
  const re = new RegExp(`(async\\s+)?function\\s+${name}\\s*\\(`);
  const m = re.exec(source);
  expect(m, `${name} not found in init-subsystems.js`).toBeTruthy();
  const open = source.indexOf("{", m.index + m[0].length - 1);
  let depth = 0;
  for (let j = open; j < source.length; j++) {
    if (source[j] === "{") depth++;
    else if (source[j] === "}") {
      depth--;
      if (depth === 0) return source.slice(m.index, j + 1);
    }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

function makeHarness() {
  const calls = {
    intervals: [], // armed interval handles
    timeouts: [], // armed timeout handles
    clearedIntervals: [],
    clearedTimeouts: [],
    unrefed: [],
    hourlyRuns: 0,
    startupRuns: 0,
    registryStarts: 0,
  };

  const mkHandle = (type, fn, ms) => {
    const h = {
      type,
      fn,
      ms,
      live: true,
      unref() {
        calls.unrefed.push(h);
        return h;
      },
    };
    return h;
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    // #1763 (9454c5e13) routed raw console calls in init-subsystems.js through
    // runtime/logger — the vm sandbox must stub it or extracted fns throw
    // ReferenceError: logger is not defined.
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    setInterval(fn, ms) {
      const h = mkHandle("interval", fn, ms);
      calls.intervals.push(h);
      return h;
    },
    clearInterval(h) {
      if (h) {
        h.live = false;
        calls.clearedIntervals.push(h);
      }
    },
    setTimeout(fn, ms) {
      const h = mkHandle("timeout", fn, ms);
      calls.timeouts.push(h);
      return h;
    },
    clearTimeout(h) {
      if (h) {
        h.live = false;
        calls.clearedTimeouts.push(h);
      }
    },
    require(name) {
      if (name === "./memory-dci-pure") {
        return {
          DCIPureMemory: class {
            constructor() {
              this.store = { setLegacyDir() {} };
              this.consolidation = {
                checkAndRun: () => {
                  calls.hourlyRuns++;
                  return Promise.resolve();
                },
                setGenerativeService() {},
              };
            }
            async initialize() {}
            async searchMemories() {
              return [];
            }
          },
        };
      }
      if (name === "./memory/local-embedder") {
        return { initialize: () => Promise.resolve() };
      }
      if (name === "./runtime/sdk/generative-service") return {};
      if (name === "./ai/registry-auto-updater") {
        return {
          startWeeklyRegistryUpdate: () => {
            calls.registryStarts++;
          },
        };
      }
      return {};
    },
    ctx: {
      DATA_DIR: "/tmp/w1110-a16",
      RESOURCE_TIER: "high",
      loadConfig: () => ({ apiKeys: [] }),
      getPath: () => "/tmp/w1110-a16/legacy",
      memorySystem: null,
    },
  };
  sandbox.global = sandbox;

  vm.createContext(sandbox);
  const script = [
    // module-level refs (mirrors the real module scope, kept out of the extracted fns)
    "let _consolidationTimerRef = null;",
    "let _consolidationStartupTimer = null;",
    "let deepTaskCapWatch = null;",
    // r179 declared amendment (debt row ::46 longfn): initMemorySystem is now a
    // thin orchestrator delegating to SIX module-level single-owner helpers.
    // ALL six must be extracted: the orchestrator calls them unconditionally, so
    // a missing one throws ReferenceError inside initMemorySystem's try/catch,
    // which swallows it and skips arming entirely (beat1743: 3 reds, 0 intervals).
    extractFunction(src, "_loadDciKeyConfig"),
    extractFunction(src, "_wireLegacyMemoryDir"),
    extractFunction(src, "_wireLocalEmbedder"),
    extractFunction(src, "_wireKnowledgeBaseSearch"),
    extractFunction(src, "_wireGenerativeService"),
    extractFunction(src, "_armConsolidationScheduler"),
    extractFunction(src, "initMemorySystem"),
    extractFunction(src, "stopConsolidationScheduler"),
    "__init = initMemorySystem; __stop = stopConsolidationScheduler;",
    "__state = () => ({ hourlyArmed: !!_consolidationTimerRef, startupArmed: !!_consolidationStartupTimer });",
  ].join("\n");
  vm.runInContext(script, sandbox);
  return { sandbox, calls };
}

const liveIntervals = (calls) => calls.intervals.filter((h) => h.live);
const liveTimeouts = (calls) => calls.timeouts.filter((h) => h.live);
const fire = (h) => h.fn();

describe("W1110-A16 consolidation scheduler lifecycle", () => {
  it("A16-1 literal: hourly poll is mirrored into a clearable module-level ref", () => {
    expect(src.includes("_consolidationTimerRef = _consolidationTimer;")).toBe(true);
    // the A3 pin must keep passing: the handle is still bound + unref-released
    expect(src.includes("const _consolidationTimer = setInterval(")).toBe(true);
    expect(src.includes('if (typeof _consolidationTimer.unref === "function") _consolidationTimer.unref();')).toBe(
      true,
    );
  });

  it("A16-2 literal: replace-not-stack clears the previous poll before arming", () => {
    const clearIdx = src.indexOf("if (_consolidationTimerRef) {");
    const armIdx = src.indexOf("const _consolidationTimer = setInterval(");
    expect(clearIdx).toBeGreaterThan(-1);
    expect(armIdx).toBeGreaterThan(clearIdx);
    expect(src.includes("clearInterval(_consolidationTimerRef);")).toBe(true);
  });

  it("A16-3 literal: 5s warm-up is bound, settle-once on fire, and unref-released", () => {
    expect(src.includes("_consolidationStartupTimer = setTimeout(() => {")).toBe(true);
    expect(src.includes("_consolidationStartupTimer = null; // settle-once")).toBe(true);
    expect(
      src.includes('if (_consolidationStartupTimer && typeof _consolidationStartupTimer.unref === "function")'),
    ).toBe(true);
  });

  it("A16-4 literal: teardown + state probe are exported from the factory", () => {
    expect(src.includes("function stopConsolidationScheduler()")).toBe(true);
    expect(src.includes("stopConsolidationScheduler,")).toBe(true);
    expect(src.includes("getConsolidationSchedulerState: () => ({")).toBe(true);
  });

  it("A16-5 census: auditFile(init-subsystems.js) still reports ZERO timer-leak findings", () => {
    const { auditFile } = require(path.resolve(__dirname, "../../../scripts/audit-interval-leaks.js"));
    const r = auditFile(PART, path.resolve(__dirname, "../.."));
    expect(r.parseError || null).toBe(null);
    expect((r.findings || []).length).toBe(0);
  });

  it("A16-6 behaviour: double init leaves exactly ONE live hourly poll", async () => {
    const { sandbox, calls } = makeHarness();
    await sandbox.__init();
    expect(liveIntervals(calls).length).toBe(1);
    expect(liveIntervals(calls)[0].ms).toBe(60 * 60 * 1000);
    const first = liveIntervals(calls)[0];

    await sandbox.__init(); // second arming — pre-fix this stacked a 2nd poll
    expect(liveIntervals(calls).length).toBe(1);
    expect(first.live).toBe(false);
    expect(calls.clearedIntervals).toContain(first);
    // both arms were unref'd (quit-safe), and the warm-up timeout too
    expect(calls.unrefed.length).toBe(4); // 2 warm-ups + 2 hourly polls
    expect(sandbox.__state().hourlyArmed).toBe(true);
  });

  it("A16-7 behaviour: teardown releases both handles, reports count, is idempotent", async () => {
    const { sandbox, calls } = makeHarness();
    await sandbox.__init();
    expect(liveIntervals(calls).length).toBe(1);
    expect(liveTimeouts(calls).length).toBe(1);

    expect(sandbox.__stop()).toBe(2); // hourly + warm-up
    expect(liveIntervals(calls).length).toBe(0);
    expect(liveTimeouts(calls).length).toBe(0);
    expect(sandbox.__stop()).toBe(0); // idempotent no-op
  });

  it("A16-8 behaviour: a fired warm-up is settle-once (teardown then returns 1)", async () => {
    const { sandbox, calls } = makeHarness();
    await sandbox.__init();
    const warmup = liveTimeouts(calls)[0];
    fire(warmup); // 5s elapsed
    await Promise.resolve(); // let checkAndRun() settle
    expect(calls.hourlyRuns).toBeGreaterThanOrEqual(1); // startup consolidation actually ran
    expect(calls.clearedTimeouts.length).toBe(0); // nothing to clear — handle already dead
    expect(sandbox.__stop()).toBe(1); // only the hourly poll remained
  });
});
