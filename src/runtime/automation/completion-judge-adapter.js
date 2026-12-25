/**
 * completion-judge-adapter.js — the model-backed judge for the automation
 * completion gate (W1222).
 * ─────────────────────────────────────────────────────────────────────────
 * WHY: W1222 added the goal-level completion gate to AutomationOrchestrator
 * (`judge` option / setJudge()), but nothing ever wired a judge — the gate
 * could never fire (found by the 2026-12-20 "landed but not activated" sweep).
 * This adapter supplies the missing model-backed judge.
 *
 * Contract (from orchestrator `_completionJudgeGate`):
 *   judge(ctx) -> { goalMet: true|false|null, reason }
 *   ctx = { rung, request, result, output }
 *   - only consulted when `request.goal` is a non-empty string (caller opts in)
 *   - a throw is FAIL-OPEN: the orchestrator reports the error and never blocks
 *
 * Cost: one small LLM call (~80 output tokens, temperature 0) ONLY when a
 * caller supplies a goal. Without a goal the orchestrator never calls us.
 *
 * Testability: generateText / selectModel / getConfig are injectable.
 *
 * License: YOY Proprietary
 */

"use strict";

const logger = require("../logger.js");

const MAX_GOAL_CHARS = 400;
const MAX_RESULT_CHARS = 700;
const MAX_REASON_CHARS = 300;

function _clip(v, n) {
  const s = typeof v === "string" ? v : v === undefined || v === null ? "" : String(v);
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/** Build the judge prompt from the orchestrator ctx. */
function buildJudgePrompt({ goal, rung, request, output }) {
  const rungKey = rung && rung.key ? String(rung.key) : "unknown";
  const action = request && request.action ? String(request.action) : "action";
  const target = request && request.target ? String(request.target) : "";
  return [
    "You are a strict completion judge for a desktop-automation step.",
    "",
    "GOAL: " + _clip(goal, MAX_GOAL_CHARS),
    "STEP: " + action + (target ? " -> " + _clip(target, 120) : "") + " (rung: " + rungKey + ")",
    "RESULT: " + _clip(output, MAX_RESULT_CHARS),
    "",
    "Did the RESULT actually achieve the GOAL? Answer with exactly two lines and nothing else:",
    "GOAL_MET|<true|false>",
    "REASON|<one short sentence>",
  ].join("\n");
}

/** Parse the judge's reply. Unparsable -> goalMet:null (fail-open, never blocks). */
function parseJudgeVerdict(text) {
  const raw = String(text || "");
  let goalMet = null;
  const m = raw.match(/GOAL_MET\s*\|\s*["']?(true|false)/i);
  if (m) goalMet = m[1].toLowerCase() === "true";
  if (goalMet === null) {
    const j = raw.match(/"goalMet"\s*:\s*["']?(true|false)/i);
    if (j) goalMet = j[1].toLowerCase() === "true";
  }
  const r = raw.match(/REASON\s*\|\s*([^\n]+)/i);
  let reason = r ? r[1].trim() : "";
  if (!reason) {
    reason = goalMet === true ? "judge: goal met" : goalMet === false ? "judge: goal not met" : "judge: no verdict";
  }
  return { goalMet, reason: _clip(reason, MAX_REASON_CHARS) };
}

/**
 * Build a model-backed judge function.
 *
 * @param {object} [deps]
 * @param {Function} [deps.getConfig]    () => decrypted config (with apiKeys)
 * @param {Function} [deps.generateText] injectable ai.generateText (tests)
 * @param {Function} [deps.selectModel]  injectable selectInternalModel (tests)
 * @param {object}   [deps.logger]       { debug? }
 * @returns {Function} judge(ctx) => Promise<{goalMet, reason}>
 */
function createLlmJudge(deps = {}) {
  const getConfig = typeof deps.getConfig === "function" ? deps.getConfig : () => null;
  const log = deps.logger || logger.module("CompletionJudge");
  const injectedGenerate = typeof deps.generateText === "function" ? deps.generateText : null;
  const injectedSelect = typeof deps.selectModel === "function" ? deps.selectModel : null;

  return async function judge(ctx) {
    const request = (ctx && ctx.request) || {};
    const goal = typeof request.goal === "string" ? request.goal.trim() : "";
    if (!goal) return { goalMet: null };

    const config = getConfig();
    if (!config || !Array.isArray(config.apiKeys) || config.apiKeys.length === 0) {
      throw new Error("completion judge: no API keys configured");
    }

    let generateText = injectedGenerate;
    if (!generateText) ({ generateText } = require("ai"));
    let model;
    if (injectedSelect) {
      model = injectedSelect(config);
    } else {
      const { selectInternalModel } = require("../sdk/providers");
      model = selectInternalModel(config);
    }

    const prompt = buildJudgePrompt({ goal, rung: ctx.rung, request, output: ctx.output });
    const res = await generateText({ model, prompt, maxOutputTokens: 80, temperature: 0 });
    const verdict = parseJudgeVerdict(res && res.text);
    if (typeof log.debug === "function") {
      const tag = verdict.goalMet === false ? "goal NOT met" : verdict.goalMet === true ? "goal met" : "no verdict";
      log.debug("[CompletionJudge] " + tag + ": " + _clip(verdict.reason, 120));
    }
    return verdict;
  };
}

module.exports = { createLlmJudge, parseJudgeVerdict, buildJudgePrompt };
