// r51 — Capability Confidence Mandate guard (Boss directive 2026-10-18)
// Root cause: LLM 有 automation tools 但話自己做唔到，叫 user 自己撳掣。
// Fix: context.js SELF-AWARENESS section 注入硬性反拒絕規則。
// 本 test 鎖死 mandate 五大元素，防止重構靜默剷走。
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "sdk", "self-awareness-block.js"); // [AME C448] mandate block moved with verbatim extraction (C265 precedent)
const src = fs.readFileSync(SRC, "utf8");

describe("r51 Capability Confidence Mandate", () => {
  it("G1: mandate 標題存在於 context.js", () => {
    expect(src).toContain("CAPABILITY CONFIDENCE MANDATE");
  });

  it("G2: 禁止話自己做唔到（反 blanket refusal）", () => {
    expect(src).toContain('DO NOT say "I can\'t"');
    expect(src).toContain("never a blanket refusal");
  });

  it("G3: 禁止叫 user 自己撳掣", () => {
    expect(src).toContain("NEVER tell the user to");
    expect(src).toContain("That is YOUR job");
  });

  it("G4: 列明真實工具名（唔係抽象描述）", () => {
    for (const t of [
      "mouse_click",
      "keyboard_type",
      "take_screenshot",
      "perceive",
      "a11y_snapshot",
      "web_navigate",
      "desktop_agent",
    ]) {
      expect(src).toContain(t);
    }
  });

  it("G5: attempt-before-refuse 規則", () => {
    expect(src).toContain("MUST first attempt it with your tools");
    expect(src).toContain("If you are unsure whether you can do something, TRY IT");
  });

  it("G6: mandate 喺 SELF-AWARENESS 區塊內（位置鎖定）", () => {
    const sa = src.indexOf("SELF-AWARENESS & PROACTIVE GUIDANCE");
    const mandate = src.indexOf("CAPABILITY CONFIDENCE MANDATE");
    expect(sa).toBeGreaterThan(-1);
    expect(mandate).toBeGreaterThan(sa);
    // mandate 唔好超過 SELF-AWARENESS 之後 3000 chars（確保喺同區塊）
    expect(mandate - sa).toBeLessThan(3000);
  });
});
