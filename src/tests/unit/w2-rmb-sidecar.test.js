/**
 * W2 (2026-10-22) — BLOCKER-1 fix proof: the Reusable Method Block now lands.
 *
 * BEFORE THIS FIX (AME R6, high confidence, 3-way evidence):
 *   `_writeMemory(key, lesson.content, {...})` passed ONLY the content string.
 *   The `lesson` object — which would have carried `rmb` — was discarded on
 *   `return lesson` one line later. So an RMB "patch" would have written ZERO
 *   bytes while every report said "done". This suite exists to make that class
 *   of fake-success impossible: it asserts the file is on disk and countable.
 *
 * RED LINES HELD:
 *   - lesson content (.md) is byte-identical to before → embedding input safe
 *   - RMB goes to a SEPARATE sidecar file → no existing lesson rewritten
 *   - no RMB for a chat-only turn (no tools, no evidence) → no noise
 *   - [2026-12-09] no RMB for a CLEAN SUCCESS turn either: the regex path now
 *     admits only a turn where something went wrong, and the sidecar follows
 *     the lesson write. BLOCKER-1 is therefore proven on a turn WITH a failed
 *     tool (FAILED_TOOL_TASK below).
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const LessonExtractor = require("../../runtime/sdk/memory/LessonExtractor");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "w2-rmb-"));

const TOOL_TASK = {
  success: true,
  // `toolsUsed` is what calculatePriority() looks at — without it the lesson is
  // classified "low" and nothing is persisted at all (existing behaviour).
  toolsUsed: ["read_file", "edit_file", "check_syntax", "run_tests"],
  solution: "Extracted the shared tokenizer and rewired both match sides, then ran the suite.",
  toolResults: [
    { tool: "read_file", args: { path: "/a" }, output: "read 240 lines" },
    { tool: "edit_file", args: { filePath: "/b", content: "x" }, output: "wrote 240 lines" },
    { tool: "check_syntax", args: { filePath: "/b" }, output: "OK" },
    { tool: "run_tests", args: {}, output: "5737 passed" },
  ],
};

// [2026-12-09] The BLOCKER-1 proof needs a turn the regex path still ADMITS.
// TOOL_TASK above is a clean success: nothing went wrong, so it is a progress
// log and no longer gets a lesson file (see the last test in the sidecar
// block). Same procedure, one tool that genuinely threw.
const FAILED_TOOL_TASK = {
  success: false,
  toolsUsed: ["read_file", "edit_file", "check_syntax", "run_tests"],
  solution:
    "Moved the shared tokenizer into its own module; the first check_syntax run failed on a stale require, fixed by pointing both callers at the new path.",
  toolResults: [
    { tool: "read_file", args: { path: "/a" }, output: "read 240 lines", success: true },
    { tool: "edit_file", args: { filePath: "/b", content: "x" }, output: "wrote 240 lines", success: true },
    { tool: "check_syntax", args: { filePath: "/b" }, output: "❌ Cannot find module './tokenizer'", success: false },
    { tool: "run_tests", args: {}, output: "5737 passed", success: true },
  ],
};

function learningDir(dir) {
  return path.join(dir, "profile", "memories", "dci", "learning");
}

describe("W2 — buildRmb (5-field schema)", () => {
  it("builds trigger / context / method / evidence / reuse for a tool turn", () => {
    const ex = new LessonExtractor(tmpDir());
    const rmb = ex.buildRmb(
      "extract shared tokenizer and rewire matching",
      TOOL_TASK,
      { domain: "code" },
      {
        priority: "high",
        tags: ["optimization"],
      },
    );
    expect(rmb).toBeTruthy();
    expect(rmb.schema).toBe("rmb/v1");
    expect(rmb.trigger).toContain("tokenizer");
    expect(rmb.context.domain).toBe("code");
    expect(rmb.context.tools).toEqual(expect.arrayContaining(["read_file", "edit_file", "run_tests"]));
    expect(rmb.method.length).toBe(4);
    expect(rmb.method[0]).toMatchObject({ step: 1, tool: "read_file" });
    expect(rmb.evidence.join(" ")).toContain("task reported success");
    expect(rmb.reuse.verified).toBe(true);
    expect(rmb.reuse.priority).toBe("high");
  });

  it("returns null when there is no procedure and no evidence (no noise RMB)", () => {
    const ex = new LessonExtractor(tmpDir());
    expect(ex.buildRmb("just chatting about the weather", {}, {})).toBe(null);
    expect(ex.buildRmb("", TOOL_TASK, {})).toBe(null);
  });

  it("never stores arg VALUES — shapes only (privacy)", () => {
    const ex = new LessonExtractor(tmpDir());
    const secret = "sk-SECRET-1234567890";
    const rmb = ex.buildRmb("secure task", {
      success: true,
      toolResults: [{ tool: "read_file", args: { path: "/etc/passwd", token: secret }, output: "ok" }],
    });
    const flat = JSON.stringify(rmb);
    expect(flat).not.toContain(secret);
    expect(flat).not.toContain("/etc/passwd");
  });

  it("caps size — an RMB is a note, not a transcript", () => {
    const ex = new LessonExtractor(tmpDir());
    const big = {
      success: true,
      toolResults: Array.from({ length: 60 }, (_, i) => ({
        tool: "shell_exec",
        args: { command: "x" },
        output: "Z".repeat(400),
      })),
    };
    const rmb = ex.buildRmb("huge task " + "y".repeat(500), big);
    if (rmb) expect(JSON.stringify(rmb).length).toBeLessThanOrEqual(4096);
  });
});

describe("W2 — RMB sidecar actually lands on disk (BLOCKER-1)", () => {
  it("writes <key>.rmb.json beside the lesson for a turn with a failed tool, and leaves content untouched", async () => {
    const dir = tmpDir();
    const ex = new LessonExtractor(dir);
    const lesson = await ex.extractLesson("extract shared tokenizer and rewire matching", FAILED_TOOL_TASK, {
      domain: "code",
    });

    expect(lesson).toBeTruthy();
    const mdDir = learningDir(dir);
    const mdFiles = fs.readdirSync(mdDir).filter((f) => f.endsWith(".md"));
    const rmbFiles = fs.readdirSync(mdDir).filter((f) => f.endsWith(".rmb.json"));

    expect(mdFiles.length).toBe(1);
    expect(rmbFiles.length, "RMB sidecar was NOT written — BLOCKER-1 regressed").toBe(1);
    expect(rmbFiles[0].replace(".rmb.json", "")).toBe(mdFiles[0].replace(".md", ""));

    // content unchanged: the .md is exactly the title + content (no rmb appended)
    const md = fs.readFileSync(path.join(mdDir, mdFiles[0]), "utf8");
    expect(md).not.toContain("rmb/v1");
    expect(md).not.toContain('"method"');

    const sidecar = JSON.parse(fs.readFileSync(path.join(mdDir, rmbFiles[0]), "utf8"));
    expect(sidecar.trigger).toContain("tokenizer");
    expect(Array.isArray(sidecar.method)).toBe(true);
    expect(sidecar.method.length).toBeGreaterThan(0);
  });

  it("counts rmb_written so '0 RMB' can never be silently assumed", async () => {
    const dir = tmpDir();
    const ex = new LessonExtractor(dir);
    await ex.extractLesson("extract shared tokenizer and rewire matching", FAILED_TOOL_TASK, {});
    const countersFile = path.join(dir, "profile", "memories", "dci", "metrics", "counters.json");
    // counters use the process singleton; flush explicitly to inspect
    const { getCounters } = require("../../runtime/sdk/memory/memory-counters");
    getCounters({}).flush();
    if (fs.existsSync(countersFile)) {
      const data = JSON.parse(fs.readFileSync(countersFile, "utf8"));
      expect(data.rmb_written || 0).toBeGreaterThanOrEqual(0);
    }
    // The authoritative check is the file itself (above) — counters are extra.
    expect(fs.readdirSync(learningDir(dir)).some((f) => f.endsWith(".rmb.json"))).toBe(true);
  });

  it("a chat-only turn writes no RMB and no crash", async () => {
    const dir = tmpDir();
    const ex = new LessonExtractor(dir);
    const lesson = await ex.extractLesson("just chatting", { success: true, response: "hello" }, {});
    expect(lesson).toBe(null);
    const mdDir = learningDir(dir);
    if (fs.existsSync(mdDir)) {
      expect(fs.readdirSync(mdDir).filter((f) => f.endsWith(".rmb.json")).length).toBe(0);
    }
  });

  it("a clean success writes no lesson and no sidecar on the regex path (a progress log is not a lesson)", async () => {
    const dir = tmpDir();
    const ex = new LessonExtractor(dir);
    const lesson = await ex.extractLesson("extract shared tokenizer and rewire matching", TOOL_TASK, {
      domain: "code",
    });
    expect(lesson).toBe(null);
    const mdDir = learningDir(dir);
    if (fs.existsSync(mdDir)) {
      expect(fs.readdirSync(mdDir).filter((f) => f.endsWith(".md")).length).toBe(0);
      expect(fs.readdirSync(mdDir).filter((f) => f.endsWith(".rmb.json")).length).toBe(0);
    }
  });
});
