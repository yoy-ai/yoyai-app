/**
 * block_run whitelist rejection must TEACH, not just reject.
 *
 * RED (2026-12-16): two-week HQ failure census (362 entries, 2026-12-01 →
 * 12-15) — block_run/tool-arg is the #1 category at 152 entries (42.0%).
 * Root cause: the Gate-1 rejection only dumped the whitelist:
 *   block_run: tool "X" is not whitelisted for blocks (allowed: …)
 * The model got no instruction on what to do next, so it retried the same
 * shape (or guessed) and burned round-trips.
 *
 * Contract: the rejection MUST name the tool AND say to call it DIRECTLY as
 * a top-level tool (not inside block_run).
 */
"use strict";

const fb = require("../../tools/block-run.js");

describe("block_run whitelist rejection teaches the next move", () => {
  test("non-whitelisted tool rejection says call it directly", async () => {
    const res = await fb.executeBlock({ actions: [{ tool: "web_search", args: { query: "x" } }] }, async () => ({
      success: true,
    }));
    expect(res.success).toBe(false);
    expect(res.summary).toMatch(/web_search/);
    expect(res.summary).toMatch(/DIRECTLY/);
    expect(res.summary).toMatch(/top-level tool/);
  });

  test("rejection still lists the block-eligible tools", async () => {
    const res = await fb.executeBlock({ actions: [{ tool: "email_send", args: {} }] }, async () => ({ success: true }));
    expect(res.success).toBe(false);
    expect(res.summary).toMatch(/Block-eligible tools only:/);
    expect(res.summary).toMatch(/shell_exec/);
  });

  test("whitelisted tools are unaffected (read_file still admitted)", async () => {
    expect(fb.WHITELIST.has("read_file")).toBe(true);
    expect(fb.WHITELIST.has("web_search")).toBe(false);
  });
});
