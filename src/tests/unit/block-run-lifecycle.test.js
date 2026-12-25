// [re-anchor 2026-12-23 blockrun-telemetry] block_run telemetry blind-spot fix touched tool-tables-tier.js —
// additive only (blockRun.execute now calls toolTelemetry.record; no existing behaviour changed).
// Pins re-verified green after the touch.
// [re-anchor 2026-12-22 usap] credential_lookup (USAP) touched tool-tables-tier.js —
// additive only (one new tool registration; the def itself now lives in tool-defs-core.js,
// so tool-defs-documents.js stays under its 650L anti-regrowth guard).
// No existing behaviour changed. Pins re-verified green after the touch.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-tables-tier.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-tables-tier.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { executeBlock } = require("../../tools/block-run");
const block = { actions: [{ tool: "read_file" }, { tool: "save_file" }], on_fail: "continue" };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe("R01 block lifecycle: bounded waits and turn-owned cancellation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  test("hung child reaches the existing block deadline; queued side effect never starts", async () => {
    const child = deferred();
    const exec = vi.fn(() => child.promise);
    let result;
    const work = executeBlock(block, exec).then((v) => {
      result = v;
    });
    await vi.advanceTimersByTimeAsync(300001);
    expect(result, "block must settle without waiting for the hung child").toBeDefined();
    expect(result.success).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.inFlight).toBe(true);
    expect(result.results.map((r) => r.status)).toEqual(["unknown", "skipped"]);
    expect(exec).toHaveBeenCalledTimes(1);
    child.resolve({ success: true });
    await flush();
    await work;
    expect(exec).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("pre-cancelled turn starts no tool, even with continue-on-failure", async () => {
    const controller = new AbortController();
    controller.abort();
    const exec = vi.fn(() => ({ success: true }));
    const result = await executeBlock(block, exec, null, { signal: controller.signal });
    expect(exec).not.toHaveBeenCalled();
    expect(result.aborted).toBe(true);
    expect(result.inFlight).toBe(false);
    expect(result.results.every((r) => r.status === "skipped")).toBe(true);
  });

  test("cancel pending child settles immediately; late rejection cannot launch another action", async () => {
    const controller = new AbortController();
    const child = deferred();
    const exec = vi.fn(() => child.promise);
    let result;
    const work = executeBlock(block, exec, null, { signal: controller.signal }).then((v) => {
      result = v;
    });
    await flush();
    controller.abort();
    await flush();
    expect(result).toBeDefined();
    expect(result.aborted).toBe(true);
    expect(result.inFlight).toBe(true);
    child.reject(new Error("late synthetic failure"));
    await work;
    await flush();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("cancel between children preserves completed result and skips remaining actions", async () => {
    const controller = new AbortController();
    const exec = vi.fn(() => ({ success: true }));
    const result = await executeBlock(block, exec, () => controller.abort(), { signal: controller.signal });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(result.results.map((r) => r.status)).toEqual(["ok", "skipped"]);
    expect(result.aborted).toBe(true);
    expect(result.inFlight).toBe(false);
  });

  test("happy path and error policy remain unchanged; listeners and timers released", async () => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const ok = await executeBlock(block, async () => ({ success: true }), null, { signal: controller.signal });
    expect(ok.success).toBe(true);
    expect(ok.results.map((r) => r.status)).toEqual(["ok", "ok"]);
    expect(add.mock.calls.length).toBe(remove.mock.calls.length);
    expect(vi.getTimerCount()).toBe(0);
    const exec = vi.fn(async () => {
      throw new Error("synthetic");
    });
    const stopped = await executeBlock({ ...block, on_fail: "stop" }, exec);
    expect(stopped.success).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
    const continued = await executeBlock(block, async () => ({ success: false, error: "synthetic" }));
    expect(continued.results.map((r) => r.status)).toEqual(["failed", "failed"]);
  });

  test("real child results permit a long block below its documented ceiling", async () => {
    const exec = vi.fn(() => new Promise((resolve) => setTimeout(() => resolve({ success: true }), 140000)));
    let result;
    const work = executeBlock(block, exec).then((v) => {
      result = v;
    });
    await vi.advanceTimersByTimeAsync(280000);
    await work;
    expect(result.success).toBe(true);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("dry run validates only and allocates no timer", async () => {
    const exec = vi.fn();
    const result = await executeBlock({ ...block, dry_run: true }, exec);
    expect(result.success).toBe(true);
    expect(exec).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("actual SDK block definition forwards per-call abort signal even if executor is reused", async () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/tools/tool-tables-tier.js"), "utf8");
    const start = source.indexOf("const blockRun =");
    const end = source.indexOf("\n};", start) + 3;
    expect(start).toBeGreaterThan(-1);
    const controller = new AbortController();
    controller.abort();
    const exec = vi.fn(async () => ({ success: true }));
    const ctx = {
      jsonSchema: (sc) => sc,
      BLOCK_WHITELIST: require("../../tools/block-run").WHITELIST,
      S: { _executor: { executeTool: exec } },
      logger: { debug() {}, info() {} },
      require: () => ({ executeBlock }),
    }; // AME Cycle 6: blockRun reads S._executor via tool-state live getter; [2026-10-27] ctx provides module-level BLOCK_WHITELIST (enum/desc are now generated from the single source)
    vm.runInNewContext(`${source.slice(start, end)}\nthis.blockRun = blockRun;`, ctx);
    const result = await ctx.blockRun.execute(block, { abortSignal: controller.signal });
    expect(exec).not.toHaveBeenCalled();
    expect(result.aborted).toBe(true);
  });
});

// ── [W7 2026-10-23] input normalization — Boss directive: block_run fully functional ──
describe("block_run input normalization (LLM arg-quirk repair)", () => {
  const { executeBlock } = require("../../tools/block-run");

  test("double-encoded block string → parsed and executed", async () => {
    const r = await executeBlock(
      JSON.stringify({ purpose: "t", actions: [{ tool: "read_file", args: { path: "/etc/hostname" } }] }),
      async (name, args) => ({ success: true, tool: name, args }),
    );
    expect(r.success).toBe(true);
    expect(r.results).toHaveLength(1);
  });

  test("action args as JSON string → repaired (the deepseek-era failure)", async () => {
    let seen;
    const r = await executeBlock(
      { purpose: "t", actions: [{ tool: "shell_exec", args: JSON.stringify({ command: "echo hi", reason: "test" }) }] },
      async (name, args) => {
        seen = args;
        return { success: true };
      },
    );
    expect(r.success).toBe(true);
    expect(seen.command).toBe("echo hi"); // parsed to a real object, not a string
  });

  test("tool name casing/whitespace → normalized (' Shell_Exec ' → shell_exec)", async () => {
    let seen;
    const r = await executeBlock(
      { purpose: "t", actions: [{ tool: " Shell_Exec ", args: { command: "echo x", reason: "t" } }] },
      async (name) => {
        seen = name;
        return { success: true };
      },
    );
    expect(r.success).toBe(true);
    expect(seen).toBe("shell_exec");
  });

  test("governance consults are whitelisted (browser_tab_arbitrate batches)", async () => {
    let seen;
    const r = await executeBlock(
      { purpose: "t", actions: [{ tool: "browser_tab_arbitrate", args: { url: "https://github.com/x" } }] },
      async (name) => {
        seen = name;
        return { success: true, decision: { action: "reuse-tab" } };
      },
    );
    expect(r.success).toBe(true);
    expect(seen).toBe("browser_tab_arbitrate");
  });

  test("garbage block string → clear error, no throw", async () => {
    const r = await executeBlock("not-json{{{", async () => ({ success: true }));
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/not valid JSON/);
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/runtime/sdk/tools/tool-tables-tier.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.
