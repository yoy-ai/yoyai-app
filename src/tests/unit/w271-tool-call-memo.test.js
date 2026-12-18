"use strict";
/**
 * A repeated toolCallId inside one run must not execute the side effect twice. Errors must not be cached, or a retry
 * after a transient failure would be silently swallowed.
 */
const { createToolCallMemo, wrapToolsWithCallMemo } = require("../../runtime/util/tool-call-memo.js");

function makeTool(counter) {
  return {
    description: "demo",
    execute: async (input) => {
      counter.n += 1;
      return { ok: true, n: counter.n };
    },
  };
}

describe("tool-call memo", () => {
  test("the same toolCallId replays instead of executing twice", async () => {
    const counter = { n: 0 };
    const { tools, stats } = wrapToolsWithCallMemo({ t: makeTool(counter) }, { runId: "r1" });
    const a = await tools.t.execute({ x: 1 }, { toolCallId: "call-1" });
    const b = await tools.t.execute({ x: 1 }, { toolCallId: "call-1" });
    expect(counter.n).toBe(1);
    expect(b).toEqual(a);
    expect(stats.replayed).toBe(1);
  });

  test("a different id in the same run executes (a real second call is not affected)", async () => {
    const counter = { n: 0 };
    const { tools } = wrapToolsWithCallMemo({ t: makeTool(counter) }, { runId: "r1" });
    await tools.t.execute({}, { toolCallId: "call-1" });
    await tools.t.execute({}, { toolCallId: "call-2" });
    expect(counter.n).toBe(2);
  });

  test("no toolCallId means no dedupe (unchanged behaviour)", async () => {
    const counter = { n: 0 };
    const { tools } = wrapToolsWithCallMemo({ t: makeTool(counter) }, { runId: "r1" });
    await tools.t.execute({}, {});
    await tools.t.execute({}, {});
    expect(counter.n).toBe(2);
  });

  test("an error result is not cached, so a retry really retries", async () => {
    let calls = 0;
    const tool = {
      execute: async () => {
        calls += 1;
        return calls === 1 ? { error: "transient" } : { ok: true };
      },
    };
    const { tools } = wrapToolsWithCallMemo({ t: tool }, { runId: "r1" });
    const first = await tools.t.execute({}, { toolCallId: "c" });
    const second = await tools.t.execute({}, { toolCallId: "c" });
    expect(first.error).toBe("transient");
    expect(second.ok).toBe(true);
    expect(calls).toBe(2);
  });

  test("a thrown error propagates and is not cached", async () => {
    let calls = 0;
    const tool = {
      execute: async () => {
        calls += 1;
        if (calls === 1) throw new Error("boom");
        return { ok: true };
      },
    };
    const { tools } = wrapToolsWithCallMemo({ t: tool }, { runId: "r1" });
    await expect(tools.t.execute({}, { toolCallId: "c" })).rejects.toThrow("boom");
    await expect(tools.t.execute({}, { toolCallId: "c" })).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  test("the memo is bounded so a long run cannot grow without limit", () => {
    const memo = createToolCallMemo({ maxEntries: 3 });
    for (let i = 0; i < 10; i++) memo.remember(`k${i}`, i);
    expect(memo.size()).toBe(3);
    expect(memo.get("k9").hit).toBe(true);
    expect(memo.get("k0").hit).toBe(false);
  });

  test("disabled means the tools pass through untouched", async () => {
    const counter = { n: 0 };
    const tool = makeTool(counter);
    const { tools } = wrapToolsWithCallMemo({ t: tool }, { runId: "r1", enabled: false });
    expect(tools.t).toBe(tool);
  });
});
