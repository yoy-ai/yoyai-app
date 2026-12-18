/**
 * blockrun-plain-ux.test.js — [2026-12-13 Boss directive]
 *
 * "as always see block run failure that user don't understand ... very bad ux"
 *
 * Contract locked here: the block report is READ BY A HUMAN.
 *   - a failure line must be a complete, understandable sentence
 *   - internal model-facing jargon (CALL SHAPE / re-issue it / strategy) must
 *     never appear in the rendered summary, and must never be cut mid-word
 *   - the model-facing instruction in `error` is preserved (p3-83 contract)
 */
"use strict";
const path = require("path");
const { executeBlock } = require(path.join(__dirname, "..", "..", "tools", "block-run.js"));
const { decorateFailure } = require(path.join(__dirname, "..", "..", "runtime", "empty-args.js"));

const A = (tool, args = {}) => ({ tool, args });
const JARGON = /CALL SHAPE|re-issue it|re-issue the same call|change strategy|argument object/i;

describe("block_run failure UX — a human must understand the line", () => {
  test("empty args: decorateFailure adds a plain userNote, keeps the model note", () => {
    const r = decorateFailure({ success: false, error: "dirPath is required" }, {}, "search_code");
    expect(typeof r.userNote).toBe("string");
    expect(r.userNote.length).toBeGreaterThan(10);
    expect(r.userNote).not.toMatch(JARGON);
    // the model still learns what to do next (p3-83 contract preserved)
    expect(r.error).toMatch(/arguments arrived EMPTY/);
  });

  test("the rendered block summary shows the plain sentence, not the jargon", async () => {
    const exec = async () => decorateFailure({ success: false, error: "dirPath is required" }, {}, "search_code");
    const r = await executeBlock({ actions: [A("search_code")] }, exec);
    expect(r.success).toBe(false);
    expect(r.summary).toMatch(/BLOCK RESULT: 0\/1 actions OK/);
    expect(r.summary).not.toMatch(JARGON);
    expect(r.summary).toMatch(/nothing ran/);
    // the line must not be a mid-word truncation of an internal message
    expect(r.summary).not.toMatch(/Nothing ran and nothing was r$/m);
  });

  test("a genuine tool error keeps its own plain message", async () => {
    const exec = async () => ({ success: false, error: "ENOENT: no such file or directory" });
    const r = await executeBlock({ actions: [A("read_file", { path: "/nope" })] }, exec);
    expect(r.summary).toMatch(/ENOENT/);
    expect(r.summary).not.toMatch(JARGON);
  });

  test("the success path is untouched", async () => {
    const exec = async () => ({ success: true, content: "ok" });
    const r = await executeBlock({ actions: [A("read_file", { path: "/x" })] }, exec);
    expect(r.success).toBe(true);
    expect(r.summary).toMatch(/BLOCK RESULT: 1\/1 actions OK/);
  });
});
