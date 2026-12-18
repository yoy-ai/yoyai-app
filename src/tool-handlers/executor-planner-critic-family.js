/**
 * executor-planner-critic-family.js - AME Cycle 517 verbatim extraction from tool-executor.js
 *
 * Band G of _executeToolCore switch(toolName) moved byte-for-byte into
 * applyPlannerCriticFamily: plan_project / analyze_structure / lint_code /
 * challenge_decision (4 arms, two zones, 3601B band).
 *
 * Contract (locked by src/tests/unit/r120-tool-executor-bandG-planner-critic-split.test.js):
 *   - arm bodies byte-identical to the pre-split snapshot — zone had ZERO inline
 *     require() calls and no load-time-resolved lets, so NO substitution is permitted
 *   - all four case labels ALSO stay in tool-executor.js dispatch — r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only (C39 vacuous-degradation rule)
 *   - deps.* are the live module-scope bindings from tool-executor, captured at
 *     apply time (module tail, far after L98-105 platform try/catch):
 *       generateTextWithFallback — module-scope let assigned exactly once at load;
 *         by-value final (c111-bandD-recon precedent, applyReviewFamily idiom)
 *       _getProjectIntel — PINNED helper (r106/r108 G6): definition STAYS in
 *         tool-executor.js; passed by reference, never moved, never duplicated
 */
const { NEEDS_KEY } = require("../runtime/sdk/user-facing-failure");

function applyPlannerCriticFamily(ToolExecutor, deps = {}) {
  const generateTextWithFallback = deps.generateTextWithFallback;
  const _getProjectIntel = deps._getProjectIntel;

  ToolExecutor.prototype._casePlannerCriticFamily = async function (toolName, args) {
    switch (toolName) {
      // ── Real Project Planner (replaces specialist stub) ───────────
      case "plan_project": {
        const planPrompt = `You are an expert project planner. Analyze the following and create a structured plan.

Project: ${args.project_name || "Unnamed"}
${args.requirements ? `Requirements: ${args.requirements}` : ""}
${args.constraints ? `Constraints: ${args.constraints}` : ""}

Respond with:
1. **Goal** — one clear sentence
2. **Phases** — numbered phases with deliverables
3. **Risks** — top 3 risks and mitigations
4. **Estimate** — rough effort (hours/days)
5. **Dependencies** — what must be true before starting`;

        const plan = await (async () => {
          const _cfg = this.loadConfig ? this.loadConfig() : {};
          if (generateTextWithFallback) {
            const r = await generateTextWithFallback(_cfg, { messages: [{ role: "user", content: planPrompt }] }, 2);
            return r?.text || "";
          }
          return "";
        })();
        return { success: true, plan, project: args.project_name };
      }

      // ── AST-based structure analysis ──────────────────────────
      case "analyze_structure": {
        const filePath = args.filePath || args.path || args.file;
        if (!filePath) return { success: false, error: "filePath is required" };
        try {
          const pi = _getProjectIntel();
          if (!pi) return { success: false, error: "Project Intelligence not available" };
          return await pi.analyzeStructure(filePath, args.options || {});
        } catch (e) {
          return { success: false, error: "analyze_structure failed: " + e.message };
        }
      }

      // ── ESLint code linting ────────────────────────────────────
      case "lint_code": {
        const filePath = args.filePath || args.path || args.file;
        if (!filePath) return { success: false, error: "filePath is required" };
        try {
          const pi = _getProjectIntel();
          if (!pi) return { success: false, error: "Project Intelligence not available" };
          return await pi.lintCode(filePath, args.options || {});
        } catch (e) {
          return { success: false, error: "lint_code failed: " + e.message };
        }
      }

      // ── Real Devil's Advocate (replaces specialist stub) ──────────
      case "challenge_decision": {
        const challengePrompt = `You are a critical thinking partner. Challenge this decision thoroughly.

Decision: ${args.decision || "No decision provided"}
${args.context ? `Context: ${args.context}` : ""}

Respond with:
1. **Assumptions** — what assumptions is this decision making?
2. **Alternatives** — 3 alternative approaches not considered
3. **Risks** — top 5 risks of this decision
4. **Worst Case** — what happens if this goes wrong?
5. **Blind Spots** — what might the decision-maker be missing?
6. **Verdict** — is this a good decision? Why or why not?`;

        const challenge = await (async () => {
          const _cfg = this.loadConfig ? this.loadConfig() : {};
          if (generateTextWithFallback) {
            const r = await generateTextWithFallback(
              _cfg,
              { messages: [{ role: "user", content: challengePrompt }] },
              2,
            );
            return r?.text || "";
          }
          return "";
        })();
        // [deep-audit w56] An empty challenge used to be reported as success, so a caller with no model
        // configured received {success:true, challenge:""} — a tool that "worked" and said nothing. Fail honestly.
        if (!challenge || !String(challenge).trim()) {
          return {
            success: false,
            error: NEEDS_KEY,
            decision: args.decision,
          };
        }
        return { success: true, challenge, decision: args.decision };
      }

      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };
}

module.exports = { applyPlannerCriticFamily };
