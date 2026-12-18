/**
 * a5-math-katex — pins A5 chat:shapes-math-rtl-emoji: math delimiters must render via local KaTeX, not print literally.
 *
 * EVIDENCE (live, inst0 CDP 9300, real DeepSeek turn, 2026-11-22 10:59):
 *   prompt "inline math $E = mc^2$ and parenthesized math \(a^2+b^2 = c^2\) end."
 *   -> bubble textContent: "inline math $E = mc^2$ and parenthesized math \(a^2+b^2 = c^2\) end."
 *   -> katexNodes: 0, mathjaxNodes: 0. No math renderer was loaded anywhere in src/renderer.
 *
 * ROOT CAUSE: _sdRenderStreamBody (the ONE markdown owner, row 326) hands marked output straight to
 * innerHTML; marked does not know TeX, so $...$ / \(...\) pass through as literal text.
 *
 * CONTRACT PINNED:
 *   1. _sdRenderMath/_sdKatex/_sdExtractMath exist and are wired into marked's output inside _sdRenderStreamBody.
 *   2. katex is vendored LOCALLY (src/renderer/vendor/katex.min.js|css + fonts) and index.html loads it —
 *      no CDN/http reference anywhere.
 *   3. Code spans are protected BEFORE math extraction; currency prose ("$5 and $") stays literal
 *      ($-math needs a mathy char and no edge spaces).
 *   4. Completed assistant bubbles get dir="auto" so Arabic-first content flows RTL.
 *   5. FUNCTIONAL: with vendored katex injected, $E=mc^2$ yields a .katex node and original TeX is gone.
 *
 * Run: node src/tests/unit/a5-math-katex.test.js
 * RED proof: against parent 7416c46b0 asserts 1/2/6 fail (no _sdKatex, no vendor, no dir=auto).
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "../../..");
const FILE = path.join(REPO, "src/renderer/js/index-inline-stream-done.js");
const HTML = path.join(REPO, "src/renderer/index.html");
const VJ = path.join(REPO, "src/renderer/vendor/katex.min.js");
const VC = path.join(REPO, "src/renderer/vendor/katex.min.css");

const src = fs.readFileSync(FILE, "utf8");
const html = fs.readFileSync(HTML, "utf8");

function fnSource(name) {
  const start = src.indexOf("function " + name);
  assert.ok(start > -1, `${name} must exist in ${path.basename(FILE)}`);
  let depth = 0, end = -1;
  for (let i = start; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  return src.slice(start, end);
}

test("mechanism: math renderer exists and is wired into the ONE markdown owner", () => {
  for (const fn of ["_sdKatex", "_sdExtractMath", "_sdRenderMath"]) fnSource(fn);
  const body = fnSource("_sdRenderStreamBody");
  assert.ok(
    body.includes("_sdRenderMath(marked.parse("),
    "_sdRenderStreamBody must post-process marked output with _sdRenderMath",
  );
});

test("mechanism: degrades, never throws, when katex is missing", () => {
  const k = fnSource("_sdKatex");
  assert.ok(k.includes('typeof katex === "undefined"'), "must guard on missing katex");
  assert.ok(k.includes("return null"), "must return null (original text kept)");
});

test("mechanism: code spans protected before math; currency prose stays literal", () => {
  const ex = fnSource("_sdExtractMath");
  const backtickIdx = ex.indexOf("/(`+[^`]*`+)/");
  const dollarIdx = ex.indexOf("/\\$([^$\\n]+?)\\$/");
  assert.ok(backtickIdx > -1, "code-span tokenizer must exist");
  assert.ok(dollarIdx > -1, "$...$ branch must exist");
  assert.ok(backtickIdx < dollarIdx, "code spans must be stashed BEFORE $...$ math");
  assert.ok(ex.includes('/[\\\\^_=+\\-*/<>]/'), "$...$ must require a mathy char (currency guard)");
  assert.ok(ex.includes('/^\\s|\\s$/'), "$...$ must reject edge spaces");
});

test("mechanism: vendored locally, loaded by index.html, zero CDN", () => {
  assert.ok(fs.existsSync(VJ), "vendor/katex.min.js must exist");
  assert.ok(fs.existsSync(VC), "vendor/katex.min.css must exist");
  assert.ok(fs.existsSync(path.join(REPO, "src/renderer/vendor/fonts")), "fonts dir must exist");
  assert.ok(html.includes('src="vendor/katex.min.js"'), "index.html must load vendored katex");
  assert.ok(html.includes('href="vendor/katex.min.css"'), "index.html must load katex css");
  assert.ok(!/https?:\/\/[^"'\s]*katex/i.test(html), "no CDN katex reference allowed");
});

test("mechanism: RTL — completed assistant bubble gets dir=auto", () => {
  assert.ok(src.includes('_sb.dir = "auto"'), "bubble must set dir=auto");
});

test("FUNCTIONAL: vendored katex renders $E=mc^2$; code spans and currency survive", () => {
  const katex = require(VJ);
  const ctx = { katex };
  vm.createContext(ctx);
  vm.runInContext(fnSource("_sdKatex"), ctx);
  vm.runInContext(fnSource("_sdExtractMath"), ctx);
  const out = vm.runInContext(
    '_sdExtractMath("math $E = mc^2$ display $$x_1 + x_2$$ paren \\(a^2+b^2 = c^2\\) code `$x$ stays` price $5 and $ end")',
    ctx,
  );
  assert.ok(out.includes('class="katex"'), "inline math must render a katex node");
  assert.ok(!out.includes("$E = mc^2$"), "original $...$ must be consumed");
  assert.ok(out.includes("\\(a^2+b^2 = c^2\\)") === false, "\\(...\\) must be consumed");
  assert.ok(out.includes("`$x$ stays`"), "code span contents must stay literal");
  assert.ok(out.includes("$5 and $"), "currency prose must stay literal");
});
