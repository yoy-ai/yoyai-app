// row247-csp-meta-closing-quote.test.js — pins debt queue row 247 (P1):
// "CONSOLE ERRORS ON PRICING WINDOW OPEN — The source list for the Content Security Policy
// directive 'form-action' contains an invalid source: ''self'>'" (then '<meta', then 'charset=').
//
// DEFECT SHAPE (user-feels-it): the user clicks Upgrade (or opens terms / privacy) and the window
// opens with 3 CSP errors in the console. The <meta http-equiv="Content-Security-Policy"> tag's
// content attribute was never closed — it ended `form-action 'self'>` instead of
// `form-action 'self'">` — so the browser keeps on reading: `>`, the next <meta> tag and everything
// up to the next double-quote all become CSP source text. The form-action directive is thrown
// away, and the <meta charset="UTF-8"> that follows is no longer a tag of its own. Nothing
// CRASHES, which is exactly why it survived in six shipped pages.
//
// HOW: the question a reviewer would ask the browser, put to a real HTML parser — parse every
// shipped page that carries a CSP meta tag and read the element back. Nothing is re-implemented
// here: if an 8th page arrives with the same broken tail, or one of these is re-broken, this goes
// RED and names the file and what the parser saw.
//
// RED-first on main 160aa783a: the six pages under src/renderer + legal/ fail; index.html is the
// one that was always correct — it is the control that keeps this test honest.

import fs from "node:fs";
import path from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..", "..");

// Every page under src/ + legal/ that carries a CSP <meta> tag (6 today). An explicit list on
// purpose: the first test diffs it against the tree, so a page added or removed cannot slip past.
const PAGES = [
  "legal/privacy.html",
  "legal/terms.html",
  "src/renderer/index.html",
  "src/renderer/login.html",
  "src/renderer/privacy.html",
  "src/renderer/terms.html",
];

const CSP_MARK = 'http-equiv="Content-Security-Policy"';

const seen = new Map();

/** Parse the page the way a browser does and return what the parser built. */
function seePage(rel) {
  if (seen.has(rel)) return seen.get(rel);
  const dom = new JSDOM(fs.readFileSync(path.join(ROOT, rel), "utf8"), { virtualConsole: new VirtualConsole() });
  const doc = dom.window.document;
  const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
  if (!csp) throw new Error(`${rel}: the CSP mark is in the file, but the parser built no CSP <meta> element`);
  const charsetMeta = doc.querySelector("meta[charset]");
  const page = {
    attrs: csp.getAttributeNames(),
    policy: csp.getAttribute("content"),
    charset: charsetMeta ? charsetMeta.getAttribute("charset") : null,
  };
  dom.window.close();
  seen.set(rel, page);
  return page;
}

function listPagesWithCsp() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "tests") continue;
        walk(rel);
      } else if (e.name.endsWith(".html") && fs.readFileSync(path.join(ROOT, rel), "utf8").includes(CSP_MARK)) {
        out.push(rel);
      }
    }
  };
  walk("src");
  walk("legal");
  return out.sort();
}

describe("row 247 — the CSP meta tag closes its content attribute on every shipped page", () => {
  it("knows about every shipped page with a CSP meta tag", () => {
    expect(listPagesWithCsp()).toEqual(PAGES);
  });

  it.each(PAGES)("closes its CSP content attribute: %s", (rel) => {
    const { attrs, policy, charset } = seePage(rel);
    // An unclosed content attribute makes the parser build extra attributes out of the markup it swallows.
    expect(attrs, `${rel}: the CSP tag grew attributes — its content attribute ran past its closing quote`).toEqual([
      "http-equiv",
      "content",
    ]);
    expect(policy, `${rel}: markup inside the CSP policy`).not.toMatch(/[<>]/);
    expect(charset, `${rel}: the page's <meta charset> was swallowed by the CSP tag`).toBe("UTF-8");
  });
});
