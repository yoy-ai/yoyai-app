/**
 * fay-image-ux-no-bypass-guard.test.js — C1 vision-gate bypass SOURCE GUARD
 *
 * WHY (2026-11-06, AME Image-UX C1): Boss policy 「冇相關嘅圖就寧願唔好擺 —
 * 零圖合法」. Manual audit (02:46, this date) confirmed every image delivery
 * flow goes through the gated pipeline:
 *   chat:  pm-enrichment-dispatch.dispatchImageEnrichment → maybeEnrich
 *          (six-layer gate: intent→search→hard-filter→vision-score→threshold→deliver)
 *   docs:  creative-doc-family → resolveDocImages (concrete-subject → hard-filter
 *          → Pixabay tag-overlap relevance gate → author credit; zero evidence → zero image)
 *   sdk:   section-enricher = memory enrichment only, zero image refs
 * aeedc3765 fixed the one real bypass (doc path scoring without relevance evidence).
 * This guard pins the audit: a future edit that reconnects an ungated image path
 * (direct provider API call outside the enrichment core, direct IMAGE_QUERY
 * marker handling, removal of the fail-closed relevance gate, or an image leak
 * into section-enricher) fails CI here instead of shipping irrelevant photos.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SCAN_DIRS = [path.join(ROOT, "src"), path.join(ROOT, "scripts")].filter((d) => fs.existsSync(d));

// The gated pipeline core: only place allowed to call image providers.
function isEnrichmentCore(relPath) {
  return relPath.includes(path.join("src", "ai", "image-enrichment"));
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || full === path.join(ROOT, "src", "tests")) continue;
      walkFiles(full, out);
    } else if (entry.name.endsWith(".js") && !entry.name.includes(".test.")) {
      out.push(full);
    }
  }
  return out;
}

function scanProdSources() {
  const files = [];
  for (const dir of SCAN_DIRS) files.push(...walkFiles(dir));
  return files.map((f) => ({
    rel: path.relative(ROOT, f),
    text: fs.readFileSync(f, "utf8"),
  }));
}

describe("C1 no-bypass guard: image providers & markers pinned to gated core", () => {
  test("provider image APIs are called ONLY inside image-enrichment core", () => {
    const hostRe = /(?:pixabay\.com|unsplash\.com|pexels\.com)/i;
    const violations = scanProdSources()
      .filter((f) => !isEnrichmentCore(f.rel))
      .filter((f) => hostRe.test(f.text))
      .map((f) => `${f.rel}: references image provider host outside gated enrichment core`);
    expect(violations).toEqual([]);
  });

  test("IMAGE_QUERY[ markers are produced/handled ONLY in prompt guidance, doc handler, and enrichment core", () => {
    const allow = (rel) =>
      isEnrichmentCore(rel) ||
      rel.endsWith(path.join("src", "runtime", "sdk", "tool-defs-desktop.js")) || // prompt guidance only
      rel.endsWith(path.join("src", "tool-handlers", "creative-doc-family.js")); // detection + gated resolve handoff
    const violations = scanProdSources()
      .filter((f) => !allow(f.rel))
      .filter((f) => f.text.includes("IMAGE_QUERY["))
      .map((f) => `${f.rel}: handles IMAGE_QUERY markers outside allowlisted gated paths`);
    expect(violations).toEqual([]);
  });

  test("doc-path relevance gate stays fail-closed (tag evidence required, zero-image telemetry)", () => {
    const docImages = fs.readFileSync(path.join(ROOT, "src", "ai", "image-enrichment", "document-images.js"), "utf8");
    for (const marker of ["_tagOverlap", "no-tag-evidence", "cjk-unverifiable", "recordZeroImage"]) {
      expect(docImages).toContain(marker);
    }
  });

  test("chat image delivery dispatch flows through gated maybeEnrich (facade export intact)", () => {
    const dispatch = fs.readFileSync(path.join(ROOT, "src", "chatroom", "pm-enrichment-dispatch.js"), "utf8");
    expect(dispatch).toContain(".maybeEnrich(");
    const facade = fs.readFileSync(path.join(ROOT, "src", "ai", "image-enrichment.js"), "utf8");
    expect(facade).toContain("maybeEnrich,");
    expect(facade).toContain("resolveDocImages,");
  });

  test("section-enricher stays image-free (memory enrichment only)", () => {
    const se = fs.readFileSync(path.join(ROOT, "src", "runtime", "sdk", "section-enricher.js"), "utf8");
    expect(se).not.toMatch(/image|photo|pixabay|unsplash|diagram/i);
  });
});
