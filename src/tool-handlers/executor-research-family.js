/**
 * executor-research-family.js - AME Cycle 111 verbatim extraction from tool-executor.js
 *
 * Band D of _executeToolCore switch(toolName) moved into applyResearchFamily:
 * research_topic (multi-agent research pipeline with ResearchOrchestrator +
 * ResearchEngine fallback, 1 arm / 6128B / pin 7b62fb1b).
 *
 * Debt row 4.9 (src::longfn::22, beat 2026-11-20): applyResearchFamily was a
 * 167-line body with the orchestrator and engine branches carrying two
 * near-copies of llmCall/webSearch/webFetch/onProgress. Split into six
 * module-level single-owner helpers; the mixin itself is now a ~28-line
 * dispatcher. Behaviour identical per r110 G4b (empty-topic guard,
 * engine-unavailable guard, orchestrator branch, engine fallback branch).
 *
 * Mechanism deltas vs the pre-split arm (all param-pinned, no behaviour change):
 *   - llmCall: shared core; parse strategy injected (orchestrator ->
 *     _parseJsonRobust, engine -> JSON.parse with text fallback)
 *   - onProgress: shared core; logger prefix / slice length / optional
 *     YOY_DEBUG console echo injected per mode
 *
 * Contract (locked by src/tests/unit/r110-tool-executor-bandD-research-split.test.js):
 *   - G1 byte-pin is bak-gated and aged out (backups/ pruned, r44 lesson) —
 *     structure is now free, BEHAVIOUR is the pin (G4b)
 *   - the case label ALSO stays in tool-executor.js dispatch - r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only (C39 vacuous-degradation rule)
 *   - deps.* are the live module-scope bindings from tool-executor, captured
 *     BY VALUE at apply time - AST census c111-bandD-recon proved all five
 *     lazy lets have ZERO assignments after their module-top init
 *   - logger is self-required (Band C/E precedent) - same singleton
 */
const logger = require("../runtime/logger");

// Single owner: shared llmCall core for both research modes. The parse
// strategy is injected because the two arms historically differed there
// (robust parse vs JSON.parse-with-text-fallback).
function makeLlmCall(self, deps, parse) {
  return async (sys, usr, schema, opts) => {
    const _cfg = self.loadConfig ? self.loadConfig() : {};
    if (deps.generateTextWithFallback && deps.selectModel) {
      const _depth = opts?.thinkDepth || 0;
      if (_depth > 0 && deps.setCompatThinkingDepth && deps.selectModel) {
        try {
          const _sel = deps.selectModel(_cfg, "") || {};
          if (_sel.provider) deps.setCompatThinkingDepth(_sel.provider, _depth);
        } catch (e) {
          /* non-fatal */
        }
      }
      const params = { messages: [{ role: "user", content: sys + "\n\n" + usr }] };
      const result = await deps.generateTextWithFallback(_cfg, params, 2);
      return parse(result?.text || "");
    }
    return "";
  };
}

// Single owner: web_search bridge for both research modes.
function makeWebSearch(self) {
  return async (q, max) => {
    const results = await self._runTool("web_search", { query: q, count: max || 5 });
    return results?.results || [];
  };
}

// Single owner: open_url fetch bridge (best-effort, "" on failure).
function makeWebFetch(self) {
  return async (url) => {
    try {
      const r = await self._runTool("open_url", { url, open_browser: false });
      return r?.message || r?.content || r?.text || "";
    } catch {
      return "";
    }
  };
}

// Single owner: progress logger. consolePrefix === null disables the
// YOY_DEBUG console echo (engine mode never had it).
function makeOnProgress(loggerPrefix, consolePrefix, sliceLen) {
  return (evt, data) => {
    logger.debug(`${loggerPrefix} ${evt}:`, JSON.stringify(data).slice(0, sliceLen));
    if (consolePrefix && global.YOY_DEBUG) {
      console.log(`${consolePrefix} ${evt}:`, JSON.stringify(data).slice(0, sliceLen));
    }
  };
}

// Single owner: multi-agent orchestrator mode (primary path).
async function runOrchestratorMode(self, deps, topic, tier) {
  // Tier system: quick | standard | deep | ultra. The orchestrator decomposes
  // the query into sub-questions, runs parallel workers, scores sources,
  // detects gaps, cross-validates. Auto-escalating tier resolution
  // (Boss directive Aug 2026): explicit arg > toolbar mode > complexity
  // auto-inference. No budget cap.
  const orchestrator = new deps.ResearchOrchestrator({
    llmCall: makeLlmCall(self, deps, (t) => deps._parseJsonRobust(t)),
    webSearch: makeWebSearch(self),
    webFetch: makeWebFetch(self),
    onProgress: makeOnProgress("[ResearchOrchestrator]", "[Research]", 150),
  });
  const result = await orchestrator.research(topic, tier);
  return {
    success: true,
    report: result.report,
    learnings: result.learnings,
    sources: result.sources,
    gaps: result.gaps,
    confidence: result.confidence,
    contradictions: result.contradictions,
    stats: result.stats,
    depth: tier,
  };
}

// Single owner: single-engine fallback mode (orchestrator module unavailable).
async function runEngineMode(self, deps, topic, tier) {
  const depthMap = {
    quick: { breadth: 2, depth: 1 },
    standard: { breadth: 3, depth: 1 },
    deep: { breadth: 4, depth: 2 },
    ultra: { breadth: 5, depth: 3 },
  };
  const config = depthMap[tier] || depthMap.standard;

  const engine = new deps.ResearchEngine({
    llmCall: makeLlmCall(self, deps, (t) => {
      try {
        return JSON.parse(t);
      } catch {
        return t;
      }
    }),
    webSearch: makeWebSearch(self),
    webFetch: makeWebFetch(self),
    concurrency: 2,
    onProgress: makeOnProgress("[ResearchEngine]", null, 120),
  });

  const result = await engine.research(topic, config);
  return {
    success: true,
    report: result.report,
    learnings: result.learnings,
    sources: result.sources,
    stats: result.stats,
    depth: tier,
  };
}

function applyResearchFamily(ToolExecutor, deps = {}) {
  ToolExecutor.prototype._caseResearchFamily = async function (toolName, args) {
    switch (toolName) {
      case "research_topic": {
        const topic = args.topic || args.query || "";
        if (!topic) return { success: false, error: "No topic provided" };

        if (!deps.ResearchEngine) {
          return {
            success: false,
            error: "Research Engine not available — use web_search instead",
          };
        }

        const _cfgForTier = this.loadConfig ? this.loadConfig() : {};
        const tier = deps._resolveResearchTier(topic, args.depth, _cfgForTier);

        try {
          // Use multi-agent orchestrator if available, fall back to single engine
          if (deps.ResearchOrchestrator) {
            return await runOrchestratorMode(this, deps, topic, tier);
          }
          return await runEngineMode(this, deps, topic, tier);
        } catch (e) {
          return {
            success: false,
            error: `Research failed: ${e.message}`,
            fallback: "Use web_search for manual research",
          };
        }
      }

      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };
}

module.exports = { applyResearchFamily };
