// renderer-html-local-refs-resolve.test.js — every local file a renderer page references must exist.
//
// WHY (2026-12-12, Brian — Boss directive 14:26, legacy first-run card removed): the card's 4 scripts and
// its stylesheet were deleted while the chat page still carried the 5 tags that load them. Measured in that
// window: 5 dangling references, and every unit test that reads that page was green — nothing in the suite
// asked whether a referenced file exists. Same class as C669 (the page lost the tags that load a family and
// only a real browser load showed it): the page's wiring and the tree can disagree silently.
//
// Electron does not fail on a missing file:// script — the console logs one error and the page carries on,
// so a dangling <script> stays invisible until whatever it defined is needed.
//
// WHAT IS CHECKED: for every *.html page directly under src/renderer, each local <script src> and each
// stylesheet <link href> resolves to a file that exists. Remote, protocol-relative, data: and bare-# URLs are
// skipped; ?query / #hash stamps are stripped before looking; commented-out tags are not references.
//
// ANTI-EMPTY-GREEN: a detector that found no references would pass forever, so the suite also pins that
// script-loading pages yield references (a floor, not an exact count), proves the detector flags a missing
// path, and replays the exact 2026-12-12 case against the real page.
//
// Run: npx vitest run src/tests/unit/renderer-html-local-refs-resolve.test.js
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const RENDERER = path.join(ROOT, "src", "renderer");

const SCRIPT_TAG_RE = /<script[^>]*\bsrc\s*=\s*"([^"]+)"/gi;
const LINK_TAG_RE = /<link[^>]*\bhref\s*=\s*"([^"]+)"[^>]*>/gi;
const STYLESHEET_REL_RE = /\brel\s*=\s*"[^"]*\bstylesheet\b[^"]*"/i;
const NON_LOCAL_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const RAW_LOCAL_SCRIPT_TAG_RE = /<script\b[^>]*\bsrc\s*=\s*"(?![a-z][a-z0-9+.-]*:|\/\/|#)/i;

function withoutComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, " ");
}

/** Local script + stylesheet references of one page: scripts in document order, then stylesheets. */
function pageLocalRefs(html) {
  // A commented-out tag is not loaded by the page, so it is not a reference.
  const live = withoutComments(html);
  const out = [];
  for (const m of live.matchAll(SCRIPT_TAG_RE)) out.push({ kind: "script", ref: m[1] });
  for (const m of live.matchAll(LINK_TAG_RE)) {
    if (STYLESHEET_REL_RE.test(m[0])) out.push({ kind: "stylesheet", ref: m[1] });
  }
  return out
    .filter((r) => !NON_LOCAL_URL_RE.test(r.ref))
    .map((r) => ({ kind: r.kind, ref: r.ref, file: r.ref.replace(/[?#].*$/, "") }));
}

/** The references whose file is not on disk. */
function danglingRefs(pageDir, refs) {
  return refs
    .map((r) => ({ ...r, abs: path.resolve(r.file.startsWith("/") ? RENDERER : pageDir, r.file) }))
    .filter((r) => !fs.existsSync(r.abs))
    .map((r) => r.kind + " -> " + r.ref);
}

function htmlOf(page) {
  return fs.readFileSync(path.join(RENDERER, page), "utf8");
}

const PAGES = fs
  .readdirSync(RENDERER)
  .filter((f) => f.toLowerCase().endsWith(".html"))
  .sort();

describe("renderer pages — every local script and stylesheet reference resolves", () => {
  it("detector: finds local scripts and stylesheets; skips remote URLs, non-stylesheet links and comments", () => {
    const refs = pageLocalRefs(
      '<script defer src="js/a.js"></script>' +
        '<script src="https://cdn.example/x.js"></script>' +
        '<script src="//cdn.example/y.js"></script>' +
        '<link rel="stylesheet" href="css/b.css?v=123">' +
        '<link rel="icon" href="img/icon.png">' +
        '<!-- <script src="js/old.js"></script> -->',
    );
    expect(refs).toEqual([
      { kind: "script", ref: "js/a.js", file: "js/a.js" },
      { kind: "stylesheet", ref: "css/b.css?v=123", file: "css/b.css" },
    ]);
  });

  it("detector: a reference whose file is missing IS reported; a ?query stamp does not hide a real file", () => {
    const dir = path.join(RENDERER, "js");
    expect(fs.existsSync(path.join(dir, "onboarding-wizard.js"))).toBe(true);
    expect(
      danglingRefs(dir, [{ kind: "script", ref: "onboarding-wizard.js?v=123", file: "onboarding-wizard.js" }]),
    ).toEqual([]);
    expect(
      danglingRefs(dir, [{ kind: "stylesheet", ref: "__no_such_file__.css", file: "__no_such_file__.css" }]),
    ).toEqual(["stylesheet -> __no_such_file__.css"]);
  });

  it("regression replay: tags that outlive a deleted file are all reported (the 2026-12-12 first-run card case)", () => {
    const live = htmlOf("index.html");
    const firstTag = /\n([ \t]*<script defer src="js\/[^"]+"><\/script>)/.exec(live);
    if (!firstTag) {
      throw new Error("index.html: no deferred local script tag found — the anchor moved, update this replay");
    }
    const dead =
      '    <script defer src="js/first-run-welcome-boot.js"></script>\n' +
      '    <script defer src="js/first-run-welcome-dom.js"></script>\n' +
      '    <script defer src="js/first-run-welcome-state.js"></script>\n' +
      '    <script defer src="js/first-run-welcome.js"></script>\n' +
      '    <link rel="stylesheet" href="css/first-run-welcome.css">';
    const midChange = live.replace(firstTag[1], () => firstTag[1] + "\n" + dead);
    expect(midChange).not.toBe(live);
    expect(danglingRefs(RENDERER, pageLocalRefs(midChange))).toEqual([
      "script -> js/first-run-welcome-boot.js",
      "script -> js/first-run-welcome-dom.js",
      "script -> js/first-run-welcome-state.js",
      "script -> js/first-run-welcome.js",
      "stylesheet -> css/first-run-welcome.css",
    ]);
  });

  it("anti-empty-green: the renderer pages are found and script-loading pages yield references", () => {
    // pricing.html was deleted 2026-12-12 (Boss directive: YOY has no paid plan) -> renderer pages went 5 -> 4.
    expect(PAGES.length).toBeGreaterThanOrEqual(4);
    let scripts = 0;
    let stylesheets = 0;
    for (const page of PAGES) {
      const html = htmlOf(page);
      const refs = pageLocalRefs(html);
      // privacy.html and terms.html are text-only pages (inline <style>, no scripts) — they owe no reference.
      if (RAW_LOCAL_SCRIPT_TAG_RE.test(withoutComments(html))) {
        expect(
          refs.length,
          page + " loads a local script but the detector found none — detector broken?",
        ).toBeGreaterThan(0);
      }
      scripts += refs.filter((r) => r.kind === "script").length;
      stylesheets += refs.filter((r) => r.kind === "stylesheet").length;
    }
    const found = scripts + " scripts / " + stylesheets + " stylesheets across " + PAGES.length + " pages";
    // Floors, not exact counts: one file added or removed must not turn this red.
    expect(scripts, found).toBeGreaterThanOrEqual(150);
    expect(stylesheets, found).toBeGreaterThanOrEqual(15);
  });

  for (const page of PAGES) {
    it(page + ": no dangling local script or stylesheet reference", () => {
      expect(danglingRefs(RENDERER, pageLocalRefs(htmlOf(page)))).toEqual([]);
    });
  }
});
