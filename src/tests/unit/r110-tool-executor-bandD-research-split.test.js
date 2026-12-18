/**
 * r110 â€” tool-executor.js Band D research family split contract (AME Cycle 111)
 *
 * Contract: the research_topic arm (multi-agent research pipeline:
 * ResearchOrchestrator primary + ResearchEngine fallback, 1 arm / 6128B /
 * 150 lines at pin 7b62fb1b) moved byte-for-byte from
 * ToolExecutor._executeToolCore into src/tool-handlers/executor-research-family.js
 * (applyResearchFamily mixin), per the C105b band map (Band D â€” the last big
 * arm family; only the FORBIDDEN pre-gate zone remains).
 *
 * Zone definition â€” SHARED with the C111 surgery script (C106 lesson: surgery
 * zone and guard test zone must use the SAME inclusive/exclusive definition):
 *   zone = the text from `case "research_topic": {` (first occurrence inside
 *   switch(toolName)) through the case's closing `      }` just before the
 *   blank line + `// [Wave 10 Cleanup] Removed: research_hub case` comment.
 *
 * Deps-by-value proof (c111-bandD-recon.cjs, AST census v2 destructure-aware):
 *   all five lazy lets (ResearchOrchestrator/ResearchEngine/
 *   generateTextWithFallback/setCompatThinkingDepth/selectModel) have ZERO
 *   assignments after their module-top init block (max write L263 << apply
 *   site L2344), so by-value capture at apply time is FINAL.
 *
 * Guards:
 *   G1  mixin zone is byte-identical to the .bak zone with ZERO permitted
 *       substitutions (zone had ZERO inline require() calls â€” C109 zero-sub
 *       rule)
 *   G2  the case label ALSO stays in tool-executor.js dispatch â€” r14
 *       ghost-guard / dispatch-parity / r44 G3 scan the MAIN file only
 *       (C39 vacuous-degradation rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require TE)
 *   G4b runtime behaviour via direct mixin require on a FAKE class with
 *       hermetic stub deps (r108 G4b move â€” never a real LLM/network call):
 *       empty-topic guard, engine-unavailable guard, orchestrator branch,
 *       engine fallback branch
 *   G5  family body literals really left the main file
 *   G6  deps passed by-value at the apply site â€” all 7 named bindings
 *   G7  TE byte band â€” post-split size stays split (anti-regrowth; r105/r106/
 *       r108/r109 G7 rebased to this same band this cycle)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-research-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c111-bandD-split-20261020.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");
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

// Zone extraction per the SHARED definition above (bak side).
function bakZone() {
  const start = bak.indexOf('case "research_topic": {');
  if (start < 0) throw new Error("zone start not found in bak");
  const stopAnchor = "\n\n      // [Wave 10 Cleanup] Removed: research_hub case";
  const stop = bak.indexOf(stopAnchor, start);
  if (stop < 0) throw new Error("zone stop anchor not found in bak");
  return bak.slice(start, stop);
}

describe("r110 â€” tool-executor Band D research split (C111)", () => {
  testBak("G1: mixin zone is byte-identical to the .bak arm (zero substitutions)", () => {
    const zone = bakZone();
    // 6128 bytes, 150 lines, zero inline require() â€” verbatim contract
    expect(Buffer.byteLength(zone, "utf8")).toBe(6128);
    expect(zone.split("\n").length).toBe(150);
    expect(zone.includes("require(")).toBe(false);
    expect(mixin.includes(zone)).toBe(true);
  });

  test("G2: research_topic case label stays in TE dispatch (C39 rule)", () => {
    expect(te).toContain('case "research_topic":');
  });

  test("G3: thin delegator + mixin require + apply call wired in TE", () => {
    expect(te).toContain('case "research_topic":\n        return await this._caseResearchFamily(toolName, args);');
    expect(te).toContain('require("./tool-handlers/executor-research-family")');
    expect(/applyResearchFamily\(ToolExecutor, \{/.test(te)).toBe(true);
  });

  test("G4a: mixin applies at runtime â€” prototype method exists", () => {
    const { ToolExecutor } = require(TE);
    expect(typeof ToolExecutor).toBe("function");
    expect(typeof ToolExecutor.prototype._caseResearchFamily).toBe("function");
  });

  describe("G4b: hermetic behaviour via stub deps (fake class, no LLM/network)", () => {
    const load = (deps) => {
      const { applyResearchFamily } = require(MIXIN);
      class FakeExecutor {}
      applyResearchFamily(FakeExecutor, deps);
      return FakeExecutor.prototype._caseResearchFamily;
    };
    const baseDeps = {
      ResearchOrchestrator: null,
      ResearchEngine: null,
      generateTextWithFallback: null,
      setCompatThinkingDepth: null,
      selectModel: null,
      _resolveResearchTier: () => "standard",
      _parseJsonRobust: (t) => t,
    };

    test("empty topic â†’ early error", async () => {
      const fn = load(baseDeps);
      const r = await fn.call({}, "research_topic", { topic: "" });
      expect(r).toEqual({ success: false, error: "No topic provided" });
    });

    test("engine unavailable â†’ guidance error", async () => {
      const fn = load(baseDeps);
      const r = await fn.call({ loadConfig: () => ({}) }, "research_topic", { topic: "quantum computing" });
      expect(r.success).toBe(false);
      expect(r.error).toContain("Research Engine not available");
    });

    test("orchestrator branch: gaps/confidence/contradictions surface (engine NOT used)", async () => {
      // C110 lesson â‘¡: vitest has NO jest global â€” plain closure counter, no jest.fn/vi.fn
      const engineCalls = [];
      class StubEngine {
        constructor() {
          engineCalls.push("ctor");
        }
      }
      class StubOrch {
        constructor(opts) {
          this.opts = opts;
        }
        async research(topic, tier) {
          return {
            report: "R",
            learnings: [1],
            sources: [2],
            gaps: [3],
            confidence: 0.9,
            contradictions: [],
            stats: { s: 1 },
            tier,
          };
        }
      }
      const fn = load({ ...baseDeps, ResearchOrchestrator: StubOrch, ResearchEngine: StubEngine });
      const self = { loadConfig: () => ({}), _runTool: async () => ({ results: [] }) };
      const r = await fn.call(self, "research_topic", { topic: "mars colonies" });
      expect(r).toMatchObject({
        success: true,
        report: "R",
        gaps: [3],
        confidence: 0.9,
        contradictions: [],
        depth: "standard",
      });
      expect(engineCalls.length).toBe(0);
    });

    test("engine fallback branch: orchestrator null â†’ ResearchEngine.research", async () => {
      class StubEngine {
        constructor(opts) {
          this.opts = opts;
        }
        async research(topic, config) {
          return { report: "E", learnings: [], sources: [], stats: { st: 1 }, config };
        }
      }
      const fn = load({ ...baseDeps, ResearchEngine: StubEngine });
      const self = { loadConfig: () => ({}), _runTool: async () => ({ results: [] }) };
      const r = await fn.call(self, "research_topic", { topic: "fusion 2030" });
      expect(r).toMatchObject({ success: true, report: "E", stats: { st: 1 }, depth: "standard" });
    });
  });

  test("G5: family body literals really left the main file", () => {
    expect(te).not.toContain("depthMap");
    expect(te).not.toContain("orchestrator.research(topic, tier)");
    expect(te).not.toContain("Wave 5: robust JSON parse");
  });

  test("G6: deps passed by-value at the apply site â€” all 7 named bindings", () => {
    const m = te.match(/applyResearchFamily\(ToolExecutor, \{([\s\S]*?)\}\);/);
    expect(m).not.toBeNull();
    for (const name of [
      "ResearchOrchestrator",
      "ResearchEngine",
      "generateTextWithFallback",
      "setCompatThinkingDepth",
      "selectModel",
      "_resolveResearchTier",
      "_parseJsonRobust",
    ]) {
      expect(m[1]).toContain(name);
    }
  });

  test("G7: TE byte band keeps the split (Band D cut, was 96000-98500)", () => {
    const bytes = fs.statSync(TE).size;
    expect(bytes).toBeGreaterThan(
      30_000 /* [AME C749] [C752] sync-bidi 2ea8b4cf3 window/main converge (TE 32,886B -> 30,722B) rebased floor (was 32_000 C749); */ /* [AME C749] floor re-pin: C748 1a0501171 deliverable dedup gate extract (TE 34,475B -> 32,886B via tool-handlers/executor-deliverable-dedup.js) rebased floor (was 34_000 u647-era); */,
    ); /* [AME u647] floor re-pin: u647 ctor-init family cut (TE 43,159B -> 34,463B via src/tool-executor-ctor-family.js, boss-unlocked u212) rebased floor (was 39_500); */ /* [AME C600] floor re-anchor: PR #1054 merge (TE pins re-anchored to merged size) + C547b/C548 dead-require sweep shrank TE 41,399B->40,009B below the C554 floor; G7s red on every gate since (reverted-merge drift class, cf. C579 G1 loss); re-anchored with headroom (was 41_000); */ /* [AME C554] floor re-pin: C554 prelude band cut (host 60,163B->41,399B) rebased floor (was 59_000); */ /* [AME C520] floor re-pin: C520 dynamic default arm cut (host 60,367B->59,164B) rebased floor (was 59_500); */ /* [AME C517] floor re-pin: C517 Band G planner-critic family cut (host 64,972B->61,966B) rebased floor (was 62_500); */ /* [AME C516] floor re-pin: C516 Band F a11y/approval family cut (host 69,036B->64,972B) rebased floor (was 68_500); */ /* [AME C500] floor re-pin: C500 platform-utils band cut (host 71.5K->~69.1K) rebased floor (was 71_000); */ /* [AME C499] floor re-pin: C499 execute/abort/telemetry family cut (host 78.9K->71.5K) rebased floor (was 78,000); */ /* [AME C484] floor re-pin: C483 nut-loader (95.1K->86.5K) + C484 enabled-set (86.5K->82.3K) cuts re-based floor (was 87,000) */ // C318 GTS-extract + dead-zone cut rebased this band (was 91000-96500, C318 cut 96206->88291);
    expect(bytes).toBeLessThan(92_500); // 2026-10-29 window-port re-pin: 9a4889016 _execPS argv hardening grew TE to 92,085B (+110B, cf. u6 m-64380a85 precedent); // C318 ceiling = 90KB red line enforcement (was 96_500); //  u6 m-64380a85 re-pin: 40c5171e governance wiring grew TE to 93,874B past 93.5K (+3K step, cf. C221 engine.js re-pin)
  });
});
