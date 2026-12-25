"use strict";

/**
 * completion-gate.js — "never end a turn mid-task" (Boss directive 2026-10-29)
 *
 * PROBLEM (Boss, repeated over months, both DeepSeek and GLM eras):
 *   YOY agents work for a while, then go quiet mid-task. Nothing is broken and
 *   the process is alive — the RUN simply ended. The user has to type
 *   "hi" / "continue" / "請繼續" before the agent moves again.
 *
 * ROOT CAUSE (code-level, verified):
 *   agent.js stopWhen ends the run on
 *       `noTools && hasContent && cleanStop`
 *   i.e. the model writes one text message with no tool call and finishReason
 *   "stop" → the harness declares the turn finished. There is NO check that the
 *   task was actually completed. Text-only replies that are *narration* or a
 *   *plan* end the run just as cleanly as a real final answer.
 *
 *   Existing mitigation is narrow: dangling-lead-in (regex over the LAST LINE)
 *   and post-tool-narration (only fires when the immediately previous step had
 *   tool calls, and only under 600 chars). Everything else falls through and
 *   the agent sits idle.
 *
 * FIX (this module):
 *   Before honouring a natural stop, ask one question: "was the work actually
 *   finished?" If the run used tools, the last text carries no completion
 *   marker, and the continuation budget is not exhausted → keep going, and tell
 *   the model to explicitly declare `TASK COMPLETE` when it is genuinely done.
 *
 *   That explicit self-declaration is the whole trick: it makes the terminating
 *   condition observable instead of inferred. A model that is finished says so
 *   (and stops next step); a model that was only narrating keeps working.
 *
 * SAFETY:
 *   - Only task-like runs (>= 2 steps AND at least one tool call) are eligible,
 *     so plain Q&A and chit-chat are never extended.
 *   - Bounded by the caller's continuation budget (MAX_AUTO_CONTINUE), so a
 *     confused model cannot loop forever — worst case it costs a few steps.
 *   - Pure decision function: no state, no side effects, no console output.
 *
 * CONTRACT: returns null (no opinion) or
 *   { count:number, nudge:string, log:string }
 * The caller owns the budget variable, the warn line and `return false`.
 */

// Markers that mean "the model is telling us it is finished".
// English + Chinese/Cantonese — YOY agents answer Boss in mixed language and a
// marker list that only knew English was part of the original blind spot.
const COMPLETION_MARKERS =
  /(?:TASK[ _-]?COMPLETE|✅\s*(?:完成|done)|(?:^|\n)\s*(?:總結|小結|結論)\s*[:：]|全部完成|已完成|已經完成|做完|搞掂|搞掂晒|all done|task (?:is )?complete|everything (?:is )?(?:done|complete)|finished successfully|here(?:'s| is) (?:the )?(?:summary|final))/i;

// Language that means "I still intend to work" — the classic stall signature.
const UNFINISHED_MARKERS =
  /(?:let me|i'?ll (?:now|go)|i will (?:now|go)|next,? i|now i(?:'| a)m going to|i'?m going to|going to (?:check|run|look|fix|try)|下一步|接下來|跟住|我而家|我依家|我現在|我即刻|我馬上|我立即|等我|讓我|我會|我試|我睇|我需要|仲要|還要|然後|跟住做|繼續)/i;

// [w1218 2026-12-17] NEXT-STEP OFFER — a question that offers to carry on with
// the same task ("要唔要我即刻去查…？" / "Shall I proceed?" / "Want me to fix it?").
// Boss directive: Mac agents were ending runs after ~15 tool calls with an
// offer-question, while the Windows agent on the SAME model ran 35–93 tool
// calls per turn. The old blanket "a question ends the turn" exemption treated
// the offer as if it were a question only the user can answer. It is not: the
// agent is offering to do the next step itself. Auto-continue, and let the
// model either act or declare "WAITING FOR USER: <question>" if it truly needs
// a human decision (ambiguity / destructive / external action).
const NEXT_STEP_OFFER =
  /(?:要唔要我|要我(?:即刻|而家|馬上|跟住|幫你|同你|繼續|照做|照咁做|開始|去)|好唔好我|shall i\b|should i\b|shall we\b|want me to\b|would you like me to\b|do you want me to\b|ok(?:ay)? to (?:proceed|go ahead|continue)|ready to (?:proceed|continue))/i;

// The model can stop legitimately by declaring it is waiting on the user.
// This is the explicit escape hatch that replaces the old implicit "? = stop".
const WAITING_FOR_USER = /WAITING[ _-]?FOR[ _-]?USER/i;

/**
 * @param {object} p
 * @param {Array}  p.steps                 all streamed steps so far (AI SDK v6)
 * @param {number} p.autoContinueCount     continuations already spent this run
 * @param {number} p.maxAutoContinue       budget for this run
 * @param {string} [p.reason]              caller label, used only in the log line
 * @returns {{count:number, nudge:string, log:string}|null}
 */
/**
 * [w1221 2026-12-21] A reply that visibly stopped mid-thought: ellipsis tail
 * ("…" / "..."), dangling punctuation (： ， 、 , ; ;), an unclosed code fence, or a
 * markdown heading with no body. Long replies are otherwise exempt from the
 * gate (cost guard) — that exemption is exactly what swallowed the 2026-12-21
 * mid-task stalls, so truncation is checked independently of reply length.
 */
function _endsMidThought(text) {
  const t = String(text || "").trimEnd();
  if (!t) return false;
  if (/(?:…|\.{3})$/.test(t)) return true;
  if (/[:：，、,;；\-–—]$/.test(t)) return true;
  if ((t.match(/```/g) || []).length % 2 === 1) return true;
  const lastLine = t.split("\n").pop() || "";
  if (/^\s{0,3}#{1,6}\s+\S/.test(lastLine)) return true;
  return false;
}

function planCompletionGate({ steps, autoContinueCount, maxAutoContinue, reason }) {
  // [2026-12-24 ROOT FIX — Hugo "one sentence then stopped"] A zero-tool single
  // step that says "收到，Boss。我即刻由磁碟…" is an EMPTY PROMISE: the model narrated
  // an action and ended the turn (steps=1, no tools) — the old gate required
  // steps>=2 AND a tool call, so it returned null and the turn died after one
  // sentence. Narration with explicit work-intent now extends even at step 1.
  if (!Array.isArray(steps) || steps.length < 1) return null;
  if (!(autoContinueCount < maxAutoContinue)) return null;

  const usedTools = steps.some((s) => (s?.toolCalls?.length || 0) > 0);

  const last = steps[steps.length - 1];
  if (!last) return null;
  const text = (last.text || "").trim();
  if (!text) return null; // empty text is handled by the other guards

  // The model already told us it is finished — honour it.
  if (COMPLETION_MARKERS.test(text)) return null;

  // Explicit "I am waiting on the user" declaration also ends the turn.
  if (WAITING_FOR_USER.test(text)) return null;

  // Asking the user a genuine question is a legitimate end of turn — never
  // override it. An OFFER to continue the work ("要唔要我即刻去查？") is not a
  // genuine question: [w1218 2026-12-17] the agent is offering its own next
  // step, so keep going instead of waiting for a "continue".
  const isQuestion = /[?？]\s*$/.test(text);
  const isOffer = NEXT_STEP_OFFER.test(text);
  if (isQuestion && !isOffer) return null;

  // Explicit intent to keep working = classic stall signature, any length.
  // Otherwise only ULTRA-SHORT replies (<150 chars) are treated as narration:
  // a short but complete answer to a tool-backed question is a real answer, and
  // extending those would cost an extra model call on every Q&A turn.
  // [w1221 2026-12-21] TRUNCATED-REPLY signature. Boss's 21:10 / 21:25 stalls: a
  // tool-backed run ended with a LONG report that stopped mid-thought
  // ("...閸門命中率（真 log …"). The gate never saw it because
  // `looksLikeNarration` is capped at <150 chars, so every long non-completion
  // reply was treated as a final answer. Measured on the live log:
  // Completion gate fired 6 times in 861 provider calls (0.7%).
  const endsMidThought = _endsMidThought(text);
  const saysUnfinished = UNFINISHED_MARKERS.test(text) || isOffer || endsMidThought;
  const looksLikeNarration = text.length < 150;

  // Zero-tool turns are only extended on an EXPLICIT promise to work (never plain
  // Q&A, never just because the reply is short). Single-step + no tools + work
  // intent = the exact "one sentence then stopped" stall.
  if (!usedTools && !saysUnfinished) return null;
  if (!saysUnfinished && !looksLikeNarration) return null;

  const count = autoContinueCount + 1;
  const nudge =
    "[Harness] You have not declared this task complete, and your last message was a " +
    "narration or plan rather than a delivered result. " +
    // [#919 fix 2026-11-06] The old nudge said "continue working NOW with your
    // next tool call" unconditionally — when the deliverables were ALREADY
    // produced (e.g. a report file created and relayed), agents obeyed the
    // letter of the nudge and regenerated a NEW "final" variant each pass
    // (Fay Tokyo report: 9 near-identical final .docx in 13 minutes). The
    // nudge must make the completion branch the FIRST and cheapest action.
    "If the task's deliverables are already produced and delivered (files sent, " +
    'answers given), reply NOW with the single line "TASK COMPLETE" and a short ' +
    "summary of what you delivered — do NOT regenerate, re-deliver, or 'improve' " +
    "already-delivered work. " +
    "Only if genuine work remains, continue with your next tool call — act, do not " +
    'describe. When finished, reply with "TASK COMPLETE" plus a short summary. ' +
    (isOffer
      ? "Your last message ended with a question OFFERING the next step. The user did not " +
        "ask to be consulted about routine steps: if the next step is part of the task and " +
        "is NOT destructive (no delete / payment / external send), DO IT NOW without asking. " +
        'If you truly need the user\'s decision, reply with one line: "WAITING FOR USER: <question>" ' +
        "and stop. "
      : "") +
    `(auto-continue ${count}/${maxAutoContinue}` +
    `${reason ? `, ${reason}` : ""})`;

  return {
    count,
    nudge,
    log:
      `[SDK:Agent] Completion gate — no completion marker in ${text.length}-char reply ` +
      `(${saysUnfinished ? "unfinished intent" : "short narration"}). ` +
      `Auto-continuing (${count}/${maxAutoContinue}).`,
  };
}

module.exports = {
  planCompletionGate,
  _endsMidThought,
  COMPLETION_MARKERS,
  UNFINISHED_MARKERS,
  NEXT_STEP_OFFER,
  WAITING_FOR_USER,
};
