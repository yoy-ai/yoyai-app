/**
 * [AME Cycle 306] Phase 2 post-response triggers — extracted VERBATIM from
 * agent.js L2410-2499 (setImmediate body of the Phase 2 block).
 * Factory form: ({ p2, dataDir, scm, fullText, text, plan, toolsUsed,
 * toolResultDigest, logger }) => void — zero this-deps (C288/C289 precedent).
 * Caller keeps the >=100-char gate + 60s rate limiter; this module owns the
 * async fire-and-forget chain: failure detection -> hub mirror -> reflection
 * pattern extraction -> outcome learning -> lesson extraction -> importance
 * scoring. Best-effort: Phase 2 must never block the response.
 */
"use strict";

const { notifyLearningEvent } = require("./learning-event-bridge"); // same module-level import as agent.js
const { _extractLessonEssence, _mirrorLearningToHub } = require("./agent-helpers");

function firePhase2Triggers(ctx) {
  const { p2, dataDir, scm, fullText, text, plan, toolsUsed, toolResultDigest, logger } = ctx;
  setImmediate(async () => {
    try {
      // Failure detection — only if the response contains error indicators.
      // [2026-12-09] Tag the reply as what it is: detectFailure() ignores
      // assistant_reply because a reply that mentions a fixed crash is not a
      // failure. Real failures still arrive through tool signals below.
      const failure = p2.failureDetector.detectFailure(fullText, { source: "assistant_reply" });
      if (failure) {
        await p2.failureDetector.captureFailure(failure);
        logger.debug(`[SDK:Agent] Phase 2: failure captured (${failure.type})`);
        notifyLearningEvent("failure", { type: failure.type, severity: failure.severity });
        // Boss directive 2026-09-19: mirror failures to the shared hub so
        // other agents do not rediscover the same bug.
        _mirrorLearningToHub(
          dataDir,
          "failure",
          (failure.type || "failure") + " (" + (failure.severity || "medium") + ")",
          String(failure.description || ""),
        );
        // P0 FIX: Feed failure to reflection engine for pattern extraction
        try {
          const { extractPattern, loadPatterns, savePatterns } = require("../loop-engine/reflection");
          const patterns = loadPatterns(dataDir);
          const issue = {
            dimension: failure.type,
            severity: failure.severity === "critical" || failure.severity === "high" ? "high" : "medium",
            detail: (failure.description || "Unknown failure").slice(0, 200),
          };
          const updated = extractPattern([issue], patterns);
          savePatterns(dataDir, updated);
        } catch (_) {
          /* non-fatal */
        }
      }
      // Lesson extraction - only for complex tasks with tool usage
      if (plan?.complexity === "complex" && toolsUsed && toolsUsed.length > 0) {
        const _outcomeRecorded = p2.outcomeLearning.record({
          task: text,
          result: fullText,
          evidence: toolResultDigest,
          tags: ["task_outcome"],
        });
        if (_outcomeRecorded) logger.debug("[SDK:Agent] Outcome stored in workspace KNOWLEDGE.md");
        // [R10-F003 2026-10-09] Derive success from the REAL failure signal.
        // Hardcoded `success: true` recorded failed tasks as success lessons —
        // error-fixing evidence got promoted as a "winning formula".
        // Acceptance contract: 無證據不當成功經驗 / 錯誤結果升格規則.
        // [2026-12-09] `failure` above can no longer come from the assistant
        // reply (see detectFailure). The real signal is the digest: a tool that
        // threw carries `success:false` on its entry. Without this, every turn
        // whose tool failed but whose reply stayed calm was filed as a success.
        const _toolFailed = Array.isArray(toolResultDigest) && toolResultDigest.some((t) => t && t.success === false);
        const _lesson = await p2.lessonExtractor.extractLesson(text, {
          success: !failure && !_toolFailed,
          solution: _extractLessonEssence(fullText),
          toolsUsed: toolsUsed.map((t) => t.name || t).join(", "),
          toolResults: toolResultDigest.slice(0, 6),
        });
        logger.debug(`[SDK:Agent] Phase 2: lesson extracted`);
        // [2026-09-13] Notify with the LESSON content, not the user's own
        // message — and only when a real lesson survived the quality gate.
        if (_lesson && _lesson.content) {
          notifyLearningEvent("lesson", { summary: String(_lesson.content).slice(0, 100) });
        }
        if (_lesson && _lesson.content) {
          // Boss directive 2026-09-19: mirror durable lessons to the shared
          // hub so ALL HQ agents benefit from what this agent learned.
          _mirrorLearningToHub(
            dataDir,
            "lesson",
            String(text || "lesson").slice(0, 80),
            String(_lesson.content).slice(0, 4000),
          );
        }
      }
      // [P4 FIX] Importance scoring - wire it so scores are actually produced
      // Previously: ImportanceScorer instantiated but scoreMessage() never called
      if (scm?.importanceScorer && fullText.trim()) {
        try {
          const score = await scm.importanceScorer.scoreMessage({
            content: fullText.slice(0, 2000),
            turnIndex: 0,
            totalTurns: 1,
          });
          if (score !== null && global.YOY_DEBUG) {
            logger.debug(`[SDK:Agent] Importance score: ${score.toFixed(2)}`);
          }
        } catch (_) {
          /* non-fatal */
        }
      }
      // NOTE: MilestoneDetector intentionally NOT re-enabled — was primary spam source.
      // Its regex triggers ("done", "fixed", "completed") fire on every AI response.
    } catch (_) {
      /* non-fatal — Phase 2 must never block the response */
    }
  });
}

module.exports = { firePhase2Triggers };
