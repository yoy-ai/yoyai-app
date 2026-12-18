/**
 * OPS drain:pr4653-testnames — law guard for approval-file-read-always-same-path.test.js
 *
 * WHY THIS FILE EXISTS: gatesweep on PR #4653 (2026-11-24T14:32:13Z) — "no test
 * names any file this PR touches. That is not a pass - nothing guards this
 * change. Consider adding a pin before merging." The PR's only touched file is
 * its own test file (+115/-0); this guard names that file and pins its
 * structure so the pin cannot be silently weakened. Same family as
 * r21-repin-law-guard.test.js (born from the gatesweep on PR #4203).
 *
 * WHAT IT PINS (all DERIVED from the guarded file itself — no runtime facts
 * are duplicated here, so this guard cannot go stale independently of it):
 *   G1  the guarded file exists in the tree (the RED-on-base fact: on the
 *       merge-base it does not exist, so the behaviours were unguarded).
 *   G2  all five it(...) checks survive exactly once each — the law: a
 *       guard must never let a neighbouring check be dropped silently.
 *   G3  the two VERBATIM gate-line assertions survive inside the guarded
 *       file (the anti-local-invention guard for relay-init-wiring.js:317-318).
 *   G4  the honest-note header still declares green-on-first-run (the file
 *       must never claim a fabricated red→green transition).
 *   G5  the guarded file still requires the REAL modules under test
 *       (main/approval-memory.js, shared/approval-scope-tools.js), never a
 *       local reimplementation of them.
 *
 * IF THIS GOES RED: either the guarded file was deleted/renamed (restore it
 * and move this guard beside it in the same commit), or a neighbour check /
 * verbatim pin was dropped from it (restore it — do not weaken this file
 * to match).
 */
const fs = require("fs");
const path = require("path");

const GUARDED = path.join(__dirname, "approval-file-read-always-same-path.test.js");

// The five it() titles, copied VERBATIM from the guarded file.
const FIVE_CHECKS = [
  "the gate these assertions execute is the shipped gate, not a local invention",
  "the EXACT string persisted for an 'Always Allow' on a file read",
  "SAME call twice: first prompts, second is already approved (no prompt)",
  "per-path, not per-tool: a DIFFERENT path still prompts",
  "a rejected write (disk refused) leaves NO approval, so the next call prompts",
];

describe("law guard: approval-file-read-always-same-path.test.js (drain:pr4653)", () => {
  test("G1: the guarded test file exists in the tree", () => {
    expect(fs.existsSync(GUARDED), `expected ${GUARDED} to exist`).toBe(true);
  });

  test("G2: all five it() checks survive exactly once each", () => {
    const src = fs.readFileSync(GUARDED, "utf8");
    for (const title of FIVE_CHECKS) {
      const needle = `it("${title}",`;
      const count = src.split(needle).length - 1;
      expect(count, `"${title}" must appear exactly once (found ${count})`).toBe(1);
    }
  });

  test("G3: the two verbatim gate-line assertions survive in the guarded file", () => {
    const src = fs.readFileSync(GUARDED, "utf8");
    expect(src, "anti-local-invention: bare-entry guard line must be pinned").toMatch(/_bareStillValid/);
    expect(src, "anti-local-invention: scoped-key decision line must be pinned").toMatch(
      /_trustScopeKey\(toolName, args\)/,
    );
    expect(src, "must cite the shipped gate file it mirrors").toMatch(/relay-init-wiring\.js/);
  });

  test("G4: the honest green-on-first-run header is still declared", () => {
    const src = fs.readFileSync(GUARDED, "utf8");
    expect(src, "the file must stay honest that it was green on its first run").toMatch(/green on its first run/);
  });

  test("G5: the guarded file requires the REAL modules under test", () => {
    const src = fs.readFileSync(GUARDED, "utf8");
    expect(src).toMatch(/main\/approval-memory\.js/);
    expect(src).toMatch(/shared\/approval-scope-tools\.js/);
  });
});
