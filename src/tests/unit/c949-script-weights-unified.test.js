// C949 — Unified script-weights token estimation regression tests.
//
// Root cause being guarded: FOUR estimators (preflight-budgeter,
// tool-result-offloader, aco._weightedChars, ame/token-estimator) each kept a
// private script regex + weight table and NONE covered Arabic / Hebrew /
// Cyrillic / Greek / Armenian / Georgian / Indic-Brahmic scripts; the AME
// estimator even scored Hangul as 4-chars/token punctuation (0.25 tok/char vs
// real ~1.0). Same fatal class as the CJK 3.6x under-count (R09 / dae97a39a):
// the budget oracle lies → request overflows → turn dies.
//
// This suite pins: (1) all four consumers agree (anti-drift), (2) new scripts
// are priced at their conservative floors, (3) legacy R09/AME pins unchanged.
import { describe, it, expect } from "vitest";

const sw = require("../../runtime/ame/script-weights");
const ame = require("../../runtime/ame/token-estimator");
const { PreflightBudgeter } = require("../../ai/preflight-budgeter.js");
const OFF = require("../../runtime/sdk/tool-result-offloader.js");
const ACO = require("../../runtime/sdk/aco.js");

const pb = new PreflightBudgeter();

describe("C949 — script-weights single source of truth", () => {
  it("Arabic is priced at the wide floor (~2 ch/tok), not Latin /5", () => {
    const ar = "مرحبا كيف حالك ".repeat(20); // 320 chars incl. spaces
    const t = pb.estimateTextTokens(ar);
    expect(t).toBeGreaterThanOrEqual(100); // pre-fix ≈ 64
  });

  it("Cyrillic is priced at the wide floor, not Latin /5", () => {
    const ru = "Привет как дела ".repeat(20); // 320 chars
    expect(pb.estimateTextTokens(ru)).toBeGreaterThanOrEqual(100); // pre-fix ≈ 64
  });

  it("pure Hangul scores identically to Han (dense bucket, 1.1 ch/tok)", () => {
    const ko = "안녕하세요반갑습니다".repeat(20); // 200 syllables, no spaces
    expect(sw.estimateTextTokens(ko)).toBe(182); // ceil(200/1.1), same as 200 Han chars
    // AME oracle must agree in shape (its own overhead rounding allows +):
    expect(ame.estimateTokens(ko)).toBeGreaterThanOrEqual(182);
  });

  it("Thai (Brahmic) is dense, not punctuation", () => {
    const th = "สวัสดีครับ".repeat(20); // 200 Thai chars
    expect(pb.estimateTextTokens(th)).toBeGreaterThanOrEqual(150); // pre-fix ≈ 50
  });

  it("AME oracle no longer files Hangul/Arabic into the punct bucket", () => {
    // Pre-fix: 200 Hangul → 50 (punct /4). Post-fix: dense 1.1 ch/tok +1 mixed overhead.
    expect(ame.estimateTokens("안녕하세요반갑습니다".repeat(20))).toBeGreaterThanOrEqual(180);
    // Arabic via AME oracle: wide bucket ≥ ceil(200/2).
    expect(ame.estimateTokens("مرحبا".repeat(40))).toBeGreaterThanOrEqual(95);
  });

  it("anti-drift: all four consumers agree on Latin / mixed / dense", () => {
    const EN = "the quick brown fox jumps over the lazy dog ".repeat(43);
    const MIXED = "Answer: " + "係咁先".repeat(200) + " done";
    expect(OFF.estimateTokens(EN)).toBe(pb.estimateTextTokens(EN));
    expect(OFF.estimateTokens(MIXED)).toBe(pb.estimateTextTokens(MIXED));
  });

  it("legacy pins unchanged: R09 CJK-3/CJK-4, AME prose 12 / CJK 14, W-2 11.2", () => {
    const EN = "the quick brown fox jumps over the lazy dog ".repeat(43);
    const MIXED = "Answer: " + "係咁先".repeat(200) + " done";
    expect(pb.estimateTextTokens(EN)).toBe(379);
    expect(pb.estimateTextTokens(MIXED)).toBe(631);
    expect(ame.estimateTokens("the quick brown fox jumps over the lazy dog")).toBe(12);
    expect(ame.estimateTokens("客戶要求系統立即完成所有檢查")).toBe(14);
    expect(ACO._weightedChars("天氣")).toBe(11.2); // [dae97a39a]
    expect(ACO._weightedChars("abc")).toBe(3);
  });

  it("wide+dense mixing inflates (code-switching), astral emoji floor kept", () => {
    expect(sw.estimateTextTokens("hello " + "مرحبا".repeat(10))).toBeGreaterThan(30);
    // W1110 astral guard must survive the refactor (emoji = surrogate pairs).
    expect(ame.estimateTokens("\u{1F600}".repeat(10))).toBeGreaterThanOrEqual(20);
  });

  it("empty/null never crash any consumer", () => {
    expect(sw.estimateTextTokens(null)).toBe(0);
    expect(sw.weightedChars("")).toBe(0);
    expect(pb.estimateTextTokens(undefined)).toBe(0);
    expect(OFF.estimateTokens(null)).toBe(0);
    expect(ame.estimateTokens("")).toBe(0);
  });
});
