"use strict";

/**
 * selftest — empty-answer-recovery.js + empty-response-guard.js
 * Run: node tests/empty-answer-recovery.selftest.js
 *
 * [2026-12-21] The 2026-12-21 audit found the "empty after tool use" predicate
 * written twice (guard + recovery). It is now owned once by
 * empty-answer-recovery.js; this file fails loudly if the two ever disagree
 * again, and pins the recovery contract (bounded to ONE re-ask).
 */
const assert = require("assert");
const path = require("path");

const sdk = path.join(__dirname, "..", "runtime", "sdk");
const { isEmptyAfterToolUse, shouldRecoverEmptyAnswer, recoveryNudge, EMPTY_ANSWER_RECOVERY_MAX } = require(
  path.join(sdk, "empty-answer-recovery"),
);
const { buildEmptyResponseFallback } = require(path.join(sdk, "empty-response-guard"));
const { STALLED } = require(path.join(sdk, "user-facing-failure"));

let n = 0;
function t(name, fn) {
  fn();
  n++;
  console.log("  ok", name);
}

// ── predicate (single owner) ───────────────────────────────────────────────
t("empty text + tools used -> true", () =>
  assert.strictEqual(isEmptyAfterToolUse({ fullText: "   ", toolsUsed: ["read_file"] }), true),
);
t("null fullText tolerated", () => assert.strictEqual(isEmptyAfterToolUse({ fullText: null, toolsUsed: ["x"] }), true));
t("text present -> false", () => assert.strictEqual(isEmptyAfterToolUse({ fullText: "hi", toolsUsed: ["x"] }), false));
t("no tools -> false", () => assert.strictEqual(isEmptyAfterToolUse({ fullText: "", toolsUsed: [] }), false));

// ── recovery decision ─────────────────────────────────────────────────────
const base = {
  fullText: "",
  toolsUsed: ["read_file"],
  streamError: null,
  aborted: false,
  consecutiveErrorSteps: 0,
  errorLoopThreshold: 3,
};
t("re-asks on a plain empty answer", () => assert.strictEqual(shouldRecoverEmptyAnswer(base), true));
t("never re-asks on stream error", () =>
  assert.strictEqual(shouldRecoverEmptyAnswer({ ...base, streamError: new Error("x") }), false),
);
t("never re-asks when aborted", () => assert.strictEqual(shouldRecoverEmptyAnswer({ ...base, aborted: true }), false));
t("never re-asks when error-loop reached", () =>
  assert.strictEqual(shouldRecoverEmptyAnswer({ ...base, consecutiveErrorSteps: 3 }), false),
);
t("bounded to ONE re-ask", () => assert.strictEqual(EMPTY_ANSWER_RECOVERY_MAX, 1));
t("nudge text present", () => assert.ok(recoveryNudge().length > 40));

// ── guard = last resort, must agree with the same predicate ───────────────
t("guard paints the honest line when still empty", () =>
  assert.strictEqual(
    buildEmptyResponseFallback({
      fullText: "",
      toolsUsed: ["read_file"],
      _consecutiveErrorSteps: 0,
      ERROR_LOOP_THRESHOLD: 3,
    }),
    STALLED,
  ),
);
t("guard leaves real text untouched", () =>
  assert.strictEqual(
    buildEmptyResponseFallback({
      fullText: "answer",
      toolsUsed: ["read_file"],
      _consecutiveErrorSteps: 0,
      ERROR_LOOP_THRESHOLD: 3,
    }),
    "answer",
  ),
);
t("guard leaves empty-without-tools untouched", () =>
  assert.strictEqual(
    buildEmptyResponseFallback({ fullText: "", toolsUsed: [], _consecutiveErrorSteps: 0, ERROR_LOOP_THRESHOLD: 3 }),
    "",
  ),
);

console.log(`\nPASS ${n}/${n}`);
