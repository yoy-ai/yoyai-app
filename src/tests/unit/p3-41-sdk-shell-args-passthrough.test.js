"use strict";
/**
 * P3-41 — SDK shell_exec manifest must not be a lossy proxy.
 *
 * Two-day fleet audit (2026-10-28): 153 shell_exec timeouts were the single
 * largest failure class across all five agents, and zero logged failures
 * carried a timeout value. Reason: this manifest's execute adapter rebuilt the
 * args object from `{ command, reason }`, so `timeout` — a parameter the
 * executor supports, clamps, and even advertises in its own error text
 * ("Correct shape: shell_exec { command: …, reason: …, timeout: 120 }") — never
 * reached the executor. It also dropped every other key, which is why rows on
 * this route are logged as `{}` while direct-executor rows keep `{path: "find …"}`
 * and let the P3-16 wrong-key recovery fire.
 *
 * Contract locked here:
 *   1. the manifest declares `timeout` (so a stripping validator cannot eat it)
 *   2. a caller-supplied timeout reaches execTool unchanged
 *   3. an omitted timeout stays omitted (the shape-based auto-sizing still owns it)
 *   4. a wrong-key command still reaches the executor (recovery depends on it)
 */

const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");
const toolState = require(path.join(ROOT, "src", "runtime", "sdk", "tool-state.js"));
const { shellExec } = require(path.join(ROOT, "src", "runtime", "sdk", "tool-defs-core.js"));

function capture() {
  const box = { calls: [] };
  toolState.setExecutor({
    executeTool: async (name, args) => {
      box.calls.push({ name, args });
      return { success: true };
    },
  });
  return box;
}

describe("P3-41 shell_exec manifest passes the caller's args through", () => {
  test("manifest declares timeout so a schema filter cannot drop it", () => {
    const props = shellExec.inputSchema.jsonSchema?.properties || shellExec.inputSchema.properties || {};
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["command", "reason", "timeout"]));
    expect(props.timeout.type).toBe("number");
    // required stays unchanged — timeout must remain optional
    const req = shellExec.inputSchema.jsonSchema?.required || shellExec.inputSchema.required || [];
    expect(req).toEqual(expect.arrayContaining(["command", "reason"]));
    expect(req).not.toContain("timeout");
  });

  test("explicit timeout reaches the executor", async () => {
    const box = capture();
    await shellExec.execute({ command: "npx vitest run", reason: "full suite", timeout: 420 });
    expect(box.calls).toHaveLength(1);
    expect(box.calls[0]).toEqual({
      name: "shell_exec",
      args: { command: "npx vitest run", reason: "full suite", timeout: 420 },
    });
  });

  test("omitted timeout stays omitted so shape auto-sizing keeps ownership", async () => {
    const box = capture();
    await shellExec.execute({ command: "ls -la /tmp", reason: "probe" });
    expect(box.calls[0].args).toEqual({ command: "ls -la /tmp", reason: "probe" });
    expect("timeout" in box.calls[0].args).toBe(false);
  });

  test("a command in the wrong key survives for P3-16 recovery", async () => {
    const box = capture();
    await shellExec.execute({ script: "find /tmp -name '*.log'", reason: "locate logs" });
    expect(box.calls[0].args.script).toBe("find /tmp -name '*.log'");
    // and the recovery helper really does recover it from that shape (`cmd` is
    // read directly by the arm, so recovery only has to cover the exotic keys)
    const { recoverCommand } = require(path.join(ROOT, "src", "runtime", "shell-args.js"));
    expect(recoverCommand(box.calls[0].args)).toEqual({
      command: "find /tmp -name '*.log'",
      fromKey: "script",
    });
  });

  test("missing args cannot throw (empty object still dispatches)", async () => {
    const box = capture();
    await shellExec.execute();
    expect(box.calls[0]).toEqual({ name: "shell_exec", args: {} });
  });
});
