/**
 * web-browser-agent-batch.js — [cell-loop Phase 2 2026-12-19]
 * web_agent_batch: bounded DECLARATIVE sequence (max 12 steps).
 *
 * Extracted verbatim from web-browser-agent-tools.js so that file stays
 * under the r85 40KB tripwire (< 40000 bytes). The parent passes its live
 * state in: AGENT_TOOLS getter, privacy-filter factory, session state.
 */
"use strict";

module.exports = function makeWebAgentBatch({ getAgentTools, getPrivacyFilter, S, NO_AGENT_SESSION }) {
  /**
   * web_agent_batch — [cell-loop Phase 2 2026-12-19] Bounded DECLARATIVE
   * sequence. The model describes up to `MAX_BATCH_STEPS` steps up front and
   * they run in one tool call, so a 5-field form or a
   * navigate → extract → scroll → extract flow no longer costs one LLM
   * round-trip per action.
   *
   * This is deliberately NOT a scripting cell: there is no branch, no loop,
   * no user-supplied code. Each step is one existing web_agent_* call, so
   * every per-tool guard (session, privacy filter, selector heal, secret
   * blocking) still runs unchanged.
   *
   * Human-in-the-loop is never bypassed: `web_agent_click` is REFUSED inside
   * a batch (it may be irreversible — Buy / Book / Submit / Pay). The batch
   * stops at that step and returns `needs_confirm`, and the model must do the
   * click through web_agent_confirm → web_agent_click(force=true) on its own.
   *
   * Stops at the first failed step (`stopReason` = "step_failed"); steps that
   * already ran are reported so nothing is silently re-run.
   */
  return async function web_agent_batch({ steps = null } = {}) {
    const AGENT_TOOLS = getAgentTools();
    if (!S._agentPage) return NO_AGENT_SESSION;
    const MAX_BATCH_STEPS = 12;
    // Read-only / low-risk only. Anything missing here is refused, so a new
    // tool is never batchable "by accident" — it has to be listed on purpose.
    // Verified against AGENT_TOOLS on 2026-12-19. web_agent_select and the
    // other task tools arrive via agentTasksPart(), so a name is only honoured
    // in pass 1 if AGENT_TOOLS[name] is a function at call time.
    const BATCHABLE = new Set([
      "web_agent_navigate",
      "web_agent_screenshot",
      "web_agent_type",
      "web_agent_autofill",
      "web_agent_select",
      "web_agent_extract",
      "web_agent_scroll",
      "web_agent_downloads",
    ]);
    // Always refused: these are the HITL boundary (irreversible) or control
    // the session itself (start/stop) and must stay one explicit call each.
    const REFUSED = new Set([
      "web_agent_click",
      "web_agent_confirm",
      "web_agent_start",
      "web_agent_status",
      "web_agent_check_captcha",
      "web_agent_batch",
    ]);

    if (!Array.isArray(steps) || steps.length === 0) {
      return {
        ok: false,
        error:
          "steps is required — an array of { tool, args } objects, e.g. [{ tool: 'web_agent_navigate', args: { url } }, { tool: 'web_agent_extract', args: { selector: 'table tbody tr' } }]",
        batchable: Array.from(BATCHABLE),
      };
    }
    if (steps.length > MAX_BATCH_STEPS) {
      return {
        ok: false,
        error: `too many steps: ${steps.length} (max ${MAX_BATCH_STEPS}) — split into smaller batches`,
      };
    }

    const pf = getPrivacyFilter();
    pf.auditLog("batch_started", { steps: steps.length });

    // ---- Pass 1: validate the WHOLE plan before touching the page --------
    // A malformed or refused step anywhere aborts with zero side effects, so
    // the model never gets a half-run batch caused by a typo in step 9.
    for (let i = 0; i < steps.length; i++) {
      const raw = steps[i];
      const name = raw && raw.tool;
      if (!raw || typeof raw !== "object" || typeof name !== "string") {
        return {
          ok: false,
          error: `step ${i + 1} is malformed — expected { tool, args }`,
        };
      }
      if (REFUSED.has(name)) {
        const why =
          name === "web_agent_click"
            ? "clicks may be irreversible (Buy / Book / Submit / Pay) and are never run inside a batch. Run web_agent_confirm, then web_agent_click(force=true) as its own call."
            : `${name} controls the session or the HITL gate and must be its own call.`;
        return {
          ok: false,
          needs_confirm: name === "web_agent_click",
          stopReason: "refused_step",
          stoppedAt: i + 1,
          error: `step ${i + 1} (${name}) was not run: ${why}`,
        };
      }
      if (!BATCHABLE.has(name)) {
        return {
          ok: false,
          stopReason: "unknown_step",
          stoppedAt: i + 1,
          error: `step ${i + 1}: "${name}" is not batchable. Batchable tools: ${Array.from(BATCHABLE).join(", ")}`,
        };
      }
      if (!(name in AGENT_TOOLS) || typeof AGENT_TOOLS[name] !== "function") {
        // Listed as batchable but not actually implemented in this build.
        return {
          ok: false,
          stopReason: "unknown_step",
          stoppedAt: i + 1,
          error: `step ${i + 1}: "${name}" is not available in this build`,
        };
      }
      if (raw.args != null && (typeof raw.args !== "object" || Array.isArray(raw.args))) {
        return {
          ok: false,
          error: `step ${i + 1}: args must be an object (or omitted)`,
        };
      }
    }

    // ---- Pass 2: run in order, stop on first failure ---------------------
    const results = [];
    let stoppedAt = 0;
    let stopReason = null;
    for (const step of steps) {
      const index = results.length + 1;
      const t0 = Date.now();
      let res;
      try {
        res = await AGENT_TOOLS[step.tool](step.args || {});
      } catch (e) {
        console.warn(`[lane-b] web_agent_batch step "${step.tool}" threw: ${e && e.message}`);
        res = { ok: false, error: String((e && e.message) || e) };
      }
      stoppedAt = index;
      const ok = !!(res && res.ok !== false);
      results.push({
        step: index,
        tool: step.tool,
        ok,
        ms: Date.now() - t0,
        result: res,
      });
      if (!ok) {
        stopReason = "step_failed";
        break;
      }
    }

    pf.auditLog("batch_finished", { ran: stoppedAt, stopReason });

    const completed = stoppedAt === steps.length && !stopReason;
    // The caller mostly cares about the last step; surface it at the top so
    // it reads like a single call, with the full trail underneath.
    const last = results.length ? results[results.length - 1] : null;
    return {
      ok: completed,
      completed,
      ran: stoppedAt,
      total: steps.length,
      stopReason,
      last: last ? { tool: last.tool, result: last.result } : null,
      results,
    };
  };
};
