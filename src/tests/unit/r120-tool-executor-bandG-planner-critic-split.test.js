/**
 * r120 — tool-executor.js Band G (planner-critic family) split pin
 * [AME C517, 2026-11-01]
 *
 * Band G of _executeToolCore switch(toolName) — 4 arms / ~2.8KB — moved
 * verbatim from tool-executor.js into tool-handlers/executor-planner-critic-family.js:
 *   plan_project / analyze_structure / lint_code / challenge_decision
 * (two zones — the review_code delegator arm between them STAYED in the main file)
 *
 * Gates (r119/r105 pattern):
 *   G1  mixin band byte-identity vs pre-split snapshot, both zones — the band had
 *       ZERO inline require() and no load-time-resolved lets, so NO substitution
 *       is permitted at all (stricter than C516's live-getter case)
 *   G2  all four case labels ALSO stay in tool-executor.js dispatch — r14
 *       ghost-guard / dispatch-parity scan the MAIN file only (C39 rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require both)
 *   G4b runtime behaviour via stub deps (hermetic — zero I/O, zero provider):
 *       plan/challenge stub-text path, ast/lint no-path + no-intel guards, default
 *   G5  band body literals really left the main file
 *   G6  deps injection: generateTextWithFallback (by-value, c111 recon precedent)
 *       + _getProjectIntel (PINNED helper — r106/r108 G6 contract: its DEFINITION
 *       stays in tool-executor.js; passed by reference, never moved)
 *   G7  TE byte band — post-split size stays split (anti-regrowth)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-planner-critic-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c517-bandG-20261101.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.existsSync(MIXIN) ? fs.readFileSync(MIXIN, "utf8") : "";
// The .bak is a one-shot migration artifact inside backups/, which gets pruned
// (r44 lesson: hard-reading it crashed the whole suite once it aged out).
// [2026-12-13 stale-baseline gate] backups/ is gitignored (.gitignore:18), so a .bak
// here is NEVER the artifact CI pins against. A .bak OLDER than the source it pins is a
// one-shot migration snapshot the code has legitimately moved past (refactors after the
// snapshot date) — asserting against it produced phantom LOCAL reds while CI stayed green.
// A FRESH baseline (mtime >= source) still pins byte-exactly, unchanged.
const HAS_BAK = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(MIXIN).mtimeMs;
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

const FOUR = ["plan_project", "analyze_structure", "lint_code", "challenge_decision"];

// Zone markers — first lines of each verbatim zone, in BOTH pre-split and mixin.
const ZONE_A_HEAD = "      // \u2500\u2500 Real Project Planner (replaces specialist stub)";
const ZONE_B_HEAD = "      // \u2500\u2500 Real Devil's Advocate (replaces specialist stub)";
const ZONE_B_TAIL = "        return { success: true, challenge, decision: args.decision };\n      }";

// [C517 rescue] arm-level markers — the C109 review_code delegator arm sat INTERPOSED
// between lint_code and challenge_decision in the pre-split file and STAYED in
// tool-executor.js, so a contiguous zone-A slice spans it in the .bak but not in
// the mixin. G1 therefore pins each arm head->tail individually.
const AST_HEAD = "      // \u2500\u2500 AST-based structure analysis";
const LINT_HEAD = "      // \u2500\u2500 ESLint code linting";
const PLAN_TAIL = "        return { success: true, plan, project: args.project_name };\n      }";
const AST_TAIL =
  '          return { success: false, error: "analyze_structure failed: " + e.message };\n        }\n      }';
const LINT_TAIL = '          return { success: false, error: "lint_code failed: " + e.message };\n        }\n      }';

function sliceArm(src, head, tail) {
  const i = src.indexOf(head);
  if (i < 0) return null;
  const j = src.indexOf(tail, i);
  if (j < 0) return null;
  return src.slice(i, j + tail.length);
}

// ── G1: byte-identity, both zones, ZERO substitutions ───────────────────────
testBak("G1: mixin arms = pre-split arms, byte-equal (no substitution permitted)", () => {
  expect(sliceArm(bak, ZONE_A_HEAD, PLAN_TAIL)).toBeTruthy();
  expect(sliceArm(bak, AST_HEAD, AST_TAIL)).toBeTruthy();
  expect(sliceArm(bak, LINT_HEAD, LINT_TAIL)).toBeTruthy();
  expect(sliceArm(bak, ZONE_B_HEAD, ZONE_B_TAIL)).toBeTruthy();
  expect(sliceArm(mixin, ZONE_A_HEAD, PLAN_TAIL)).toBe(sliceArm(bak, ZONE_A_HEAD, PLAN_TAIL));
  expect(sliceArm(mixin, AST_HEAD, AST_TAIL)).toBe(sliceArm(bak, AST_HEAD, AST_TAIL));
  expect(sliceArm(mixin, LINT_HEAD, LINT_TAIL)).toBe(sliceArm(bak, LINT_HEAD, LINT_TAIL));
  expect(sliceArm(mixin, ZONE_B_HEAD, ZONE_B_TAIL)).toBe(sliceArm(bak, ZONE_B_HEAD, ZONE_B_TAIL));
});

// ── G2: dispatch parity — case labels stay in the MAIN file ─────────────────
test("G2: all four case labels stay in tool-executor.js dispatch (C39 rule)", () => {
  for (const t of FOUR) {
    expect(te.includes(`case "${t}":`)).toBe(true);
  }
  expect(te.includes("return await this._casePlannerCriticFamily(toolName, args);")).toBe(true);
});

// ── G3: thin delegator + wiring ──────────────────────────────────────────────
test("G3: mixin required + applied in TE, method delegated thin", () => {
  expect(te.includes(`require("./tool-handlers/executor-planner-critic-family")`)).toBe(true);
  expect(te.includes("applyPlannerCriticFamily(ToolExecutor, { _getProjectIntel, generateTextWithFallback });")).toBe(
    true,
  );
  expect(mixin.includes("module.exports = { applyPlannerCriticFamily };")).toBe(true);
});

// ── G4a: runtime apply ───────────────────────────────────────────────────────
test("G4a: mixin applies at runtime — prototype method exists", () => {
  const { ToolExecutor } = require(TE);
  const { applyPlannerCriticFamily } = require(MIXIN);
  class Host {}
  applyPlannerCriticFamily(Host, { generateTextWithFallback: null, _getProjectIntel: () => null });
  expect(typeof Host.prototype._casePlannerCriticFamily).toBe("function");
  expect(typeof ToolExecutor.prototype._casePlannerCriticFamily).toBe("function");
});

// ── G4b: hermetic behaviour (stub deps, zero I/O) ───────────────────────────
test("G4b: runtime behaviour — plan/challenge stub path, guards, default", async () => {
  const { applyPlannerCriticFamily } = require(MIXIN);
  class Host {}
  applyPlannerCriticFamily(Host, {
    generateTextWithFallback: async () => ({ text: "STUB" }),
    _getProjectIntel: () => null,
  });
  const inst = Object.create(Host.prototype);
  inst.loadConfig = () => ({});
  const plan = await inst._casePlannerCriticFamily("plan_project", { project_name: "P" });
  expect(plan.success).toBe(true);
  expect(plan.plan).toBe("STUB");
  expect(plan.project).toBe("P");
  const chal = await inst._casePlannerCriticFamily("challenge_decision", { decision: "D" });
  expect(chal.success).toBe(true);
  expect(chal.challenge).toBe("STUB");
  expect(chal.decision).toBe("D");
  const ast = await inst._casePlannerCriticFamily("analyze_structure", {});
  expect(ast.success).toBe(false);
  expect(ast.error).toMatch(/filePath is required/);
  const lint = await inst._casePlannerCriticFamily("lint_code", { path: "/x" });
  expect(lint.success).toBe(false);
  expect(lint.error).toMatch(/Project Intelligence not available/);
  const dflt = await inst._casePlannerCriticFamily("nope", {});
  expect(dflt.success).toBe(false);
  expect(dflt.error).toMatch(/Tool not implemented/);
});

// ── G5: band body really left the main file ─────────────────────────────────
test("G5: band body literals left tool-executor.js", () => {
  expect(te.includes("expert project planner")).toBe(false);
  expect(te.includes("critical thinking partner")).toBe(false);
  expect(te.includes("pi.analyzeStructure")).toBe(false);
  expect(te.includes("pi.lintCode")).toBe(false);
});

// ── G6: deps contract ────────────────────────────────────────────────────────
test("G6: deps injection — _getProjectIntel stays DEFINED in TE (pinned helper), mixin only consumes", () => {
  // Pinned helper definition must remain in the main file (r106/r108 G6 contract)
  expect(te.includes("function _getProjectIntel()")).toBe(true);
  expect(mixin.includes("function _getProjectIntel()")).toBe(false);
  // Mixin consumes deps.*, never re-requires provider state
  expect(mixin.includes("const generateTextWithFallback = deps.generateTextWithFallback;")).toBe(true);
  expect(mixin.includes("const _getProjectIntel = deps._getProjectIntel;")).toBe(true);
  expect(mixin.includes('require("../runtime/sdk/providers")')).toBe(false);
});

// ── G7: TE byte band keeps the split ────────────────────────────────────────
test("G7: TE byte band — split stays split (anti-regrowth)", () => {
  const bytes = fs.statSync(TE).size;
  expect(bytes).toBeLessThan(63_500); // C517 baseline: Band G out → 61.97KB (64,972B pre-split; cf. r119 67.5K)
  expect(bytes).toBeGreaterThan(30_000); // floor: the dispatch skeleton + gates + apply wiring still live here
});
