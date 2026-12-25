/**
 * R12-F002 — RECENT LESSONS cache-hit / full-path parity regression.
 *
 * Invariant (context.js P1-B): a cache-HIT turn must be content-identical to
 * the cache-MISS that populated the cache. Before R12-F002 the two paths used
 * two different lesson algorithms (fast: mtime top-5 raw filenames; full:
 * relevance + quality filter + dedup + first-line hints), so the same turn
 * showed different lessons depending on cache state.
 *
 * Non-polluting: YOY_DCI_LEARNING_DIR points the resolver at a throwaway dir,
 * so the global shared learning hub is never read or written (R12-F003).
 */
const fs = require("fs");
const path = require("path");
const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const os = require("os");

const SRC = REPO_ROOT;

function freshEnv() {
  process.env.YOY_DCI_LEARNING_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "r12f002-lessons-"));
}

function buildTwice() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "r12f002-data-"));
  const { getDciLearningDir } = require(path.join(SRC, "src/runtime/paths.js"));
  const ctx = require(path.join(SRC, "src/runtime/sdk/context.js"));
  const lessonDir = getDciLearningDir(dataDir);
  fs.mkdirSync(lessonDir, { recursive: true });
  // 4 long lessons (pass the >=200 quality filter) + 3 short ones (<200).
  for (let i = 0; i < 4; i++) {
    fs.writeFileSync(
      path.join(lessonDir, `lesson_deploy_${i}.md`),
      `# lesson_deploy_${i}\nTask: deploy broke\nSolution: cache key collision ${i} ` + "x".repeat(220) + "\n",
    );
  }
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(lessonDir, `lesson_tiny_${i}.md`), `# lesson_tiny_${i}\nshort\n`);
  }
  const config = { personality: { userCallMe: "Boss" }, userProfile: {}, security: { lockedMode: false } };
  const memorySystem = { eventBus: { epoch: 7 }, activeWorkingMemory: {} };
  const build = () =>
    ctx.buildSystemPrompt(
      config,
      dataDir,
      "zai-coding",
      "glm-5.2",
      memorySystem,
      null,
      null,
      "full",
      "how is the deploy pipeline going",
      null,
      false,
      null,
      null,
    );
  const miss = build(); // full path
  const hit = build(); // same key -> fast path
  const section = (t, name) => {
    const i = t.indexOf("## " + name);
    if (i < 0) return "<<ABSENT>>";
    const j = t.indexOf("\n## ", i + 3);
    return (j < 0 ? t.slice(i) : t.slice(i, j)).trim();
  };
  return { miss: section(miss, "RECENT LESSONS"), hit: section(hit, "RECENT LESSONS") };
}

describe("R12-F002 — RECENT LESSONS cache parity", () => {
  beforeEach(() => freshEnv());

  it("cache-hit block is identical to the full-path block", () => {
    const { miss, hit } = buildTwice();
    expect(miss).not.toBe("<<ABSENT>>");
    expect(hit).toBe(miss);
  });

  it("quality filter applies on BOTH paths (short lessons never surface)", () => {
    const { miss, hit } = buildTwice();
    expect(miss).not.toMatch(/lesson_tiny_/);
    expect(hit).not.toMatch(/lesson_tiny_/);
  });

  it("Full-details path points at a real lesson filename, not a bare placeholder", () => {
    const { miss } = buildTwice();
    expect(miss).toMatch(/Full details: read_file\("[^"]+lesson_[^"]+\.md"\)/);
  });

  // ── source guard: the shared builder must stay wired in BOTH paths ──
  it("both paths call the shared _buildRecentLessonsBlock", () => {
    const head = fs.readFileSync(path.join(SRC, "src/runtime/sdk/context.js"), "utf8");
    const pack = fs.readFileSync(path.join(SRC, "src/runtime/sdk/context-prompt-family.js"), "utf8"); // [C40] builder moved to pack
    // [b18 re-pin 2026-11-10] pack touched by laneb-sdk-tail2 (70a0d0c97): lesson-scan
    // visibility counters + warn-once INSIDE _buildRecentLessonsBlock; additive only,
    // call-site count invariant below unchanged (deliberate re-anchor, guard-drift).
    // [re-pin 2026-12-18, port of window #1109] pack touched again: the lesson scan and the per-file read moved
    // into ./recent-lessons-index.js (one read per lesson file, not one per turn; prewarmRecentLessons added).
    // Call-site count invariant below unchanged, and the cache-hit / full-path parity cases above still hold on
    // the indexed builder (w1208 pins the block byte-for-byte against the pre-index algorithm).
    const spb = fs.readFileSync(path.join(SRC, "src/runtime/sdk/system-prompt-builder.js"), "utf8"); // [C265 P2] fast-path call site stays in SPB
    const ddc = fs.readFileSync(path.join(SRC, "src/runtime/sdk/data-dir-context-block.js"), "utf8"); // [C445] full-path call site moved here
    const calls = (head + "\n" + pack + "\n" + spb + "\n" + ddc).match(/_buildRecentLessonsBlock\(/g) || [];
    // 1 definition (C40 pack) + 2 call sites (fast path C265 SPB + full path C445 DDC)
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });
});

describe("R12-F003 — learning-dir isolation escape hatch", () => {
  it("YOY_DCI_LEARNING_DIR overrides the shared hub", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "r12f003-"));
    process.env.YOY_DCI_LEARNING_DIR = tmp;
    const { getDciLearningDir } = require(path.join(SRC, "src/runtime/paths.js"));
    expect(getDciLearningDir("/some/dataDir")).toBe(tmp);
  });
});

// [2026-12-18, port of window c7b835781 (#666 - the lesson-dedupe part only) and its re-anchor 3d271cd67]
// THE OTHER HALF OF THE LESSON PACK: the dedupe key. It was `hint.slice(0, 40)`, so every lesson whose
// first line is a generic placeholder ("failure: error (high)", "note", ...) shared ONE key and
// hundreds of distinct lessons collapsed into a single line: the RECENT LESSONS block looked empty.
// A hint that carries no signal is now keyed per file; a specific hint keeps the 40-char prefix key.
// This tree keeps its R12-F002b shape - the key lives in the select helper, not inline in the builder -
// so the window guard's text pins are kept AND the behaviour is driven through the real block builder.
describe("R12-F002b — generic-hint dedupe fallback", () => {
  const cpf = require(path.join(SRC, "src/runtime/sdk/context-prompt-family.js"));
  const lessonsIndex = require(path.join(SRC, "src/runtime/sdk/recent-lessons-index.js"));

  /** A throwaway learning dir holding `n` long lessons (>= 200 chars: past the quality filter) under `title`. */
  function lessonsUnderTitle(title, n) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r12f002b-lessons-"));
    process.env.YOY_DCI_LEARNING_DIR = dir;
    for (let i = 0; i < n; i++) {
      fs.writeFileSync(
        path.join(dir, `lesson_case_${i}.md`),
        `# ${title}\nTask: investigate case ${i}\nSolution: the fix that worked for case ${i} ` +
          "z".repeat(220) +
          "\n",
      );
    }
    return fs.mkdtempSync(path.join(os.tmpdir(), "r12f002b-data-")); // a dataDir with no memories dir
  }
  const hintLines = (block) => block.split("\n").filter((l) => l.startsWith("- "));

  beforeEach(() => {
    lessonsIndex.resetAll();
  });

  it("the window guard, kept: generic hints are keyed per-file, not by a shared placeholder prefix", () => {
    const pack = fs.readFileSync(path.join(SRC, "src/runtime/sdk/context-prompt-family.js"), "utf8");
    // [2026-12-24] re-anchored for the ReDoS fix (same rule, linear impl): the generic test
    // now reads a pre-trimmed local because the nested-quantifier /^(?:#+\s*)?(words)\b/i
    // was replaced by a linear #-strip. Contract kept: short OR generic-worded hint => per-file key.
    expect(pack).toMatch(/const _hintTrim = s\.hint\.trim\(\);/);
    expect(pack).toMatch(/const _generic =\s*_hintTrim\.length < 20/);
    // generic-word prefix clause must stay wired
    expect(pack).toMatch(/\(\?:failure\|error\|lesson\|task\|note\)/);
    expect(pack).toMatch(/key = _generic \? `file:/);
    // the non-generic path must keep the original 40-char prefix behaviour
    expect(pack).toMatch(/s\.hint\.slice\(0, 40\)\.toLowerCase\(\)/);
  });

  it("six distinct lessons under one placeholder title are no longer collapsed into a single line", () => {
    const dataDir = lessonsUnderTitle("failure: error (high)", 6);
    const block = cpf._buildRecentLessonsBlock(dataDir, "how is the deploy pipeline going");
    // before the port every hint shared the key "failure: error (high)" and ONE survived the dedupe
    expect(hintLines(block)).toHaveLength(5); // the block's own cap - each lesson keeps a representative
    expect(block).toContain("## RECENT LESSONS");
    expect(hintLines(block).every((l) => l === "- failure: error (high)")).toBe(true);
  });

  it("a short title is no signal too: keyed per file", () => {
    const dataDir = lessonsUnderTitle("note", 6);
    expect(hintLines(cpf._buildRecentLessonsBlock(dataDir, "anything at all"))).toHaveLength(5);
  });

  it("a specific hint keeps the 40-char prefix dedupe: six lessons under one long title still collapse to one", () => {
    const dataDir = lessonsUnderTitle("Deploy broke: cache key collision on the release lane", 6);
    expect(hintLines(cpf._buildRecentLessonsBlock(dataDir, "how is the deploy pipeline going"))).toHaveLength(1);
  });

  it("control: lessons whose specific hints differ inside the first 40 chars were never collapsed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r12f002b-lessons-"));
    process.env.YOY_DCI_LEARNING_DIR = dir;
    for (let i = 0; i < 6; i++) {
      fs.writeFileSync(
        path.join(dir, `lesson_case_${i}.md`),
        `# Deploy case ${i}: cache key collision on the release lane\nSolution: the fix that worked for case ${i} ` +
          "z".repeat(220) +
          "\n",
      );
    }
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "r12f002b-data-"));
    expect(hintLines(cpf._buildRecentLessonsBlock(dataDir, "how is the deploy pipeline going"))).toHaveLength(5);
  });
});

// [guard-drift re-anchor 2026-12-21] pinned source src/runtime/sdk/system-prompt-builder.js touched by the setup-context block wire-in;
// no assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-21] pinned source touched by the cache-split unify
// (_cutAtPerTurnTail now delegates to the shared DYNAMIC_HEADINGS scanner in
// src/ai/prompt-cache-split.js, so the internal static-prefix cut and the provider
// cache split agree on where the byte-stable head ends).
// No byte/geometry assertion in this file moved — verified green by running the suite.

// [guard-drift re-anchor 2026-12-21] pinned source src/runtime/sdk/context-prompt-family.js touched by the
// daily-log TAIL fix (_dailySections keeps the most recent chars instead of the head + trim notice);
// no lesson-parity assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-23] pinned source src/runtime/sdk/context-prompt-family.js touched by the
// CHATROOM-FIRST hard rule upgrade (push / RE-PUSH on revision / HTML-output clauses);
// no lesson-parity assertion in this file moved — verified green by running the suite.
