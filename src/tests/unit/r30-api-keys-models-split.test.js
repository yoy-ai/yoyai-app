/**
 * r30 — api-keys.js model-catalog middle-split contract (AME Cycle 24).
 *
 * WHAT HAPPENED
 * -------------
 * api-keys.js (76,029B / 1,656 lines) was split at HEAD pin c86d5051:
 *   zone L185-886 (702 lines, 35,273B) -> src/renderer/js/api-keys-models.js
 *     (DEFAULT_MODELS + PROVIDER_ALIASES + LOCAL_AI_* + 15 resolution fns
 *      resolveProviderKey .. fetchLocalModels, byte-verbatim)
 *   head = A(L1-184) + B(L887-1656) = 40,756B — under the 40k red line.
 *
 * GEOMETRY: middle-cut, part BEFORE head in the defer chain (Cycle 21
 * playbook). Why part-first: classic scripts share global lexical scope;
 * head load-time riders (window.X = X, L1526+) and the AME-W7 guard must
 * find zone symbols already declared. Zone references head symbol
 * updateRoutingDropdowns only at call time (defer order irrelevant for it).
 *
 * Lineage: zone bytes are taken from `git show <pin>:<path>` at runtime —
 * no fixture files, no hand-copied hashes (Cycle 19 rule).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
// C889 re-anchor 2026-11-11: PIN moved f4962ac1b -> 3b75aff1b because commit
// 3b75aff1b "fix(branding): expose Meta Llama brand in main provider list" edited
// ONE line INSIDE the zone (updateProviderHint groq hint, +26B, part L517) after the
// previous pin. Zone geometry unchanged (still L17-709, 709 lines); the pin now
// tracks the part's true last-touch commit so "part ends with part@PIN zone" stays a
// real byte-verbatim lineage proof instead of a stale window.
// 2026-11-15 re-anchor (same protocol): e6e021197 (#2992) replaced the part's LAST
// line inside the zone (auto-fetch .catch silent swallow -> bounded tagged warn,
// 1:1). Zone geometry unchanged (still L17-709, 709 lines); PIN follows the
// part's true last-touch commit per C889 precedent.
// 2026-11-19 re-anchor (ghost-pin repair): a history rewrite left e6e021197 a
// DANGLING object — `git show` still resolves it (so G1 stayed green), but
// `git merge-base --is-ancestor` fails, so G0 went red on a CLEAN main
// (verified 16:16Z on 15ae542ed, zero local changes). PIN moved to 4de20d0bb
// (#4023), the part's last-touch commit on main's REAL lineage (its only
// ancestor commit touching the part; it birthed the file with 709 insertions
// after the rewrite). Part bytes at BOTH pins verified byte-identical
// (35,894B, string-equal) BEFORE re-pinning — pure lineage repair, zero
// content drift; zone geometry unchanged (L17-709). C889 precedent. r208's
// AKM_BASE keeps the old pin (git-show-only, no ancestry check, still green)
// and is deliberately untouched.
const PIN = "804b2adcf"; // 2026-12-13: OpenAI model catalog completed (Luna/Terra/Cyber/6-Astra/6.1-Sol, 150->155); zone re-derived L17-715. C889 precedent. // 2026-12-05: #4910 changed DEFAULT_MODELS data (glm-5.4 routing); zone re-derived
// (L17-710) and the pin moved to the part's last-touch commit. C889 precedent; r208's AKM_BASE re-pinned separately.
const HEAD = "src/renderer/js/api-keys.js";
const PART = "src/renderer/js/api-keys-models.js";
const HTML = "src/renderer/index.html";
const RED_LINE = 40960; // scanner threshold: find -size +40k
const ZONE_START = 17; // 1-based, inclusive — DEFAULT_MODELS opener in part@PIN
const ZONE_END = 715; // 1-based, inclusive — last content line of part@PIN (trailing newline excluded)

const headSrc = fs.readFileSync(path.join(ROOT, HEAD), "utf8");
const partSrc = fs.readFileSync(path.join(ROOT, PART), "utf8");
const git = (file, rev = PIN) =>
  execFileSync("git", ["show", `${rev}:${file}`], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

const zone = () => {
  // C765 re-anchor: PIN is now a POST-split commit, so the family zone lives in
  // the PART file, not the pre-split head. Zone = family block inside part@PIN.
  const lines = git(PART).split("\n");
  return lines.slice(ZONE_START - 1, ZONE_END).join("\n") + "\n";
};

const FAMILY = [
  "DEFAULT_MODELS",
  "PROVIDER_ALIASES",
  "LOCAL_AI_PROVIDERS",
  "LOCAL_AI_DEFAULTS",
  "resolveProviderKey",
  "mergeDiscoveredIntoCanonical",
  "normalizeSurfaceBucketMap",
  "getDiscoveredBucket",
  "_skillModelsForSurface",
  "getFallbackBucketMap",
  "getSurfaceModels",
  "refreshModelDropdowns",
  "renderSurfaceModelOptions",
  "prefillProvider",
  "updateProviderHint",
  "findSavedApiKeyForProvider",
  "resolveRefreshApiKey",
  "updateModelDropdown",
  "fetchLocalModels",
];

describe("r30: api-keys-models middle-split lineage (Cycle 24)", () => {
  it("G0: pin commit is a real ancestor of HEAD (no ghost pin)", () => {
    execFileSync("git", ["merge-base", "--is-ancestor", PIN, "HEAD"], { timeout: 120000, cwd: ROOT });
  });

  it("G1: zone is byte-verbatim inside the part (git-derived, sha-stable)", () => {
    const z = zone();
    expect(partSrc.endsWith(z)).toBe(true);
    // The part must not smuggle the family in twice.
    expect(partSrc.indexOf(z[0])).toBeGreaterThanOrEqual(0);
    const once = partSrc.split("const DEFAULT_MODELS = {").length - 1;
    expect(once).toBe(1);
  });

  it("G2: head no longer declares any family symbol; part declares all 19", () => {
    for (const name of FAMILY) {
      const re = new RegExp(`^(?:async )?function ${name}\\b|^const ${name}\\b`, "m");
      expect(re.test(partSrc)).toBe(true);
      expect(re.test(headSrc)).toBe(false);
    }
  });

  it("G3: head seam intact — A tail runs straight into H7 banner", () => {
    const lines = headSrc.split("\n");
    const idx = lines.findIndex((l) => l.startsWith("// H7 fix"));
    expect(idx).toBeGreaterThan(0);
    // Immediately before the banner: empty line(s) then the closing brace of
    // scrollToAddKey (the last A-zone function).
    const before = lines.slice(Math.max(0, idx - 3), idx).join("\n");
    expect(before).toMatch(/\}\s*\n\s*$/);
  });

  it("G4: window riders for the family still live in the head load-time block", () => {
    for (const name of [
      "updateModelDropdown",
      "fetchLocalModels",
      "refreshModelDropdowns",
      "normalizeSurfaceBucketMap",
      "getSurfaceModels",
      "getFallbackBucketMap",
      "getDiscoveredBucket",
      "renderSurfaceModelOptions",
      "_skillModelsForSurface",
      "resolveRefreshApiKey",
      "findSavedApiKeyForProvider",
      "prefillProvider",
    ]) {
      expect(headSrc).toContain(`window.${name} = ${name};`);
    }
  });

  it("G5: defer chain wires part immediately BEFORE head (adjacency, exact tags)", () => {
    const html = fs.readFileSync(path.join(ROOT, HTML), "utf8");
    const partTag = '    <script defer src="js/api-keys-models.js"></script>\n';
    const headTag = '    <script defer src="js/api-keys.js"></script>\n';
    expect(html.split(partTag).length - 1).toBe(1);
    expect(html.split(headTag).length - 1).toBe(1);
    // u272 seam-1 slotted js/api-keys-mgmt.js between the models part and the head,
    // so strict partTag+headTag adjacency is no longer the invariant. The real
    // invariant: models part loads BEFORE head, and only api-keys family parts may
    // sit in between (no unrelated script smuggled into the seam).
    const iPart = html.indexOf(partTag);
    const iHead = html.indexOf(headTag);
    expect(iPart).toBeGreaterThan(0);
    expect(iHead).toBeGreaterThan(iPart);
    const between = html.slice(iPart + partTag.length, iHead);
    const betweenSrcs = (between.match(/src="([^"]+)"/g) || []).map((s) => s.slice(5, -1));
    expect(betweenSrcs.every((s) => /^js\/api-keys-[\w-]+\.js$/.test(s))).toBe(true);
  });

  it("G6: both files stay under the scanner red line (40,960B)", () => {
    expect(Buffer.byteLength(headSrc)).toBeLessThan(RED_LINE);
    expect(Buffer.byteLength(partSrc)).toBeLessThan(RED_LINE);
  });

  it("G7: knip knows the new entry file", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/api-keys-models.js");
    expect(pkg.knip.entry).toContain("src/renderer/js/api-keys.js");
  });

  it("G8: zone family stayed a closed set — no NEW top-level decls drifted into part", () => {
    const declRe = /^(?:async )?function [A-Za-z_$][\w$]*|^(?:const|let|var) [A-Za-z_$][\w$]*/gm;
    const decls = (partSrc.match(declRe) || [])
      .map((d) => d.replace(/^(?:async )?function |^(?:const|let|var) /, "").split(/[\s=(]/)[0])
      .filter((n) => n !== "MUST"); // header comment words never match ^; safety no-op
    const extra = decls.filter((n) => !FAMILY.includes(n));
    expect(extra).toEqual([]);
  });
});
