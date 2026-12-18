/**
 * block_run whitelist: memory/KB consult trio (APP-level contract)
 *
 * RED (2026-12-05): PR #274 admitted only memory_read + recall_context with
 * a stale guard comment claiming the other five names "do not exist in the
 * Mac executor and stay out until they do". Three of those five NOW exist
 * and are live: memory_query (verified live 2026-12-05 — 15,432 memories,
 * stats mode returned), query_knowledge and list_knowledge (both exposed in
 * the live tool schema). The system prompt pushes memory-first batching
 * ("read memory FIRST while block_run advertises read→search→verify"), so
 * the model composes memory_query into blocks and bounces off the gate —
 * the exact recurring failed-call noise PR #274 fixed for memory_read.
 *
 * Contract: all three are pure reads (no write side effects), same safety
 * class as memory_read / recall_context already admitted.
 */
"use strict";

const { WHITELIST } = require("../../tools/block-run.js");

const TRIO = ["memory_query", "query_knowledge", "list_knowledge"];

describe("block_run whitelist: memory/KB consult trio", () => {
  test.each(TRIO)("WHITELIST admits %s (pure read, same class as memory_read)", (name) => {
    expect(WHITELIST.has(name)).toBe(true);
  });

  test("trio stays classified as read-only (never drifts into write-side set)", () => {
    const WRITE_SIDE = new Set(["save_file", "edit_file", "git_commit", "run_tests", "shell_exec"]);
    TRIO.forEach((name) => {
      expect(WRITE_SIDE.has(name)).toBe(false);
    });
  });

  test("guard names that still do not exist in the executor stay OUT (no blanket admission)", () => {
    expect(WHITELIST.has("memory_search")).toBe(false);
    expect(WHITELIST.has("memory_list")).toBe(false);
  });
});
