/**
 * [LaneB b21 2026-11-09 → re-anchored 2026-11-10] Pin tests — sdk ai-tail silent-catch fixes.
 *
 * REBASE NOTE (deliberate re-anchor, 2026-11-10): original PR also pinned
 * registry loader/lookup (providers:154/188) and segmenter construct failure
 * (multilingual-tokenizer:32). Those landed on main first via 366dff16e
 * (LaneB §5) with different seam names (__laneBRegistryLoadFailures /
 * __laneBSegmenterFallbackErrors) and are pinned by
 * src/tests/unit/laneb-sdk-helpers-tail-silent-catch.test.js — the duplicated
 * describe blocks were dropped here to avoid pinning a second, dead API shape.
 * What remains below is the ONLY genuinely-new fix in this PR:
 *   1. stream-error-normalizer:35 — unserializable error envelope counted +
 *      warn-once; "unknown stream error" literal unchanged (fail-open).
 * Plus two public-API fail-open pins for providers.normalizeApiModel (no seam
 * dependency — they hold regardless of which seam name wins).
 *
 * Zero-visibility-tax pins: happy paths drive NO warn and NO counter.
 * Warn assertions spy console.error/console.warn (module has no logger).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { normalizeStreamError, __laneBStreamErrorStats } = await import(
  "../../../src/runtime/sdk/stream-error-normalizer.js"
);
const providers = await import("../../../src/runtime/sdk/providers.js");

function noopLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

describe("[LaneB b21] stream-error-normalizer:35 — unserializable envelope", () => {
  let errSpy;
  beforeEach(() => {
    errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errSpy.mockRestore());

  it("circular error object (stringify throws) keeps the literal fail-open text", () => {
    const circular = { code: "insufficient_quota" };
    circular.self = circular;
    const r = normalizeStreamError({
      chunk: { error: circular },
      fullText: "",
      fullTextIsError: false,
      maskSecrets: (s) => s,
      friendlyError: (s) => `friendly:${s}`,
      logger: noopLogger(),
    });
    // fail-open pin: the literal must survive byte-identical
    expect(r.streamError).toContain("unknown stream error");
    // warn-once: first trigger in this process surfaces the lane warn
    const lane1 = errSpy.mock.calls.filter((c) => String(c[0]).includes("unserializable"));
    expect(lane1.length).toBe(1);
  });

  it("unserializable envelope is counted and warns exactly once across hits", () => {
    const circular = {};
    circular.self = circular;
    const before = __laneBStreamErrorStats().unserializableStreamErrorCount;
    for (let i = 0; i < 3; i++) {
      normalizeStreamError({
        chunk: { error: circular },
        fullText: "",
        fullTextIsError: false,
        maskSecrets: (s) => s,
        friendlyError: (s) => s,
        logger: noopLogger(),
      });
    }
    expect(__laneBStreamErrorStats().unserializableStreamErrorCount).toBe(before + 3);
    // warn-once is PER PROCESS: the flag was consumed by the first trigger,
    // so these 3 hits count but must NOT warn again (single-flight pinned)
    const lane = errSpy.mock.calls.filter((c) => String(c[0]).includes("unserializable"));
    expect(lane.length).toBe(0);
  });

  it("ZERO visibility tax: serializable quota envelope never warns", () => {
    const warnsBefore = __laneBStreamErrorStats().unserializableStreamErrorCount;
    const r = normalizeStreamError({
      chunk: { error: { message: "You exceeded your current quota", code: 429 } },
      fullText: "",
      fullTextIsError: false,
      maskSecrets: (s) => s,
      friendlyError: (s) => s,
      logger: noopLogger(),
    });
    expect(__laneBStreamErrorStats().unserializableStreamErrorCount).toBe(warnsBefore);
    expect(r.streamErrRetryable).toBe(true); // quota code still classifies
    expect(errSpy.mock.calls.filter((c) => String(c[0]).includes("unserializable")).length).toBe(0);
  });
});

describe("[LaneB b21] providers.normalizeApiModel — public-API fail-open pins", () => {
  it("legacy-map fail-open pin: unknown model id passes through unchanged", () => {
    const out = providers.normalizeApiModel("openai", "gpt-test-unknown-id");
    expect(out).toBe("gpt-test-unknown-id"); // fail-open, never throw
  });

  it("deepseek legacy alias still resolves without registry (fail-open path)", () => {
    const out = providers.normalizeApiModel("deepseek", "deepseek-chat");
    expect(typeof out).toBe("string");
    expect(out.length).toBeGreaterThan(0);
  });
});
