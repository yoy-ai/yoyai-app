/**
 * P3-46 — the three plan-cap classifiers must agree (drift guard)
 *
 * 2026-10-28: "You have reached the 7-day usage limit" was classified retryable
 * by agent-helpers.isRetryableProviderError but NOT by the stream-error
 * classifier nor by the S1 delivery decision. Result: the turn died with the
 * friendly quota bubble instead of failing over to the funded DeepSeek key.
 *
 * The three regexes are hand-maintained duplicates spread across AME-extracted
 * modules (deliberately not merged — each has slightly different scope), so this
 * test pins the shared plan-cap corpus: any future wording added to one must be
 * added to all three, or the fleet stalls again.
 */
const { isRetryableProviderError } = require("../../runtime/sdk/agent-helpers");
const { normalizeStreamError } = require("../../runtime/sdk/stream-error-normalizer");
const { applyS1StreamDelivery } = require("../../runtime/sdk/s1-stream-delivery");

const PLAN_CAP_MESSAGES = [
  "Failed after 4 attempts. Last error: You have reached the 7-day usage limit. You can continue using it after 2026-10-28 21:50:00.",
  "You have reached your weekly usage limit.",
  "usage_limit_reached",
  "Insufficient Balance (request_id: 6ebe9592)",
  "You exceeded your current quota, please check your plan and billing details",
  "Rate limit reached for requests",
];

const noopLogger = { debug() {}, warn() {}, info() {}, error() {} };

function streamClassifierSays(machineMessage) {
  return normalizeStreamError({
    chunk: { error: { message: machineMessage } },
    fullText: "",
    fullTextIsError: false,
    maskSecrets: (s) => s,
    friendlyError: (m) => `Error: ${m}`,
    logger: noopLogger,
  }).streamErrRetryable;
}

function s1SaysCascade(machineMessage) {
  const out = applyS1StreamDelivery({
    streamError: machineMessage,
    toolsUsed: [],
    fullText: "",
    fullTextIsError: false,
    friendlyError: (m) => `Error: ${m}`,
    logger: noopLogger,
  });
  return typeof out.throwMessage === "string" && /Rate limit during streaming/.test(out.throwMessage);
}

describe("P3-46 plan-cap classifier parity", () => {
  it.each(PLAN_CAP_MESSAGES)("all three classifiers cascade: %s", (msg) => {
    expect(isRetryableProviderError(msg)).toBe(true);
    expect(streamClassifierSays(msg)).toBe(true);
    expect(s1SaysCascade(msg)).toBe(true);
  });

  it("S1 still delivers (not cascades) once real work exists", () => {
    const out = applyS1StreamDelivery({
      streamError: "You have reached the 7-day usage limit.",
      toolsUsed: [{ name: "shell_exec" }],
      fullText: "",
      fullTextIsError: false,
      friendlyError: (m) => `Error: ${m}`,
      logger: noopLogger,
    });
    expect(out.throwMessage).toBeNull();
  });
});
