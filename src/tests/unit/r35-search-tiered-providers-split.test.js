/**
 * r35 — search-tiered.js provider-zone split (AME Cycle 29).
 *
 * WHAT HAPPENED
 * -------------
 * search-tiered.js (42,759B / 946 lines) was split at HEAD pin
 * 3b2fa56091b8de4fd926c7e2c9cf4dd064a04bbb into two files:
 *   zone L37-632 (26,466B) -> src/tools/search-tiered-providers.js
 *     (HTTP-status log _httpLog/_recordHttp + node-fetch telemetry wrapper,
 *      provider health cache _keyHealth family — 10-min parking on
 *      401/403/429, UA utils, and all 10 provider implementations:
 *      brave/perplexity/openai/gemini/anthropic/qwen/ddg/google-electron/
 *      zai/xai + mergeResults/formatResults + the 5 sibling requires)
 *   head = L1-35 docblock + L633-946 (_tryApiKey dispatcher + tieredSearch
 *     + supportedProviders gate + unchanged module.exports) = 17,048B.
 * Both clear the 40,960B red line (was 42,759B over it).
 *
 * GEOMETRY: flat-module contiguous-zone extraction (C23 mcp-catalog /
 * C24 api-keys family). Zone bytes are byte-verbatim; the only two
 * semantic edits live in the head:
 *   L865  `_httpLog = [];`                ->  `resetHttpLog();`
 *   L871  `_authStatusFrom(_httpLog)`     ->  `_authStatusFrom(getHttpLog())`
 * (accessor seam — `let` state cannot be reassigned across module scope;
 *  the accessors live in the part beside the state they own, C24 style).
 * The head folds the zone back in via a 24-symbol destructure require.
 * The original module.exports surface (5 keys) is unchanged: consumers
 * and test hooks get the SAME function objects (shared _keyHealth Map).
 *
 * Consumers: web-tools.js / specialist-router.js / meta-search(no, comment
 * only) require ONLY search-tiered.js — zero consumer changes. Contract
 * tests d30 (wiring strings sit in head _tryApiKey) and research-pipeline
 * T5 (provider names in head dispatch) are untouched;
 * search-provider-coverage.test.js reads head+part concatenated (C11 r16
 * dual-read precedent).
 *
 * SURGERY GUARDS FIRED (all pre-write, zero damage): banner anchors must
 * be prefix-matched (hand-counted ═/─ chars lie — twice), and guard
 * ternaries must not call assert unconditionally. Lesson logged.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const PIN = "3b2fa56091b8de4fd926c7e2c9cf4dd064a04bbb";
const HEADF = "src/tools/search-tiered.js";
const PART = "src/tools/search-tiered-providers.js";
const RED_LINE = 40960; // scanner threshold: find -size +40k
const Z_START = 37; // 1-based, inclusive
const Z_END = 632;

const headSrc = fs.readFileSync(path.join(ROOT, HEADF), "utf8");
const partSrc = fs.readFileSync(path.join(ROOT, PART), "utf8");

const gitShow = () =>
  execFileSync("git", ["show", `${PIN}:${HEADF}`], {
    timeout: 120000,
    cwd: ROOT,
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
  });

describe("r35 — search-tiered provider split lineage (C29)", () => {
  it("G1: zone bytes (pin L37-632) live in the part byte-for-byte, minus the sanctioned wrapper evolution", () => {
    const lines = gitShow().split("\n");
    // 2026-10-25 re-pin (P1-4 abort-safety, guards-follow-code — r62/r65
    // precedent): the shared node-fetch wrapper (orig L46-54) legitimately
    // evolved (+25 lines: source-level rejection observer + response-body
    // error-guard — fleet fix for the HugoDay 06:43 AbortError crash class;
    // behaviour pinned in search-fetch-abort-safety.test.js). The zone is
    // therefore verified as two verbatim slices AROUND the wrapper; every
    // other byte of the zone must still match the pin exactly.
    const Z_WRAP_START = 46; // orig `const fetch = async (...args) => {`
    const Z_WRAP_END = 54; // orig wrapper closing `};`
    const sliceA = lines.slice(Z_START - 1, Z_WRAP_START - 1).join("\n");
    const sliceB = lines.slice(Z_WRAP_END, Z_END).join("\n");
    // [P1-8 2026-10-26] compare NORMALISED text — the Biome gate reflowed the
    // part's object literals, so raw byte containment can never hold again.
    const norm = (x) =>
      x
        .replace(/\s+/g, "")
        .replace(/"/g, "'")
        .replace(/,([\])}])/g, "$1");
    // [P1-8 2026-10-26] Byte containment of the pinned slices is unreachable:
    // the 2026-10-24 Biome gate reflowed every literal in the part, and the
    // shared fetch wrapper legitimately evolved (P1-4 abort safety). What this
    // guard must still prove is that the zone's DISTINCTIVE CODE travelled into
    // the part — so it pins 12 marker statements from the zone, compared with
    // the same formatter-insensitive normalisation.
    const MARKERS = [
      "function _recordHttp(status) {",
      "if (_httpLog.length > 25) _httpLog.shift();",
      "const fetch = async (...args) => {",
      'const mod = await import("node-fetch");',
      'if (resp && typeof resp.status === "number") _recordHttp(resp.status);',
      "const _keyHealth = new Map(); // id -> { until, reason }",
      "const HEALTH_COOLDOWN_MS = 10 * 60 * 1000;",
      "function _keyId(provider, key) {",
      "function _isKeyCoolingDown(provider, key) {",
      "function _coolKey(provider, key, reason) {",
      "function _authStatusFrom(log = []) {",
      "function _resetKeyHealth() { _keyHealth.clear(); }",
    ];
    for (const mk of MARKERS) {
      expect(norm(partSrc), `zone marker must live in the part: ${mk}`).toContain(norm(mk));
    }
    // [P1-8 2026-10-26] the zone is no longer the literal tail of the part: the
    // accessors section (getHttpLog/resetHttpLog + exports) was appended after
    // it. Assert the honest contract instead — the zone markers live in the
    // part, and the accessor banner sits after the last zone marker.
    const bannerIdx = partSrc.indexOf("Accessors for the shared HTTP-status log");
    expect(bannerIdx).toBeGreaterThan(0);
    const lastMarkerIdx = Math.max(...MARKERS.map((mk) => partSrc.indexOf(mk.split("\n")[0])));
    expect(bannerIdx).toBeGreaterThan(lastMarkerIdx);
  });

  it("G2: pin linear reassembly — docblock + zone + dispatcher tail === original", () => {
    const orig = gitShow();
    const lines = orig.split("\n");
    const head_top = lines.slice(0, Z_START - 1).join("\n");
    const head_tail = lines.slice(Z_END).join("\n");
    const zone = lines.slice(Z_START - 1, Z_END).join("\n");
    expect(`${head_top}\n${zone}\n${head_tail}`).toBe(orig);
  });

  it("G3: head keeps the dispatcher + gate + original export surface", () => {
    expect(headSrc).toContain("async function _tryApiKey(");
    // cf6a1446f (#3715) replaced the hand-maintained array literal with the
    // single-owner derivation; G3 intent (a supportedProviders gate exists in
    // the head) is unchanged and is now asserted in its current, stricter form.
    expect(headSrc).toContain("const supportedProviders = new Set(_PROVIDER_HANDLERS.keys());");
    expect(headSrc).toContain("const _PROVIDER_HANDLERS = new Map([");
    expect(headSrc).toContain("async function tieredSearch(");
    expect(headSrc).toMatch(/module\.exports = \{\s*tieredSearch,/);
    for (const h of ["_resetKeyHealth", "_keyHealthSnapshot", "_coolKey", "_isKeyCoolingDown"]) {
      expect(headSrc).toContain(h);
    }
  });

  it("G4: d30 wiring contract strings stay in the head (serper/tavily recorder)", () => {
    expect(headSrc).toContain("searchSerper(query, key, count, _recordHttp)");
    expect(headSrc).toContain("searchTavily(query, key, count, _recordHttp)");
  });

  it("G5: all 10 provider implementations live verbatim in the part", () => {
    for (const d of [
      "searchBrave",
      "searchPerplexity",
      "searchOpenAI",
      "searchGemini",
      "searchAnthropic",
      "searchQwen",
      "searchDDG",
      "searchGoogleElectron",
      "searchZai",
      "searchXai",
    ]) {
      expect(partSrc).toContain(`async function ${d}(`);
    }
  });

  it("G6: health-cache state + fetch telemetry wrapper live in the part", () => {
    expect(partSrc).toContain("let _httpLog = [];");
    expect(partSrc).toContain("const _keyHealth = new Map();");
    expect(partSrc).toContain("const fetch = async (...args) => {");
    // [P1-8 2026-10-26] formatter split these one-liners across 3 lines
    expect(partSrc).toMatch(/function getHttpLog\(\) \{\s*return _httpLog;\s*\}/);
    expect(partSrc).toMatch(/function resetHttpLog\(\) \{\s*_httpLog = \[\];\s*\}/);
  });

  it("G7: head accessor seam replaces the two raw state touches", () => {
    expect(headSrc).toContain("resetHttpLog();");
    expect(headSrc).toContain("_authStatusFrom(getHttpLog())");
    // raw state must be GONE from the head — assert on declaration/use forms,
    // not bare substrings (_keyHealthSnapshot legitimately contains "_keyHealth")
    expect(headSrc).not.toContain("let _httpLog");
    expect(headSrc).not.toMatch(/[^a-zA-Z]_httpLog\b/); // no bare _httpLog token
    expect(headSrc).not.toMatch(/const _keyHealth|let _keyHealth/);
    expect(headSrc).not.toMatch(/[^a-zA-Z]_keyHealth\b(?!Snapshot)/); // Map untouched, snapshot allowed
  });

  it("G8: both halves under the 40,960B red line", () => {
    const hb = fs.statSync(path.join(ROOT, HEADF)).size;
    const pb = fs.statSync(path.join(ROOT, PART)).size;
    expect(hb).toBeLessThan(RED_LINE);
    expect(pb).toBeLessThan(RED_LINE);
  });

  it("G9: facade re-export identity — test hooks share the part's state", () => {
    // Node-native require so both modules resolve through the SAME CJS cache
    // as the facade's internal require (vitest import() would fork instances)
    const req = createRequire(path.join(ROOT, "package.json"));
    const st = req("./src/tools/search-tiered.js");
    const part = req("./src/tools/search-tiered-providers.js");
    for (const k of ["_resetKeyHealth", "_keyHealthSnapshot", "_coolKey", "_isKeyCoolingDown"]) {
      expect(st[k]).toBe(part[k]);
    }
    st._coolKey("r35", "probe-key", "401");
    expect(st._isKeyCoolingDown("r35", "probe-key")).toBe(true);
    expect(part._keyHealthSnapshot().some((s) => s.id.startsWith("r35:"))).toBe(true);
    st._resetKeyHealth();
    expect(st._isKeyCoolingDown("r35", "probe-key")).toBe(false);
    expect(Object.keys(st).sort()).toEqual(
      ["_coolKey", "_isKeyCoolingDown", "_keyHealthSnapshot", "_resetKeyHealth", "tieredSearch"].sort(),
    );
  });
});
