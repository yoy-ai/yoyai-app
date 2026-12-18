/**
 * chat-markdown-render — pins launch-backlog row 326: a streamed reply must render as MARKDOWN, not raw text.
 *
 * EVIDENCE (live, brian-a5 CDP 9330, three real DeepSeek turns, 2026-11-21):
 *   table reply -> DOM hasTable:false, tdCount:0, 24 literal "|" characters
 *   list reply  -> hasUl:false, liCount:0, literal "- " prefixes
 *   code reply  -> hasPre:false, hasCodeTag:false, 2 literal ``` markers
 *
 * ROOT CAUSE: src/renderer/js/index-inline-stream-done.js _sdRenderStreamBody was a hand-rolled mini-markdown that
 * supported ONLY fenced code, bold, italic, inline code and newlines. Tables, lists and headings had no branch, while
 * the non-streamed path used marked.parse() — so the quality of an answer depended on which path delivered it, and
 * streaming is the normal path.
 *
 * CONTRACT PINNED: the renderer must hand block markdown to a real renderer (marked) and keep a plain fallback for
 * environments without it. This test asserts the mechanism, not the markup details.
 *
 * Run: node src/tests/unit/chat-markdown-render.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const FILE = path.join(REPO, "src/renderer/js/index-inline-stream-done.js");
const src = fs.readFileSync(FILE, "utf8");

function fnSource(name) {
  const start = src.indexOf("function " + name);
  assert.ok(start > -1, `${name} must exist in ${path.basename(FILE)}`);
  let depth = 0;
  const from = src.indexOf("{", start);
  for (let i = from; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(from, i + 1);
    }
  }
  throw new Error("unbalanced body for " + name);
}

test("M1: block markdown is rendered by marked, not by the bespoke regex chain", () => {
  const body = fnSource("_sdRenderStreamBody");
  assert.match(
    body,
    /marked\s*\.\s*parse\s*\(/,
    "streamed replies must go through marked.parse — otherwise tables and lists reach the user as literal text",
  );
});

test("M2: a plain fallback still exists for builds without marked", () => {
  const body = fnSource("_sdRenderStreamBody");
  assert.match(body, /if\s*\(\s*formatted\s*==\s*null\s*\)|typeof marked === "undefined"/,
    "a packaged build without marked must degrade to plain text, not throw");
});

test("M3: no blanket newline-to-<br> pass runs on the marked output", () => {
  const body = fnSource("_sdRenderStreamBody");
  // The old failure mode: every \n became <br> with no block renderer, flattening tables and lists. That replacement
  // may only live inside the fallback branch.
  const mark = body.indexOf("marked.parse");
  const br = body.indexOf('.replace(/\\n/g, "<br>")');
  assert.ok(mark > -1, "marked.parse expected");
  if (br > -1) {
    assert.ok(br > mark, "the \\n-><br> replacement must sit after/inside the fallback, never on marked output");
  }
});
