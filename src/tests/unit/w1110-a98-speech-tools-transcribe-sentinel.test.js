/**
 * W1110-A98 — speech-tools transcribe silent-catch sentinels (pin test)
 * Locks: 3 SILENT catches (ghost-guard require, langOrig fallback, lang
 * mapper fallback) now carry audit-vocabulary comments; fallback behaviour
 * unchanged (null restores pre-r8 defaults; no provider lang param sent).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const FILE = path.resolve(__dirname, "../../tool-handlers/speech-tools.js");
const src = fs.readFileSync(FILE, "utf-8");

describe("W1110-A98 speech-tools transcribe sentinel", () => {
  it("A98-1: ghost-guard require catch has best-effort sentinel + null fallback", () => {
    const m = src.match(/_ghostGuard = require[\s\S]{0,200}?\} catch \(_\) \{([\s\S]{0,400}?)\}/);
    expect(m).toBeTruthy();
    expect(m[1]).toMatch(/best-effort|optional/i);
    expect(m[1]).toMatch(/_ghostGuard = null/);
  });

  it("A98-2: langOrig catch has expected sentinel + null restore", () => {
    const m = src.match(/\} catch \(_\) \{\s*(\/\/ expected:[\s\S]*?)\s*_langOrig = null;/);
    expect(m).toBeTruthy();
    expect(m[1]).toMatch(/expected:/);
  });

  it("A98-3: language-mapper catch has optional sentinel + triple-null fallback", () => {
    const m = src.match(
      /\/\/ optional: STTLanguageMapper[\s\S]{0,300}?_cloudLang = null;\s*_cloudLangLabel = null;\s*_langInstruction = "";/,
    );
    expect(m).toBeTruthy();
  });

  it("A98-4: anti-regression — zero bare catch(_) without body/sentinel in first 100 lines", () => {
    const head = src.split("\n").slice(0, 100).join("\n");
    const bare = head.match(/catch \(_\) \{\s*\}/g) || [];
    expect(bare.length).toBe(0);
  });

  it("A98-5: module surface lock — applySpeechMixin export intact", () => {
    expect(src).toMatch(/module\.exports\s*=\s*\{\s*applySpeechMixin\s*\}/);
  });
});
