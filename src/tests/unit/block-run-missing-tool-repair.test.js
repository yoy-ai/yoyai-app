"use strict";
/**
 * block-run missing-tool repair — 2026-12-19
 *
 * Recurring fleet failure (42% of one week's failures): an action arrives as
 * {"args":{...}} with NO tool key. Before this repair the whole block was
 * thrown away at the preflight gate and everything was re-run from scratch.
 * _repairActionInput now infers the tool from an unambiguous args signature.
 */
const path = require("path");
const { executeBlock } = require(path.join(__dirname, "..", "..", "tools", "block-run.js"));

const record = (seen) => async (tool, args) => {
  seen.push({ tool, args });
  return { success: true };
};

describe("block-run missing-tool repair (2026-12-19)", () => {
  it("infers shell_exec from args.command", async () => {
    const seen = [];
    const r = await executeBlock({ actions: [{ args: { command: "echo hi" } }] }, record(seen));
    expect(r.success).toBe(true);
    expect(seen.length).toBe(1);
    expect(seen[0].tool).toBe("shell_exec");
    expect(seen[0].args.command).toBe("echo hi");
  });

  it("infers read_file from args.path", async () => {
    const seen = [];
    const r = await executeBlock({ actions: [{ args: { path: "/tmp/x.txt" } }] }, record(seen));
    expect(r.success).toBe(true);
    expect(seen[0].tool).toBe("read_file");
  });

  it("still rejects an action with no tool and no known args signature", async () => {
    const seen = [];
    const r = await executeBlock({ actions: [{ args: { zzz: 1 } }] }, record(seen));
    expect(r.success).toBe(false);
    expect(seen.length).toBe(0);
    expect(r.summary).toMatch(/tool missing/);
  });
});
