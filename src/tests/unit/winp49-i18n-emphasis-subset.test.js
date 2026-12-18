/**
 * winp-49 (Windows 2ae952bb parity port) — i18n safe emphasis subset.
 *
 * WHY: Mac packs ship 9+ keys per locale authored with emphasis markup
 * (e.g. en.js chat_welcome_prereq2 "...in <strong>Settings → API</strong>")
 * but src/renderer/js/i18n-apply.js applyI18n() renders every data-i18n copy
 * through .textContent — users see the raw tags in the UI.
 *
 * PORT (behaviour, from window-sandbox 2ae952bbae "fix(i18n): safe emphasis
 * subset — 207 HTML-bearing i18n strings rendered literally"):
 *   renderI18nCopy(el, copy): escape ALL HTML, then release ONLY bare
 *   <strong>/<b>/<em>/<br> (attribute-free by construction). Plain copy
 *   (no "<") keeps the fast textContent path.
 *
 * Guards pinned here: script / img / attribute-bearing strong / case-variant
 * tags must stay escaped — XSS surface identical to textContent.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const FILE = path.resolve(process.cwd(), "src/renderer/js/i18n-apply.js");
const SRC = fs.readFileSync(FILE, "utf8");

const TRANSLATIONS = {
  en: {
    lang_name: "English",
    plain_copy: "Hello world",
    emph_strong: "Add a key (Gemini, OpenAI…) anytime in <strong>Settings → API</strong>.",
    emph_b: "Bold via <b>b tag</b> renders.",
    emph_em: "This is <em>important</em> emphasis.",
    emph_br: "Line one<br>Line two",
    inj_script: "Hi <script>alert(1)</script> end",
    inj_img: "Hi <img src=x onerror=alert(1)> end",
    inj_attr: "Hi <strong onmouseover=alert(1)>bold</strong> end",
    inj_case: "Hi <ScRiPt>alert(1)</ScRiPt> end",
    inj_nested: "<strong>ok<script>alert(1)</script></strong>",
  },
};

/** Observable DOM node: records which sink (textContent vs innerHTML) fired. */
function makeNode(key) {
  const state = { textContent: null, innerHTML: null, attrSets: [] };
  const node = {
    getAttribute: (k) => (k === "data-i18n" ? key : null),
    setAttribute: (k, v) => state.attrSets.push([k, String(v)]),
  };
  Object.defineProperty(node, "textContent", {
    get: () => state.textContent,
    set: (v) => {
      state.textContent = String(v);
    },
  });
  Object.defineProperty(node, "innerHTML", {
    get: () => state.innerHTML,
    set: (v) => {
      state.innerHTML = String(v);
    },
  });
  return { node, state };
}

/** Whichever sink the module chose, the rendered string is what the user sees. */
function rendered(state) {
  if (state.innerHTML !== null) return state.innerHTML;
  return state.textContent;
}

function applyCopy(keys) {
  const nodes = keys.map((k) => makeNode(k));
  const sandbox = {
    console: { warn() {}, log() {}, debug() {}, error() {}, info() {} },
    window: { addEventListener() {}, dispatchEvent() {} },
    document: {
      readyState: "complete",
      querySelectorAll: (sel) => (sel === "[data-i18n]" ? nodes.map((n) => n.node) : []),
      getElementById: () => null,
      documentElement: { setAttribute() {} },
      addEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: "en-US", languages: ["en-US"] },
    TRANSLATIONS,
    CustomEvent: class CustomEvent {
      constructor(t) {
        this.type = t;
      }
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: FILE });
  sandbox.window.__i18nApply("en");
  return nodes.map((n) => n.state);
}

describe("winp-49: i18n safe emphasis subset (applyI18n data-i18n loop)", () => {
  it("plain copy (no '<') keeps the textContent fast path — innerHTML never touched", () => {
    const [s] = applyCopy(["plain_copy"]);
    expect(s.textContent).toBe("Hello world");
    expect(s.innerHTML).toBe(null);
  });

  it("emphasis copy is NOT delivered as literal text — it goes through the innerHTML sink so <strong> renders as markup", () => {
    const [s] = applyCopy(["emph_strong"]);
    const out = rendered(s);
    // The behavioural difference vs pristine: textContent renders tags
    // literally; innerHTML renders them. For a pure bare-tag string
    // escape-then-release round-trips to the same characters, so the sink
    // is what the user sees change. Pin both.
    expect(s.innerHTML).not.toBe(null); // markup sink fired
    expect(s.textContent).toBe(null); // literal-text sink untouched
    expect(out).toContain("<strong>Settings → API</strong>");
  });

  it("bare <b>, <em>, <br> are released too (same whitelist as Windows port)", () => {
    const [b, em, br] = applyCopy(["emph_b", "emph_em", "emph_br"]);
    expect(rendered(b)).toContain("<b>b tag</b>");
    expect(rendered(em)).toContain("<em>important</em>");
    expect(rendered(br)).toContain("Line one<br>Line two");
  });

  it("script injection stays escaped — no live <script tag reaches the DOM sink", () => {
    const [s] = applyCopy(["inj_script"]);
    const out = rendered(s);
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;script&gt;");
  });

  it("img onerror injection stays escaped", () => {
    const [s] = applyCopy(["inj_img"]);
    const out = rendered(s);
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });

  it("attribute-bearing <strong onmouseover=...> is NOT released — only bare tags pass", () => {
    const [s] = applyCopy(["inj_attr"]);
    const out = rendered(s);
    expect(out).not.toContain("<strong onmouseover");
    expect(out).toContain("&lt;strong onmouseover=alert(1)&gt;");
  });

  it("case-variant <ScRiPt> stays escaped (whitelist match is exact-case-free but escaping is not bypassed)", () => {
    const [s] = applyCopy(["inj_case"]);
    const out = rendered(s);
    expect(out).not.toMatch(/<script/i);
  });

  it("nested payload: released <strong> keeps its inner <script> escaped", () => {
    const [s] = applyCopy(["inj_nested"]);
    const out = rendered(s);
    expect(out).toContain("<strong>ok");
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("</strong>");
  });
});
