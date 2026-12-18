/**
 * executor-review-family.js - AME Cycle 109 verbatim extraction from tool-executor.js
 *
 * Band E of _executeToolCore switch(toolName) moved byte-for-byte into
 * applyReviewFamily: review_code (upgraded code reviewer: AST + Lint + AI,
 * 1 arm / 3685B / pin a960428f).
 *
 * Contract (locked by src/tests/unit/r108-tool-executor-bandE-review-split.test.js):
 *   - arm body byte-identical to the pre-split snapshot (zone had ZERO inline
 *     require() calls, so no substitution is permitted at all)
 *   - the case label ALSO stays in tool-executor.js dispatch - r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only (C39 vacuous-degradation rule)
 *   - deps._getProjectIntel / deps.generateTextWithFallback are the live
 *     module-scope bindings from tool-executor, passed by reference - never
 *     redefined here
 */

// bounded once-log — ONE owner for the swallowed static-analysis failure below.
// Phase 1 wrapped analyzeStructure()/lintCode() in a bare empty catch, so a
// failing probe left review_code silently AI-only: no AST, no lint, no signal
// anywhere, and no way to tell "clean" apart from "broken". Surface the FIRST
// failure per process, then stay quiet — no retry, no guard, no new control
// flow, identical return values.
let _swallowedWarned = false;
const _warnSwallowed = (op, e) => {
  if (_swallowedWarned) return;
  _swallowedWarned = true;
  console.warn?.(`[executor-review-family] ${op} failed (once): ${(e && e.message) || e}`);
};

function applyReviewFamily(ToolExecutor, deps = {}) {
  const _getProjectIntel = deps._getProjectIntel;
  const generateTextWithFallback = deps.generateTextWithFallback;

  ToolExecutor.prototype._caseReviewFamily = async function (toolName, args) {
    switch (toolName) {
      case "review_code": {
        const focusArea = args.focus || "all";
        const code = args.code || "";
        const language = args.language || "javascript";
        const filePath = args.filePath || args.path || null;

        // Phase 1: Gather static analysis (if filePath provided)
        let astInfo = null;
        let lintInfo = null;
        if (filePath) {
          try {
            const pi = _getProjectIntel();
            if (pi) {
              astInfo = await pi.analyzeStructure(filePath);
              if (
                ["javascript", "typescript"].includes(language) ||
                [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"].some((e) => filePath.endsWith(e))
              ) {
                lintInfo = await pi.lintCode(filePath);
              }
            }
          } catch (e) {
            _warnSwallowed("static analysis", e); // optional phase — AI review continues
          }
        }

        // Phase 2: AI review with static analysis context
        const staticContext = [
          astInfo?.success
            ? `AST Analysis: ${astInfo.functionCount || 0} functions, ${astInfo.classCount || 0} classes, ${astInfo.importCount || 0} imports, complexity=${astInfo.complexity}`
            : null,
          lintInfo?.success && lintInfo.totalFindings > 0
            ? `Lint Findings (${lintInfo.errors} errors, ${lintInfo.warnings} warnings):\n${lintInfo.findings
                .slice(0, 15)
                .map((f) => "  L" + f.line + ": " + f.rule + " — " + f.message)
                .join("\n")}`
            : lintInfo?.success
              ? "Lint: Clean (0 findings)"
              : null,
        ]
          .filter(Boolean)
          .join("\n");

        const reviewPrompt = `You are a senior code reviewer. Review the following ${language} code.

Focus: ${focusArea}

${staticContext ? "STATIC ANALYSIS CONTEXT:\n" + staticContext + "\n\n" : ""}Code:
\`\`\`${language}
${code}
\`\`\`

Respond with:
1. **Bugs** — any bugs found (or "None"). For each: [Severity] description + line reference + suggested fix.
2. **Performance** — performance concerns (or "None"). For each: [Impact] description + fix.
3. **Security** — security issues (or "None"). For each: [Risk Level] description + mitigation.
4. **Style** — style/naming improvements (or "None"). For each: [Priority] description + fix.
5. **Rating** — quality score 1-10 with justification.
6. **Summary** — 2-sentence verdict.

${lintInfo?.success && lintInfo.totalFindings > 0 ? "IMPORTANT: The lint findings above are REAL — reference them in your review. Do not duplicate, but EXPAND on each with concrete fixes." : ""}`;

        const review = await (async () => {
          const _cfg = this.loadConfig ? this.loadConfig() : {};
          if (generateTextWithFallback) {
            const r = await generateTextWithFallback(_cfg, { messages: [{ role: "user", content: reviewPrompt }] }, 2);
            return r?.text || "";
          }
          return "";
        })();
        return {
          success: true,
          review,
          focus: focusArea,
          staticAnalysis: {
            ast: astInfo?.success
              ? {
                  functions: astInfo.functionCount,
                  classes: astInfo.classCount,
                  imports: astInfo.importCount,
                  complexity: astInfo.complexity,
                }
              : null,
            lint: lintInfo?.success
              ? {
                  errors: lintInfo.errors,
                  warnings: lintInfo.warnings,
                  totalFindings: lintInfo.totalFindings,
                }
              : null,
          },
        };
      }
      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };
}

module.exports = { applyReviewFamily };
