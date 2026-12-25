// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * [P3-9 2026-10-27 fleet audit] `~` is not expanded by Node.
 *
 * Fleet evidence (3×/6h, Brian):
 *   edit_file failed: ENOENT: no such file or directory, open
 *   '/Users/x/YOY/source/~/YOY/source/.skills-trust.json'
 *
 * path.resolve("~/a") joins the literal segment "~" onto cwd, so any tool that
 * resolved a `~` path silently targeted a nested directory that cannot exist.
 * save_file carried its own local expansion — which is exactly why the sibling
 * tools (edit_file, git_*, run_tests, …) kept the bug for so long.
 */
const os = require("os");
const path = require("path");

const { expandTildeArgs } = require("../../runtime/path-args.js");
const TE_SRC = require("fs").readFileSync(require.resolve("../../tool-executor.js"), "utf8");

const ex = { _expandTildeArgs: expandTildeArgs };

test("expands `~/…` on every documented path key", () => {
  const ex = { _expandTildeArgs: expandTildeArgs };
  const out = ex._expandTildeArgs({ filePath: "~/YOY/source/x.js", path: "~/a", dirPath: "~/b/c" });
  expect(out.filePath).toBe(path.join(os.homedir(), "YOY/source/x.js"));
  expect(out.path).toBe(path.join(os.homedir(), "a"));
  expect(out.dirPath).toBe(path.join(os.homedir(), "b/c"));
});

test("bare `~` becomes the home directory", () => {
  const ex = { _expandTildeArgs: expandTildeArgs };
  expect(ex._expandTildeArgs({ path: "~" }).path).toBe(os.homedir());
});

test("non-path args and absolute paths are untouched (identity, no clone churn)", () => {
  const ex = { _expandTildeArgs: expandTildeArgs };
  const args = { content: "~hello", path: "/tmp/abs.txt", oldText: "~/not-a-path-key" };
  const out = ex._expandTildeArgs(args);
  expect(out).toBe(args); // same object reference — nothing rewritten
});

test("does not mutate the caller's args object", () => {
  const ex = { _expandTildeArgs: expandTildeArgs };
  const args = { filePath: "~/x" };
  const out = ex._expandTildeArgs(args);
  expect(out).not.toBe(args);
  expect(args.filePath).toBe("~/x");
});

test("tool-executor wires the expansion at the dispatch boundary", () => {
  // [AME C554] the tilde pass moved verbatim to the prelude mixin — the wiring
  // pin follows the code (C510 pin-sync convention). Contract unchanged: the
  // expansion still runs inside _executeToolPrelude BEFORE the dispatch handoff.
  const PRELUDE_SRC = require("fs").readFileSync(
    require.resolve("../../tool-handlers/executor-prelude-family.js"),
    "utf8",
  );
  expect(PRELUDE_SRC).toMatch(/const \{ expandTildeArgs[^}]*\} = require\("\.\.\/runtime\/path-args"\)/);
  expect(PRELUDE_SRC).toMatch(/args = expandTildeArgs\(args\);/);
});

test("a resolved `~` path never contains a literal `~` segment", () => {
  const ex = { _expandTildeArgs: expandTildeArgs };
  const resolved = path.resolve(ex._expandTildeArgs({ filePath: "~/YOY/source/app.js" }).filePath);
  expect(resolved).not.toContain(`${path.sep}~${path.sep}`);
  expect(resolved.startsWith(os.homedir())).toBe(true);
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
