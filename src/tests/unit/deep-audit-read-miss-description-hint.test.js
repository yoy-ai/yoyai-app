/**
 * Fleet audit (12h) found 12 missing-file failures across 4 agents. Brian's calls carried a DESCRIPTION, not a path
 * ("2026-11-02-prod-cjk-font-tofu-verify dna lesson"), so the near-match suggester had nothing useful to say. The
 * miss error now names the tools that can find it.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const src = readFileSync(path.join(ROOT, "src/tool-handlers/file-ops-read.js"), "utf8");

describe("a description mistaken for a path gets a useful answer", () => {
  it("the hint names memory_query / search_code / list_directory", () => {
    expect(src).toMatch(/looks like a search phrase, not a file path/);
    expect(src).toMatch(/memory_query/);
    expect(src).toMatch(/search_code/);
    expect(src).toMatch(/list_directory/);
  });

  it("it is attached to BOTH miss paths (alias miss and the suggester), not just one", () => {
    const calls = (src.match(/\+ _descriptionHint\(normalizedPath\)/g) || []).length; // calls, not the definition
    expect(calls).toBe(2);
  });

  it("a normal missing filename does not get the search-phrase hint", () => {
    const fn = /function _looksLikeDescription\(p\) \{([\s\S]*?)\n  \}/.exec(src);
    expect(fn).toBeTruthy();
    const body = fn[1];
    // all three conditions must be present or a plain filename would be misread as a phrase
    expect(body).toMatch(/hasSpace/);
    expect(body).toMatch(/hasExt/);
    expect(body).toMatch(/wordy/);
  });
});
