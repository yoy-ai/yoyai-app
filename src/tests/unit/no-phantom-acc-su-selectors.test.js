// no-phantom-acc-su-selectors.test.js — A1 account:display-name-length-bound (phantom-selector half).
//
// Doctrine: failing-first. Asserts that every literal getElementById("acc-su-*") /
// querySelector("#acc-su-*") in src/renderer/js/*.js resolves to an id that actually
// exists in src/renderer/index.html.
//
// On main @9f46a2137 (and @3453e6a89) this FAILS with 4 dead lookups from doSignUp():
//   acc-su-displayname / acc-su-email / acc-su-password / acc-su-country
// None of those ids exist in index.html — the legacy doSignUp() path was never wired to
// the live beta signup form (which uses acc-beta-*). After deleting that dead function
// the file passes and guards the whole acc-su-* namespace against regression.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const INDEX_HTML = path.join(REPO_ROOT, "src/renderer/index.html");
const RENDERER_JS_DIR = path.join(REPO_ROOT, "src/renderer/js");

function readIndexIds() {
  const html = fs.readFileSync(INDEX_HTML, "utf8");
  const ids = new Set();
  const idAttr = /\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  let m;
  while ((m = idAttr.exec(html)) !== null) ids.add(m[1] || m[2]);
  return ids;
}

function rendererJsFiles() {
  return fs
    .readdirSync(RENDERER_JS_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".js"))
    .map((d) => path.join(RENDERER_JS_DIR, d.name));
}

function collectAccSuLookups() {
  const hits = [];
  const patterns = [
    /getElementById\(\s*(["'])(acc-su-[^"']*)\1\s*\)/g,
    /querySelector(?:All)?\(\s*(["'])#(acc-su-[^"']*)\1\s*\)/g,
  ];
  for (const file of rendererJsFiles()) {
    const src = fs.readFileSync(file, "utf8");
    src.split("\n").forEach((line, i) => {
      for (const re of patterns) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) {
          const id = m[2];
          if (id) hits.push({ file: path.relative(REPO_ROOT, file), line: i + 1, id });
        }
      }
    });
  }
  return hits;
}

describe("A1 phantom acc-su-* selectors", () => {
  it("index.html is readable and still exposes the live acc-su ids", () => {
    const ids = readIndexIds();
    expect(ids.size).toBeGreaterThan(0);
    expect(ids.has("acc-su-terms")).toBe(true);
    expect(ids.has("acc-su-email-consent")).toBe(true);
  });

  it("every acc-su-* selector literal resolves to a real id in index.html", () => {
    const liveIds = readIndexIds();
    const phantom = collectAccSuLookups().filter((l) => !liveIds.has(l.id));
    expect(
      phantom.map((p) => `${p.file}:${p.line} -> #${p.id}`),
      "phantom acc-su-* selector(s) reference ids absent from src/renderer/index.html",
    ).toEqual([]);
  });
});
