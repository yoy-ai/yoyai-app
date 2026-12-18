"use strict";
/**
 * block-run shape-slip gate — 2026-12-05
 *
 * Recurring fleet failure: a PATH tool is handed a shell-command key
 * ({"tool":"read_file","args":{"command":"cat x"}}). That shape can never
 * succeed — path-args.js rejects it downstream after a wasted round-trip.
 * The entry gate must now reject it first AND teach the accepted keys.
 *
 * These cases pin the narrow slice only. Engine-contract behaviour for bare
 * actions is pinned by r14-block-run-contract / r14-f001 / block-run-lifecycle
 * and must stay untouched.
 */
const path = require("path");
const { executeBlock } = require(path.join(__dirname, "..", "..", "tools", "block-run.js"));

const okExec = (counter) => async () => {
  counter.n += 1;
  return { success: true };
};

describe("block-run shape-slip gate (2026-12-05)", () => {
  it("rejects a path tool handed a shell command, naming the accepted keys", async () => {
    const calls = { n: 0 };
    const r = await executeBlock({ actions: [{ tool: "read_file", args: { command: "cat x" } }] }, okExec(calls));
    expect(r.success).toBe(false);
    expect(r.results).toEqual([]);
    expect(r.summary).toMatch(/actions\[0\] \(read_file\) got "command"/);
    expect(r.summary).toMatch(/never runs commands/);
    expect(r.summary).toMatch(/path/);
    expect(r.summary).toMatch(/shell_exec/);
    expect(calls.n).toBe(0); // executor never ran — no wasted round-trip
  });

  it("stays silent when a path key is present (legit call, even with extra keys)", async () => {
    const calls = { n: 0 };
    const r = await executeBlock(
      { actions: [{ tool: "read_file", args: { path: "/tmp/x.md", command: "cat x" } }] },
      okExec(calls),
    );
    expect(r.success).toBe(true);
    expect(calls.n).toBe(1);
  });

  it("never touches non-path tools (shell_exec keeps its command)", async () => {
    const calls = { n: 0 };
    const r = await executeBlock({ actions: [{ tool: "shell_exec", args: { command: "echo hi" } }] }, okExec(calls));
    expect(r.success).toBe(true);
    expect(calls.n).toBe(1);
  });

  it("keeps bare tool-name actions working — engine contract unchanged", async () => {
    const calls = { n: 0 };
    const r = await executeBlock({ actions: [{ tool: "read_file" }] }, okExec(calls));
    expect(r.success).toBe(true);
    expect(calls.n).toBe(1);
  });

  it("covers every path tool in the gate", async () => {
    for (const tool of ["read_file", "read_file_chunk", "check_syntax", "edit_file"]) {
      const calls = { n: 0 };
      const r = await executeBlock({ actions: [{ tool, args: { cmd: "ls" } }] }, okExec(calls));
      expect(r.success).toBe(false);
      expect(calls.n).toBe(0);
    }
  });
});
