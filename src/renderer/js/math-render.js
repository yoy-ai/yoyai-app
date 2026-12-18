/* math-render.js — local KaTeX pass for chat bubbles (A5: chat:shapes-math-rtl-emoji)
 *
 * WHY: before this file, `$E = mc^2$` and \(a^2 + b^2\) rendered as literal text.
 * Nothing in src/renderer loaded a math renderer, and marked additionally ate the
 * `\(` `\)` backslashes so even hand-written LaTeX arrived as "(a^2 + b^2)".
 *
 * HOW: a single choke point. marked.parse is wrapped once, so every one of the
 * render call sites (stream-done, connect-tail, tail-message, rich cards, ...)
 * gets math for free — no per-site edits, nothing to forget later.
 *
 * ORDER MATTERS: math is extracted from the RAW markdown source before marked
 * runs (otherwise markdown escaping destroys the delimiters), swapped for inert
 * tokens, then substituted with KaTeX HTML after parsing. Fenced code and inline
 * code are protected first so `$x$` inside code stays literal.
 *
 * KaTeX is vendored locally at src/renderer/vendor/katex (no CDN, CSP-safe:
 * style-src 'unsafe-inline', font-src 'self'). If KaTeX is missing or a formula
 * throws, we fall through to the original text — never a blank bubble.
 */
(function () {
  "use strict";
  if (typeof marked === "undefined" || typeof marked.parse !== "function") return;
  if (marked.__yoyMathPatched) return;

  var _origParse = marked.parse.bind(marked);

  function renderMath(tex, display) {
    if (typeof katex === "undefined" || typeof katex.renderToString !== "function") return null;
    try {
      return katex.renderToString(tex, {
        displayMode: !!display,
        throwOnError: false,
        strict: "ignore",
        trust: false,
        output: "htmlAndMathml"
      });
    } catch (_) {
      return null;
    }
  }

  function extract(src) {
    var slots = [];
    function slot(html, display) {
      var token = "YOYMATHSLOT" + slots.length + "Z";
      slots.push({ t: token, html: html, display: display });
      return token;
    }

    var out = src;

    // 1. protect fenced code blocks
    var fences = [];
    out = out.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, function (m) {
      var token = "YOYCODEFENCE" + fences.length + "Z";
      fences.push({ t: token, m: m });
      return token;
    });

    // 2. protect inline code spans
    var codes = [];
    out = out.replace(/`[^`\n]+`/g, function (m) {
      var token = "YOYCODESPAN" + codes.length + "Z";
      codes.push({ t: token, m: m });
      return token;
    });

    // 3. display math: $$...$$ and \[...\]
    out = out.replace(/\$\$([\s\S]+?)\$\$/g, function (m, tex) {
      var h = renderMath(tex, true);
      return h ? slot(h, true) : m;
    });
    out = out.replace(/\\\[([\s\S]+?)\\\]/g, function (m, tex) {
      var h = renderMath(tex, true);
      return h ? slot(h, true) : m;
    });

    // 4. inline math: \(...\) and $...$
    //    $...$ guards: no space just inside the delimiters and no digit right
    //    after the closing $ — that keeps "$5 and $10" as money, not math.
    out = out.replace(/\\\(([\s\S]+?)\\\)/g, function (m, tex) {
      var h = renderMath(tex, false);
      return h ? slot(h, false) : m;
    });
    out = out.replace(/\$(?!\s)((?:\\[\s\S]|[^$\\\n])+?)(?<!\s)\$(?!\d)/g, function (m, tex) {
      var h = renderMath(tex, false);
      return h ? slot(h, false) : m;
    });

    // 5. restore code verbatim so marked formats it normally
    for (var i = 0; i < codes.length; i++) out = out.replace(codes[i].t, function () { return codes[i].m; });
    for (var j = 0; j < fences.length; j++) out = out.replace(fences[j].t, function () { return fences[j].m; });

    return { src: out, slots: slots };
  }

  function mathParse(src, opts) {
    if (typeof src !== "string" || src.length === 0) return _origParse(src, opts);
    // fast bail: no possible math delimiter in this message
    if (src.indexOf("$") < 0 && src.indexOf("\\(") < 0 && src.indexOf("\\[") < 0) {
      return _origParse(src, opts);
    }

    var ex;
    try {
      ex = extract(src);
    } catch (_) {
      return _origParse(src, opts);
    }

    var html = _origParse(ex.src, opts);
    if (!ex.slots.length) return html;

    for (var i = 0; i < ex.slots.length; i++) {
      var s = ex.slots[i];
      // display math on its own line arrives wrapped in <p>; unwrap so the
      // display block is not nested inside a paragraph
      html = html.split("<p>" + s.t + "</p>").join(s.html);
      html = html.split(s.t).join(s.html);
    }
    return html;
  }

  // marked's own `parse` is a getter-only, non-configurable property, so
  // `marked.parse = fn` throws. Instead publish a flat wrapper that carries
  // every marked export and overrides only `parse`.
  function install() {
    try {
      if (typeof marked.parseInline !== "function" && typeof marked.parse === "function") {
        // unexpectedly patchable after all — prefer the smallest change
        marked.parse = mathParse;
        return true;
      }
      var wrapper = {};
      var keys = Object.keys(marked);
      for (var k = 0; k < keys.length; k++) {
        try { wrapper[keys[k]] = marked[keys[k]]; } catch (err) {
          console.warn("[math-render] cannot copy marked key", keys[k], err && err.message);
        }
      }
      Object.defineProperty(wrapper, "parse", {
        value: mathParse,
        writable: true,
        configurable: true,
        enumerable: true
      });
      wrapper.__yoyMathPatched = true;
      // the global is a plain writable property (UMD assigns it), so swapping
      // it is safe and every later marked.parse call lands on mathParse
      if (typeof window !== "undefined") window.marked = wrapper;
      if (typeof globalThis !== "undefined") globalThis.marked = wrapper;
      if (typeof self !== "undefined") self.marked = wrapper;
      if (typeof marked === "object" && marked) {
        try {
          marked.parse = mathParse;
        } catch (err) {
          // getter-only marked.build: expected on some bundles — the wrapper parse still applies
          console.debug("[math-render] marked.parse is getter-only; patched wrapper only", err && err.message);
        }
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  window.__YOY_MATH_INSTALLED = install();
  return;
})();
