// ══ [A5] chat:shapes-math-rtl-emoji — math must render, not print as source ══
// Bug pinned here (Charles audit 2026-11-22 10:58, measured @7416c46b0):
//   Nothing under src/renderer loaded a math renderer. Running the renderer's
//   own marked on real payloads produced LITERAL text:
//     "Energy: $E = mc^2$ is famous."      -> <p>Energy: $E = mc^2$ is famous.</p>
//     "Inline latex: \(a^2 + b^2 = c^2\)"  -> <p>Inline latex: (a^2 + b^2 = c^2)</p>
//   (marked also ate the \( \) backslashes, so even hand-written LaTeX lost its
//   delimiters before reaching the DOM.)
// Fix under test: src/renderer/js/math-render.js vendors KaTeX locally (no CDN)
// and wraps marked.parse ONCE, so all render call sites get math for free.
// This file FAILS on parent (math-render.js + vendor/katex do not exist there).
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const RENDERER = path.join(__dirname, "..", "..", "renderer");
const readIf = (rel) => {
  const p = path.join(RENDERER, rel);
  if (!fs.existsSync(p)) throw new Error("MISSING: src/renderer/" + rel);
  return fs.readFileSync(p, "utf8");
};

// Build a browser-ish sandbox with NO module/exports, so the UMD bundles take
// their browser branch and publish window.marked / window.katex exactly like
// index.html's <script src> does. Load order mirrors index.html:
// marked -> katex -> math-render (all deferred, document order).
function bootRenderer() {
  const sandbox = { console, setTimeout, clearTimeout };
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const run = (rel) => vm.runInContext(readIf(rel), ctx, { filename: rel });

  run("marked.min.js");
  run("vendor/katex/katex.min.js");
  // the file under test — must publish an instrumented marked.parse
  run("js/math-render.js");

  return { marked: sandbox.marked, katex: sandbox.katex, installed: sandbox.__YOY_MATH_INSTALLED };
}

describe("A5 chat math rendering (local KaTeX)", () => {
  let marked;
  let katex;

  beforeAll(() => {
    const booted = bootRenderer();
    marked = booted.marked;
    katex = booted.katex;
  });

  it("CONTROL: the unpatched renderer still prints the math source (mutation proof)", () => {
    // Same bundles, same load order, MINUS math-render.js. This is exactly what
    // shipped at 7416c46b0. If someone deletes the math pass, this assertion is
    // the one that proves the bug is back — flip the two lines to see it.
    const bare = { console, setTimeout, clearTimeout };
    bare.self = bare;
    bare.window = bare;
    bare.globalThis = bare;
    const ctx = vm.createContext(bare);
    vm.runInContext(readIf("marked.min.js"), ctx, { filename: "marked.min.js" });

    const literal = bare.marked.parse("Energy: $E = mc^2$ is famous.", { gfm: true, breaks: true });
    expect(literal).toContain("$E = mc^2$"); // parent behaviour: raw source
    expect(literal).not.toContain('class="katex"');

    // ...and with the math pass loaded, the same input is rendered by KaTeX.
    const patched = marked.parse("Energy: $E = mc^2$ is famous.", { gfm: true, breaks: true });
    expect(patched).not.toContain("$E = mc^2$");
    expect(patched).toContain('class="katex"');
  });

  it("boots a real marked + a vendored KaTeX (no CDN)", () => {
    expect(typeof marked.parse).toBe("function");
    expect(typeof katex.renderToString).toBe("function");
    // 0.16.x is what we vendored under src/renderer/vendor/katex
    expect(String(katex.version).startsWith("0.16")).toBe(true);
  });

  it("renders inline $E = mc^2$ instead of printing the source", () => {
    const html = marked.parse("Energy: $E = mc^2$ is famous.", { gfm: true, breaks: true });
    // the literal source must be gone
    expect(html).not.toContain("$E = mc^2$");
    // and a real KaTeX tree must be present
    expect(html).toContain('class="katex"');
    expect(html).toContain('<span class="katex-mathml">');
    expect(html).toContain("Energy: ");
    expect(html).toContain(" is famous.");
  });

  it("renders \\(a^2 + b^2 = c^2\\) (delimited LaTeX survives markdown escaping)", () => {
    const html = marked.parse("Inline latex: \\(a^2 + b^2 = c^2\\) works?", { gfm: true });
    expect(html).toContain('class="katex"');
    // parent produced the bare, delimiter-stripped "(a^2 + b^2 = c^2)"
    expect(html).not.toMatch(/Inline latex: \(a\^2 \+ b\^2 = c\^2\)/);
  });

  it("renders display math $$...$$ as a display block", () => {
    const html = marked.parse("$$\\int_0^1 x^2 dx$$", { gfm: true });
    expect(html).toContain("katex-display");
    expect(html).not.toContain("$$");
  });

  it("leaves math inside code spans and fences alone", () => {
    const inline = marked.parse("Use `$x$` in shell, not math.", { gfm: true });
    expect(inline).toContain("$x$");
    expect(inline).not.toContain('class="katex"');

    const fenced = marked.parse("```\n$E = mc^2$\n```", { gfm: true });
    expect(fenced).toContain("$E = mc^2$");
    expect(fenced).not.toContain('class="katex"');
  });

  it("does not turn money into math", () => {
    const html = marked.parse("It costs $5 and $10 total.", { gfm: true });
    expect(html).not.toContain('class="katex"');
    expect(html).toContain("$5");
    expect(html).toContain("$10");
  });

  it("keeps emoji and ordinary markdown intact (regression guard)", () => {
    const html = marked.parse("Done ✅ ❌ 🚀\n\n- one\n- two", { gfm: true, breaks: true });
    expect(html).toContain("✅");
    expect(html).toContain("❌");
    expect(html).toContain("🚀");
    expect(html).toContain("<li>one</li>");
  });

  it("falls back to literal text when KaTeX cannot render (never a blank bubble)", () => {
    // unbalanced / invalid TeX — throwOnError:false + try/catch path
    const html = marked.parse("Broken $\\frac{1}{$ here", { gfm: true });
    expect(typeof html).toBe("string");
    expect(html.length).toBeGreaterThan(0);
  });
});
