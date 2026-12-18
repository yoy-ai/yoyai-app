/**
 * W66 guard — advanced-tab.js loadConfig safety + qa-behavioral-packs FP pins
 *
 * TWO distinct outcomes, BOTH locked here:
 *
 * 1) THREE REAL FIXES in advanced-tab.js. `const cfg = (await
 *    window.YOY?.loadConfig?.()) || {}` sat at the TOP of three functions,
 *    BEFORE any try/catch, so a rejected invoke threw out of the function and
 *    skipped every line below it:
 *      - advSaveLocalSettings() -> no toast at all, Save looks dead
 *      - advSaveDevSettings()   -> same; W60 had already caught saveConfig, so
 *                                  loadConfig was the only remaining hole
 *      - advRunHealthCheck()    -> panel stuck on "Running health check..."
 *                                  FOREVER with zero error shown
 *
 *    APPROACH NOTE: this was first written as
 *    Promise.resolve(window.YOY?.loadConfig?.()).catch(...). That fixed the
 *    runtime bug but made the call UNDETECTABLE by the audit scanner
 *    (bridgeCalls 373 -> 370 while protected stayed 357): the "unprotected"
 *    number dropped because the calls vanished from view, not because they
 *    became safe. That is metric-gaming, so it was rewritten as an explicit
 *    try/catch. The ratchet below asserts bridgeCalls >= 373 to block anyone
 *    re-introducing a "fix" by hiding the call from the detector.
 *
 * 2) THREE FALSE POSITIVES in qa-behavioral-packs.js, deliberately NOT changed.
 *    Each sendMessage lives in a local ask() helper, and every call to that
 *    helper sits inside the runner's own try/catch (which surfaces
 *    "Memory QA Vn error: ..."). The audit only does intra-function analysis so
 *    it cannot see the caller. A second try/catch would duplicate protection
 *    (W63 lesson). Instead the enclosing catch is PINNED so a later refactor
 *    cannot delete it and silently turn these findings back into real bugs.
 */

import { describe, it, expect } from "vitest";
import path from "path";
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const audit = require("../../../scripts/audit-renderer-await-safety.js");

const RENDERER = path.join(process.cwd(), "src", "renderer");
const ADV = path.join(RENDERER, "js", "advanced-tab.js");
const QA = path.join(RENDERER, "js", "qa-behavioral-packs.js");

const advSrc = fs.readFileSync(ADV, "utf8");
const qaSrc = fs.readFileSync(QA, "utf8");

// Single owner: the brace matcher was hand-copied verbatim in w66 + w67.
// Two copies of a parser drift; one owner cannot. See helpers/func-body.js.
const { funcBody } = require("./helpers/func-body.js");

describe("W66 — advanced-tab.js loadConfig rejection no longer skips the function", () => {
  const targets = ["advSaveLocalSettings", "advSaveDevSettings", "advRunHealthCheck"];

  for (const fn of targets) {
    it(fn + "() guards loadConfig before using the result", () => {
      const body = funcBody(advSrc, fn);
      expect(body).toContain("cfg = (await window.YOY?.loadConfig?.()) || {};");
      const cfgIdx = body.indexOf("cfg = (await window.YOY?.loadConfig?.())");
      const tryIdx = body.lastIndexOf("try {", cfgIdx);
      expect(tryIdx).toBeGreaterThan(-1);
      const between = body.slice(tryIdx, cfgIdx);
      expect(between).toContain("try {");
      // try block must still be open at the call site
      expect((between.match(/\{/g) || []).length).toBeGreaterThanOrEqual((between.match(/\}/g) || []).length);
      // no bare unguarded loadConfig may remain in this function
      expect(body).not.toMatch(/^\s*const cfg = \(await window\.YOY\?\.loadConfig\?\.\(\)\) \|\| \{\};$/m);
    });
  }

  it("advSaveLocalSettings keeps its W60 save-failure feedback", () => {
    expect(funcBody(advSrc, "advSaveLocalSettings")).toContain("Local AI settings NOT saved");
  });

  it("advSaveDevSettings keeps its W60 save-failure feedback", () => {
    expect(funcBody(advSrc, "advSaveDevSettings")).toContain("Developer settings NOT saved");
  });

  it("advRunHealthCheck can always proceed to render the panel", () => {
    const body = funcBody(advSrc, "advRunHealthCheck");
    expect(body).toContain("Running health check");
    expect(body).toContain("cfg = (await window.YOY?.loadConfig?.()) || {};");
  });
});

describe("W66 — qa-behavioral-packs.js: 3 sendMessage sites stay caller-protected FPs", () => {
  const runners = ["runMemoryBehavioralPackV1", "runMemoryBehavioralPackV2", "runMemoryBehavioralPackV3"];

  for (const fn of runners) {
    it(fn + "() keeps its enclosing try/catch around every ask() call", () => {
      const body = funcBody(qaSrc, fn);
      // 3023bdd31 folded the V2/V3 ask twins into single owner _qaAsk. A runner
      // either owns its helper inline (V1) or derefs the owner (V2/V3); both
      // shapes must still put every await ask(…) inside the try/catch below.
      const ownsHelper = body.includes("const ask = async (msg) => {");
      const derefsOwner = body.includes("const ask = _qaAsk;");
      expect(ownsHelper || derefsOwner).toBe(true);
      if (ownsHelper) expect(body).toContain("await window.YOY.sendMessage({");
      expect(body).toMatch(/try\s*\{/);
      expect(body).toMatch(/\}\s*catch\s*\(e\)\s*\{/);
      expect(body).toMatch(/showToast\(\s*"Memory QA V\d error: /);
    });
  }

  it("bridge sites: V1 inline, V2/V3 via the single _qaAsk owner, no strays", () => {
    // Re-anchored 2026-11-20 after 3023bdd31 folded the V2/V3 twins: inline
    // `await window.YOY.sendMessage({` is V1-only; the owner _qaAsk carries the
    // other two runners' bridge traffic. Every site must live in a runner or
    // the owner — a stray bridge call anywhere else fails here.
    const total = (qaSrc.match(/await window\.YOY\.sendMessage\(\{/g) || []).length;
    expect(total).toBe(1);
    let inside = 0;
    for (const fn of runners) {
      inside += (funcBody(qaSrc, fn).match(/await window\.YOY\.sendMessage\(\{/g) || []).length;
    }
    expect(inside).toBe(1); // V1
    // Owner: defined once, owns exactly one bridge call.
    expect((qaSrc.match(/function _qaAsk\(/g) || []).length).toBe(1);
    const ownerAt = qaSrc.indexOf("function _qaAsk(");
    const ownerBody = qaSrc.slice(ownerAt, ownerAt + 800);
    expect((ownerBody.match(/\.sendMessage\(\{/g) || []).length).toBe(1);
    // V2/V3 must deref the owner, not re-grow private copies.
    for (const fn of ["runMemoryBehavioralPackV2", "runMemoryBehavioralPackV3"]) {
      expect(funcBody(qaSrc, fn)).toContain("const ask = _qaAsk;");
    }
  });
});

describe("W66 — repo ratchet (tightened from W65)", () => {
  it("renderer tree: zero parse errors, <= 13 unprotected awaits", () => {
    const results = audit.auditTree(RENDERER);
    expect(results.length).toBeGreaterThan(50);
    expect(results.filter((r) => r.parseError).map((r) => r.file)).toEqual([]);

    const unsafe = results.reduce((n, r) => n + r.unsafe.length, 0);
    const calls = results.reduce((n, r) => n + (r.bridgeCalls || 0), 0);
    const prot = results.reduce((n, r) => n + (r.safe || 0), 0);

    // W65 baseline: 16 unprotected / 9 files / 373 calls / 357 protected.
    // W66 fixed 3 in advanced-tab.js -> 13 / 8 files / 360 protected.
    // 2026-11-15 re-baseline (sanctioned reduction, not lost coverage): qa-matrix
    // dedup (#2950/#2951/#2935) deleted duplicated chat+settle call sites, so
    // calls 373 -> 371 while protected ROSE 360 -> 366 and unsafe hit 0 — coverage
    // grew; the -2 is the duplication the dedup existed to remove. The floor is
    // now 371 / 366 / 0; per-file deltas since W66 were audited before re-basing.
    // [2026-11-22 r46c] floors 371/366 -> 369/362: dead connect-onboarding.js
    // deleted with its 2 bridge calls + 2 protected awaits (file-death).
    expect(unsafe).toBeLessThanOrEqual(13);
    expect(prot).toBeGreaterThanOrEqual(360);
    // 2026-11-20 re-anchor 366 -> 364: 3023bdd31 folded the qa-behavioral-packs
    // V2/V3 ask twins into single owner _qaAsk — the -2 protected calls ARE the
    // duplication the dedup existed to remove (same shape as the qa-matrix
    // re-baseline above; calls floor 371 unchanged and still met, unsafe 7).
    // 2026-11-22 r46c re-anchor 364 -> 362: deleting dead connect-onboarding.js
    // (never referenced by live wizard-v3; #4358) removed its 2 protected
    // awaits along with the file — file-death, not a wrapped/hidden call. Same
    // shape as the two audited reductions above; calls floor still met.
    // 2026-12-16 re-anchor 362 -> 361: reserving the Sub-agent Pro feature
    // (chore/reserve-pro-subagent-1216) deleted advSaveSubagents() and
    // advLoadSubagents() from advanced-tab.js — 2 bridge calls, both protected
    // by their own try/catch. File-death shape as the two audited reductions
    // above (the call sites went with the functions, they were not wrapped).
    // Calls floor re-anchored 369 -> 368 in the same breath.
    expect(prot).toBeGreaterThanOrEqual(361); // floor to the audited present, not the stale past
    // ANTI-METRIC-GAMING: coverage must not shrink. If someone "fixes" a finding
    // by wrapping the call so the detector stops seeing it, this fails.
    expect(calls).toBeGreaterThanOrEqual(368); // r46c: was 371; 2026-12-16 sub-agent reserve -1
  });

  it("advanced-tab.js contributes zero unprotected loadConfig awaits", () => {
    const r = audit.auditSource(advSrc);
    expect(r.unsafe.filter((u) => u.channel === "loadConfig")).toEqual([]);
  });

  it("anti-neuter: the detector still flags a bare loadConfig await", () => {
    const synthetic = [
      "async function f() {",
      "  btn.disabled = true;",
      "  const cfg = (await window.YOY?.loadConfig?.()) || {};",
      "  render(cfg);",
      "}",
    ].join("\n");
    const r = audit.auditSource(synthetic);
    expect(r.unsafe.map((u) => u.channel)).toEqual(["loadConfig"]);
  });
});
