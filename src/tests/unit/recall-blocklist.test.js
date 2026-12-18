import { test, expect } from "vitest";
// Regression: recall-side junk lesson blocklist (both injection paths)
// Locks: scheduled-task exec logs, daily-task records, crash-restart residue
// ("please continoue" family), bare "hi" shells never surface in RECENT LESSONS.
const fs = require("fs");
const path = require("path");
const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const vm = require("vm");

const SRC = path.join(REPO_ROOT, "src/runtime/sdk/context-prompt-family.js"); // [C40] _isJunkLessonFile moved to pack (byte-verbatim)
const src = fs.readFileSync(SRC, "utf8");

// Extract _isJunkLessonFile function body (from its comment header to closing brace at col 0)
const m = src.match(
  /\/\/ \[self-audit-2026 r3\] RECALL-SIDE[\s\S]*?(function _isJunkLessonFile\(name\) \{[\s\S]*?\n\})/,
);
if (!m) throw new Error("cannot extract _isJunkLessonFile helper — test cannot run");

// Sandbox with tokenizer stub
function run(names) {
  const sandbox = {
    require: (p) => ({ tokenize: (s) => String(s).split(/\s+/) }),
    module: { exports: {} },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(m[1], sandbox);
  return names.map((n) => sandbox._isJunkLessonFile(n));
}

test("A. junk filenames are blocked", () => {
  const [a1, a2, a3, a4, a5] = run([
    "2026-10-04-scheduled-task-fired-task-daily-at-9am-Brian-1791.md",
    "2026-10-05-scheduled-task-fired-x-Brian-1.md",
    "2026-10-03-please-contoinue-Brian-1791.md",
    "2026-10-02-please-contionue-David-1791.md",
    "hi-2026-10-01-1791234567890.md",
  ]);
  expect([a1, a2, a3, a4, a5]).toEqual([true, true, true, true, true]);
});

test("B. real lessons survive", () => {
  const [b1, b2, b3] = run([
    "2026-09-27-shell-child-path-heredoc-perm-fix-Brian.md",
    "2026-10-04-self-audit-Brian-round3.md",
    "2026-09-19-blocker-high-HugoDay-1789812396604.md",
  ]);
  expect([b1, b2, b3]).toEqual([false, false, false]);
});

// C. wiring — both collection paths route through the shared gated builder
// [R12-F002] the two former call sites were consolidated into ONE shared
// builder (_buildRecentLessonsBlock) that both paths call, so the gate now
// lives once inside it. Original intent preserved: junk is filtered on BOTH
// paths because they share the same gate.
// [C40] builder moved to pack (definition), call sites stay in context.js — count BOTH files
test("C. both injection paths call the gated builder", () => {
  const head = fs.readFileSync(path.join(REPO_ROOT, "src/runtime/sdk/context.js"), "utf8");
  const spb = fs.readFileSync(path.join(REPO_ROOT, "src/runtime/sdk/system-prompt-builder.js"), "utf8"); // [C265 P2] fast-path call site stays in SPB
  const ddc = fs.readFileSync(path.join(REPO_ROOT, "src/runtime/sdk/data-dir-context-block.js"), "utf8"); // [C445] full-path call site moved here
  const gated = (src.match(/_isJunkLessonFile\(f\)/g) || []).length;
  const builderCalls = ((src + "\n" + head + "\n" + spb + "\n" + ddc).match(/_buildRecentLessonsBlock\(/g) || [])
    .length;
  expect(gated).toBeGreaterThanOrEqual(1);
  expect(builderCalls).toBeGreaterThanOrEqual(3);
});
