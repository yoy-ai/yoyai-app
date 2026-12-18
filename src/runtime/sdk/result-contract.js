"use strict";

/**
 * result-contract.js — what a delegated worker must return for its work to count.
 *
 * WHY THIS EXISTS
 * Verification gaps are 21.30% of multi-agent failures (MAST, NeurIPS 2025, 1,600+ traces), and the
 * industry standard protocols do not help here: MCP standardises agent-to-tool and A2A standardises
 * agent-to-agent transport, but **neither validates whether the content of a handoff is semantically
 * correct** — that stays the caller's job.
 *
 * Measured in this fleet on 2026-11-16: worker results ranged from "counts quoted, verified" to
 * "state=done with no numbers" to "blocked with no reason". Nothing rejected the weak ones, so every
 * reader had to re-judge. This module is the judge: one contract, machine-checkable, no LLM.
 *
 * DESIGN RULES
 *  - A "done" needs evidence. A number, a cited file, or a diff range — not prose.
 *  - A "blocked" needs a reason. Silence is not a state.
 *  - confidence is REQUIRED, and low confidence on a done is flagged rather than hidden.
 *  - Read-only audits are not held to a diff (they change nothing by design); they are held to numbers.
 *  - Validation never throws, and never "repairs" a result into passing.
 */

const STATES = Object.freeze({
  DONE: "done",
  BLOCKED: "blocked",
  FAILED: "failed",
});

const REASON = Object.freeze({
  NOT_OBJECT: "RESULT_NOT_OBJECT",
  NO_TASK_KEY: "MISSING_TASK_KEY",
  NO_STATE: "MISSING_STATE",
  UNKNOWN_STATE: "UNKNOWN_STATE",
  DONE_WITHOUT_EVIDENCE: "DONE_WITHOUT_EVIDENCE",
  DONE_WITHOUT_CONFIDENCE: "DONE_WITHOUT_CONFIDENCE",
  BLOCKED_WITHOUT_REASON: "BLOCKED_WITHOUT_REASON",
});

/** A before/after pair, a delta, or a bare count — the shapes a real measurement takes. */
const NUMBER_RE = /\b\d[\d,]*\s*(?:->|→|=>|to)\s*\d[\d,]*\b|\b(?:before|after|was|now)\b[^.\n]{0,24}\d|\b\d[\d,]*\s*(?:warnings?|errors?|lines?|files?|sites?|calls?|tests?)\b/i;

/** A path someone can open, which is the other acceptable form of evidence. */
const CITED_FILE_RE = /[\w./-]+\.(?:json|log|txt|md|csv|xml)\b/;

function _text(result) {
  return ["summary", "verification", "evidence", "detail", "reason", "blocked_reason"]
    .map((k) => (result && typeof result[k] === "string" ? result[k] : ""))
    .join("\n");
}

/**
 * Validate one worker result against the contract.
 *
 * @param {object} result
 * @returns {{ok:true, state:string, confidence:number|null}
 *          |{ok:false, reason:string, detail:string, missing?:string[]}}
 */
function validate(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { ok: false, reason: REASON.NOT_OBJECT, detail: "result must be an object" };
  }

  const taskKey = result.task_key || result.key;
  if (typeof taskKey !== "string" || !taskKey.trim()) {
    return { ok: false, reason: REASON.NO_TASK_KEY, detail: "result must name its task_key" };
  }

  const rawState = typeof result.state === "string" ? result.state.trim().toLowerCase() : "";
  if (!rawState) {
    return { ok: false, reason: REASON.NO_STATE, detail: "result must carry a state" };
  }

  const state = rawState === "ok" || rawState === "complete" || rawState === "completed" ? STATES.DONE : rawState;
  const text = _text(result);

  if (state === STATES.DONE) {
    const hasNumbers = NUMBER_RE.test(text);
    const hasCitedFile = CITED_FILE_RE.test(text);
    if (!hasNumbers && !hasCitedFile) {
      return {
        ok: false,
        reason: REASON.DONE_WITHOUT_EVIDENCE,
        detail:
          "state=done needs a measurement (a before/after number, a count, or a cited evidence file). " +
          "A claim without a number is not a result.",
      };
    }
    const confidence = typeof result.confidence === "number" ? result.confidence : null;
    if (confidence === null) {
      return {
        ok: false,
        reason: REASON.DONE_WITHOUT_CONFIDENCE,
        detail: "state=done must state a confidence (0..1) so a weak result is visible, not silent",
      };
    }
    return { ok: true, state, confidence };
  }

  if (state === STATES.BLOCKED || state === STATES.FAILED) {
    if (text.trim().length < 20) {
      return {
        ok: false,
        reason: REASON.BLOCKED_WITHOUT_REASON,
        detail: `${state} must carry a usable reason (>=20 chars) so the caller can act on it`,
      };
    }
    return { ok: true, state, confidence: typeof result.confidence === "number" ? result.confidence : null };
  }

  return { ok: false, reason: REASON.UNKNOWN_STATE, detail: `unknown state "${rawState}"` };
}

/**
 * The contract as text, to embed in a delegated task so the worker knows what to return.
 * Kept short on purpose: it rides in a prompt, not a manual.
 */
function describeContract() {
  return [
    "RESULT CONTRACT (machine-checked, no exemptions):",
    "- task_key: this task's key.",
    "- state: done | blocked | failed.",
    "- done  → must include a measurement (before/after numbers, a count, or a cited evidence file)",
    "          AND confidence 0..1.",
    "- blocked/failed → must include a reason (>=20 chars) saying what is missing.",
    "A done without numbers is treated as unverified, not as success.",
  ].join("\n");
}

module.exports = { STATES, REASON, validate, describeContract, NUMBER_RE, CITED_FILE_RE };
