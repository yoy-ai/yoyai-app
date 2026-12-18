/**
 * [LaneB 2026-11-10 §5] Pin tests — sdk helpers tail silent-catch batch.
 *
 * 1. multilingual-tokenizer.js:32 — locale Segmenter failure: counted +
 *    warn-once, zh fallback still segments (fail-open pinned).
 * 2. prepare-step-loop-nudges.js:42 — unserializable args: counted per call +
 *    warn-once, identical-tool nudge STILL fires (fail-open pinned).
 * 3. tool-result-offloader.js:87 — unserializable messages: counted +
 *    warn-once, estimate still returns sys-only tokens (fail-open pinned).
 * 4. providers.js:154 + tool-state.js:188 — optional require guards whose
 *    failure path cannot be triggered without mocking the module loader
 *    itself; counter + warn-once are SOURCE-pinned (b26 precedent).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require2 = createRequire(import.meta.url);
const srcRoot = path.resolve(__dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(srcRoot, rel), "utf8");

function freshRequire(p) {
  const resolved = require2.resolve(path.join(srcRoot, p));
  delete require2.cache[resolved];
  return require2(resolved);
}

let warnSpy = null;
beforeAll(() => { warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterAll(() => { warnSpy.mockRestore(); });

describe("[LaneB §5] multilingual-tokenizer:32 — segmenter zh fallback", () => {
  it("counts + warns once, zh fallback still segments (fail-open pinned)", () => {
    const RealSegmenter = Intl.Segmenter;
    // throw-once: first construction fails, the catch's zh-fallback retry succeeds
    let constructions = 0;
    try {
      Intl.Segmenter = function (locale, opts) {
        constructions += 1;
        if (constructions === 1) throw new RangeError("transient segmenter failure in test harness");
        return new RealSegmenter(locale, opts);
      };
      const tok = freshRequire("src/runtime/sdk/multilingual-tokenizer.js");
      const out1 = tok.tokenize("你好世界");
      const out2 = tok.tokenize("测试数据");
      // fail-open pinned: zh fallback produced word segmentation, not null/crash
      expect(Array.isArray(out1)).toBe(true);
      expect(out1.join("")).toBe("你好世界");
      expect(Array.isArray(out2)).toBe(true);
      // swallow made visible: warned exactly ONCE, counted exactly ONCE
      const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("[MultilingualTokenizer] Intl.Segmenter"));
      expect(warns.length).toBe(1);
      expect(String(warns[0][0])).toContain("zh segmentation");
      expect(tok.__laneBSegmenterFallbackErrors()).toBe(1);
      // second tokenize hit the cache — no further construction attempts
      expect(constructions).toBe(2);
    } finally {
      Intl.Segmenter = RealSegmenter;
    }
  });
});

describe("[LaneB §5] prepare-step-loop-nudges:42 — fingerprint degradation", () => {
  it("counts per call + warns once, identical-tool nudge STILL fires (fail-open pinned)", () => {
    const nudges = freshRequire("src/runtime/sdk/prepare-step-loop-nudges.js");
    const circular = {}; circular.self = circular;
    const mkSteps = () => Array.from({ length: 8 }, () => ({
      toolCalls: [{ toolName: "shell_exec", input: circular }],
    }));
    // [2026-11-11 re-anchor] API evolved in 0c4813a31: __laneBFingerprintFailures()
    // → __laneBNudgeStats().fingerprintSerializeFailures (same counter, stats shape).
    const before = nudges.__laneBNudgeStats().fingerprintSerializeFailures;
    const r1 = nudges.detectTrueRepeatNudge(mkSteps(), 9);
    const r2 = nudges.detectTrueRepeatNudge(mkSteps(), 10);
    // fail-open pinned: degraded fingerprints (tool name only) still detect the loop
    expect(r1).toBeTruthy();
    expect(String(r1)).toContain("IDENTICAL");
    expect(r2).toBeTruthy();
    // 8 toolCalls per call × 2 calls = 16 counted degradations
    expect(nudges.__laneBNudgeStats().fingerprintSerializeFailures - before).toBe(16);
    const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("[laneB] detectTrueRepeatNudge: tool input not serializable"));
    expect(warns.length).toBe(1);
  });
});

describe("[LaneB §5] tool-result-offloader:87 — estimate excludes messages", () => {
  it("counts + warns once, sys-only estimate still returned (fail-open pinned)", () => {
    const off = freshRequire("src/runtime/sdk/tool-result-offloader.js");
    const circular = {}; circular.self = circular;
    // [2026-11-11 re-anchor] API evolved in 0c4813a31: __laneBEstimateFailErrors()
    // → __laneBOffloaderStats().unserializableMessageFailures (same counter, stats shape).
    const before = off.__laneBOffloaderStats().unserializableMessageFailures;
    const r1 = off.estimateRequestTokens("system prompt text", circular);
    const r2 = off.estimateRequestTokens("system prompt text", circular);
    // fail-open pinned: sys half still estimated (non-zero), no throw
    expect(r1).toBeGreaterThan(0);
    expect(r2).toBe(r1);
    expect(off.__laneBOffloaderStats().unserializableMessageFailures - before).toBe(2);
    const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("[laneB] estimateRequestTokens: messages not JSON-serializable"));
    expect(warns.length).toBe(1);
    expect(String(warns[0][0])).toContain("under-count");
  });
});

describe("[LaneB §5] providers:154 / tool-state:188 — optional require guards (source-pinned)", () => {
  it("providers registry-loader failure: counter + warn-once wired", () => {
    const src = read("src/runtime/sdk/providers.js");
    expect(src).toContain("_registryLoadFailures += 1");
    expect(src).toContain("[SDK:Providers] ai-model-registry loader unavailable");
    expect(src).toContain("apiName overrides inactive");
    const prov = freshRequire("src/runtime/sdk/providers.js");
    expect(typeof prov.__laneBRegistryLoadFailures).toBe("function");
    // healthy path: loader present → counter stays 0, no warn
    expect(prov.__laneBRegistryLoadFailures()).toBe(0);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("[SDK:Providers]"))).toBe(false);
  });
  it("tool-state AME facade bind failure: counter + warn-once wired", () => {
    const src = read("src/runtime/sdk/tool-state.js");
    // [2026-11-11 re-anchor] API evolved in 0c4813a31: _ameFacadeBindFailures
    // → _ameBindFailures, warn tag [ToolState] → [laneB] (same counter+warn-once contract).
    expect(src).toContain("_ameBindFailures += 1");
    expect(src).toContain("[laneB] rebindAmeFacade: AME module require/createAME threw");
    expect(src).toContain("mission tools degraded");
    const ts = freshRequire("src/runtime/sdk/tool-state.js");
    expect(typeof ts.__laneBAmeFacadeStats).toBe("function");
  });
});
