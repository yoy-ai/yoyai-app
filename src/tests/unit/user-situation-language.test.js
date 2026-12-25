"use strict";
/**
 * user-situation-registry — getLanguage() owns the user's language fact.
 *
 * WHY [i18n 2026-12-24]: the USAP snapshot carried identity, location, timezone
 * and businesses but NOT the language. The language only reached the prompt
 * through personality-prompt.js partLanguage() — so any prompt path that does
 * not run that builder (scheduled tasks, tool-only turns, other channels)
 * never learned what language the user speaks.
 *
 * These tests pin the new contract:
 *   1. getLanguage() renders USER LANGUAGE / USER SECOND LANGUAGE / LANGUAGE MODE
 *   2. language codes are resolved to readable names via language-names.js
 *   3. force vs auto mode wording is correct (incl. the langMode fallback rule)
 *   4. missing/absent inputs produce an empty string (never "undefined")
 *   5. getLanguage() never throws on garbage input (fail-open)
 *   6. system-prompt-builder delegates the language block to the registry
 */

const fs = require("fs");
const path = require("path");

const REG = path.join(__dirname, "../../runtime/sdk/user-situation-registry.js");
const BUILDER = path.join(__dirname, "../../runtime/sdk/system-prompt-builder.js");

describe("user-situation-registry — getLanguage() single owner", () => {
  it("renders the primary language as a readable name", () => {
    const reg = require(REG);
    const out = reg.getLanguage({ langPrimary: "zh-HK" });
    expect(out).toContain("USER LANGUAGE: Cantonese (Traditional Chinese) (zh-HK)");
    expect(out).toContain("LANGUAGE MODE:");
  });

  it("renders a secondary language when set and skips 'none'", () => {
    const reg = require(REG);
    const out = reg.getLanguage({ langPrimary: "en", langSecondary: "ja" });
    expect(out).toContain("USER SECOND LANGUAGE: Japanese (ja)");
    const none = reg.getLanguage({ langPrimary: "en", langSecondary: "none" });
    expect(none).not.toContain("USER SECOND LANGUAGE");
  });

  it("force mode vs auto mode wording", () => {
    const reg = require(REG);
    const forced = reg.getLanguage({ langPrimary: "zh-HK", langMode: "force" });
    expect(forced).toContain("always reply in the user's primary language");
    const auto = reg.getLanguage({ langPrimary: "zh-HK", langMode: "auto" });
    expect(auto).toContain("match the language of the user's message");
    // Fallback rule: non-English primary without an explicit mode defaults to force
    expect(reg.getLanguage({ langPrimary: "zh-HK" })).toContain("always reply");
    expect(reg.getLanguage({ langPrimary: "en" })).toContain("match the language");
  });

  it("adds the writing style when set", () => {
    const reg = require(REG);
    expect(reg.getLanguage({ langPrimary: "en", writingStyle: "au" })).toContain("WRITING STYLE: Australian English");
    expect(reg.getLanguage({ langPrimary: "en", writingStyle: "xx" })).not.toContain("WRITING STYLE");
  });

  it("returns an empty string when nothing is set (no 'undefined' leakage)", () => {
    const reg = require(REG);
    expect(reg.getLanguage()).toBe("");
    expect(reg.getLanguage({})).toBe("");
    expect(reg.getLanguage({ langSecondary: "none" })).toBe("");
  });

  it("never throws on garbage input (fail-open)", () => {
    const reg = require(REG);
    expect(() => reg.getLanguage(null)).not.toThrow();
    expect(() => reg.getLanguage("nope")).not.toThrow();
    expect(() => reg.getLanguage(42)).not.toThrow();
  });

  it("system-prompt-builder delegates the language block to the registry", () => {
    const src = fs.readFileSync(BUILDER, "utf8");
    expect(src).toContain('user-situation-registry").getLanguage(p)');
    expect(src).toContain("_usrLang");
  });
});
