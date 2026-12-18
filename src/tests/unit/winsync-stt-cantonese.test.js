/**
 * [2026-12-03] Boss-reported Cantonese STT bug: "講廣東話，佢好似聽咗另一啲嘢" and sometimes "not available".
 *
 * Two defects found with live experiments:
 *  1. STT language resolution ignored the UI language — `personality.langPrimary || "en"` — so any instance
 *     without a personality language fed Cantonese audio through `-l en` and whisper returned the English
 *     TRANSLATION of the sentence.
 *  2. The translation guard only rejected ≥95%-ASCII output, so English carrying digits/punctuation slipped
 *     through and was pasted into the chat as if the user had said it.
 *
 * Measured on this machine with the shipped ggml-medium model, same Cantonese clip:
 *   -l zh  → 今天天氣很好,我想去飲茶食點心      (correct)
 *   -l yue → "The weather is good today…"      (translation — never send yue)
 *   -l en  → English translation                (what a wrong language setting produces)
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const t = require(path.join(ROOT, "src/ipc/stt-local-transcribe.js")).__testables;

describe("translation guard: a Chinese clip must never come back as English", () => {
  it("pure English from the alt pass is rejected", () => {
    expect(t._guardTranslation("zh", "en", "The weather is good today, I want to drink tea")).toBe("");
  });

  it("English carrying digits/punctuation is rejected (the old 95%-ASCII hole)", () => {
    expect(t._guardTranslation("zh", "en", "Today's 25°, let's get dim sum at 3pm.")).toBe("");
  });

  it("Cantonese output survives untouched", () => {
    expect(t._guardTranslation("zh", "en", "我想聽日去飲茶")).toBe("我想聽日去飲茶");
  });

  it("mixed but Chinese-carrying output survives", () => {
    const mixed = "幫我check下個API config";
    expect(t._guardTranslation("zh", "en", mixed)).toBe(mixed);
  });

  it("non-Chinese primaries are unaffected", () => {
    expect(t._guardTranslation("en", "en", "hello there")).toBe("hello there");
    expect(t._guardTranslation("ja", null, "こんにちは")).toBe("こんにちは");
  });
});

describe("STT language resolution follows the UI language", () => {
  it("enhancement-stt falls back to cfg.ui.language before defaulting to en", () => {
    const src = readFileSync(path.join(ROOT, "src/renderer/js/enhancement-stt.js"), "utf8");
    expect(src).toContain("cfg.ui?.language");
    // the old chain alone must no longer decide the language
    const chain = src.slice(src.indexOf("const primary ="), src.indexOf(";", src.indexOf("const primary =")));
    expect(chain).toContain("ui?.language");
  });
});
