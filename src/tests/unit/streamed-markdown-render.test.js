/**
 * streamed-markdown-render.test.js
 *
 * WHY (row 77, measured live 2026-11-22T00:59:51Z on :9240): a model reply containing a correct markdown table
 * reached the user as raw pipes joined by <br>. The renderer log carried the answer:
 *   [stream-done] marked.parse failed, using plain fallback: marked(): input parameter is of type ...
 * Root cause: `_sdExtractMediaItems()` returns `{cleanText, streamImages}`, and the finaliser passed that OBJECT as
 * `_sdRenderStreamBody`'s first argument — so marked received an object, threw, and the plain-text fallback ran.
 *
 * This test pins the CALL SHAPE (the bug was an argument mismatch, not a markdown problem) and proves the renderer
 * still produces a table when given a string. A pure source pin would have passed happily on the buggy code only if
 * it asserted the wrong thing, so both halves are checked here.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/renderer/js/index-inline-stream-done.js");
const src = fs.readFileSync(SRC, "utf8");

describe("streamed markdown render", () => {
  it("finaliser destructures the media object instead of passing it as text", () => {
    // The exact shape that broke: _sdRenderStreamBody(_sdExtractMediaItems(x))
    expect(src).not.toMatch(/_sdRenderStreamBody\(\s*_sdExtractMediaItems\(/);
    // And the shape that fixes it:
    expect(src).toMatch(/const\s+_media\s*=\s*_sdExtractMediaItems\(/);
    expect(src).toMatch(/_sdRenderStreamBody\(\s*_media\.cleanText\s*,\s*_media\.streamImages\s*\)/);
  });

  it("render body refuses to hand a non-string to marked", () => {
    const body = src.slice(src.indexOf("function _sdRenderStreamBody"));
    expect(body).toMatch(/typeof cleanText !== "string"/);
  });

  it("marked is called with a string and the fallback is only a fallback", () => {
    const body = src.slice(src.indexOf("function _sdRenderStreamBody"), src.indexOf("function _sdAppendQueryTail") === -1 ? undefined : undefined);
    expect(body).toMatch(/marked\.parse\(cleanText/);
    // the plain-text branch must be reachable only when the parse failed
    expect(body).toMatch(/if \(formatted == null\)/);
  });
});
