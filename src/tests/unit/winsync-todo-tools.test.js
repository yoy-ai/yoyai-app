// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * [win-sync w1131a] Model-facing task list.
 *
 * The plan used to be narration — invisible once scrolled away, and impossible to correct. todo_write makes it an
 * artifact: the model states the steps, flips statuses as it goes, and the per-turn prompt carries the list back
 * so progress survives compaction.
 *
 * Invariants worth pinning: the list is bounded (a model that spams 200 rows has not planned), validation is
 * all-or-nothing (a half-written list is worse than none), and the prompt section is EMPTY when unused so the
 * cache prefix stays byte-stable.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const fam = require_(path.join(ROOT, "src/tool-handlers/executor-todo-family.js"));

// the family attaches to a ToolExecutor prototype; a bare {} is enough for these methods
let EX;
let DATA;
beforeEach(() => {
  DATA = mkdtempSync(path.join(os.tmpdir(), "yoy-todo-"));
  EX = { dataDir: DATA };
  fam.applyTodoFamily({ prototype: EX });
});
afterEach(() => {
  rmSync(DATA, { recursive: true, force: true });
});

describe("todo_write / todo_read round-trip", () => {
  it("writes, reads back, and counts", async () => {
    const w = await EX._todoWrite({
      todos: [
        { content: "read the log", status: "completed" },
        { content: "fix the parser", status: "in_progress", priority: "high" },
        { content: "add a test" },
      ],
    });
    expect(w.success).toBe(true);
    expect(w.counts).toMatchObject({ total: 3, completed: 1, inProgress: 1, pending: 1 });

    const r = await EX._todoRead();
    expect(r.success).toBe(true);
    expect(r.todos.map((t) => t.content)).toEqual(["read the log", "fix the parser", "add a test"]);
    expect(r.message).toContain("[x]");
  });

  it("an empty array clears the list", async () => {
    await EX._todoWrite({ todos: [{ content: "x" }] });
    const w = await EX._todoWrite({ todos: [] });
    expect(w.success).toBe(true);
    expect(w.counts.total).toBe(0);
  });

  it("refuses the whole list when one row is bad (all-or-nothing)", async () => {
    const w = await EX._todoWrite({ todos: [{ content: "ok" }, { content: "" }, { content: "x", status: "nope" }] });
    expect(w.success).toBe(false);
    // the family answers with one actionable message (plus the expected shape), not a raw array
    expect(w.error).toMatch(/Invalid task list/);
    expect(w.error).toMatch(/content is required/);
    expect(w.error).toMatch(/status must be one of/);
    expect(w.expected_shape).toBeTruthy();
    const r = await EX._todoRead();
    expect(r.todos).toHaveLength(0); // nothing was written
  });

  it("bounds the list (20 max)", () => {
    expect(fam.MAX_TODOS).toBe(20);
  });

  it("read on a fresh session is an honest empty, not an error", async () => {
    const r = await EX._todoRead();
    expect(r).toMatchObject({ success: true, todos: [] });
  });
});

describe("the per-turn prompt section", () => {
  it("is empty when unused — the cache prefix must stay byte-stable", async () => {
    expect(await EX.getTodoPromptSection()).toBe("");
  });

  it("renders the list with counts and the keep-it-current instruction", async () => {
    await EX._todoWrite({ todos: [{ content: "step one", status: "completed" }, { content: "step two" }] });
    const sec = await EX.getTodoPromptSection();
    expect(sec).toContain("## TASK LIST");
    expect(sec).toContain("[x] step one");
    expect(sec).toContain("1/2 done");
    expect(sec).toMatch(/Keep the list current with todo_write/);
  });
});

describe("wiring: declared, routed, and split as a dynamic heading", () => {
  const defs = readFileSync(path.join(ROOT, "src/tool-handlers/tool-definitions.js"), "utf8");
  const exec = readFileSync(path.join(ROOT, "src/tool-executor.js"), "utf8");
  const split = readFileSync(path.join(ROOT, "src/ai/prompt-cache-split.js"), "utf8");

  it("both tools are declared", () => {
    expect(defs).toMatch(/name: "todo_write"/);
    expect(defs).toMatch(/name: "todo_read"/);
  });

  it("both tools are routed to the family", () => {
    expect(exec).toMatch(/case "todo_write":/);
    expect(exec).toMatch(/case "todo_read":/);
    expect(exec).toMatch(/applyTodoFamily\(ToolExecutor\)/);
  });

  it("TASK LIST is a dynamic heading, so it cannot poison the cached prefix", () => {
    expect(split).toMatch(/"TASK LIST"/);
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-executor.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.

// [guard-drift re-anchor 2026-12-21] pinned source touched by the cache-split unify
// (_cutAtPerTurnTail now delegates to the shared DYNAMIC_HEADINGS scanner in
// src/ai/prompt-cache-split.js, so the internal static-prefix cut and the provider
// cache split agree on where the byte-stable head ends).
// No byte/geometry assertion in this file moved — verified green by running the suite.
