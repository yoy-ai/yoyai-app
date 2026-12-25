/**
 * P1 regression — web search: performance ordering + model-safety.
 * Boss directive 2026-11-07/08:
 *   "先自動去找 看看我們的用戶有什麼 API 和 Key 都可以用的，然後就用最高性能的
 *    web search service from 他們的 provider 先用他們的"
 *
 * Three bug classes locked here:
 *
 * 1. LEGACY-KEY PRIVILEGE — `enhanced.webSearch` stores { enabled, apiKey } with
 *    NO provider field. The old code did `searchEnh.provider || "brave"` and gave
 *    that key slot 0 of every search, so a user holding an OpenAI/Perplexity key
 *    still had Brave run first. Only an EXPLICIT provider choice may take slot 0.
 *
 * 2. PERFORMANCE ORDER — keys must be ranked by real web-search quality
 *    (grounded answer engines before raw SERP indexes before chat-plugin search),
 *    not by save order.
 *
 * 3. MODEL SAFETY — a search backend must never be handed a model that the
 *    registry does not flag webSearch === true. grok-4.7 exists in the registry
 *    but has NO webSearch capability; hardcoding it made every xAI search a 400
 *    that fell silently through to the floor. `!== false` also let unverified
 *    models through (undefined !== false).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const wtSrc = fs.readFileSync(path.join(repoRoot, "src/tool-handlers/web-tools.js"), "utf8");
const stpSrc = fs.readFileSync(path.join(repoRoot, "src/tools/search-tiered-providers.js"), "utf8");

// ── non-vacuity guards ────────────────────────────────────────────────────────
function sliceBetween(src, start, end, label) {
  const i = src.indexOf(start);
  const j = src.indexOf(end, i + 1);
  if (i === -1 || j === -1) throw new Error(`marker missing for ${label} (start=${i}, end=${j})`);
  return src.slice(i, j);
}

describe("P1 — web search performance ordering (Boss directive 2026-11-08)", () => {
  it("only an explicit provider takes slot 0 — a provider-less legacy key does not", () => {
    const block = sliceBetween(wtSrc, "let dedicatedEntry = null;", "// 2. General API keys", "dedicatedEntry block");
    // the guarded form must require a declared provider
    expect(block).toContain("_declaredProvider &&");
    expect(block).toContain('_declaredProvider !== "serpapi"');
    // the old `searchEnh.provider || "brave"` default must be gone
    expect(block).not.toMatch(/searchEnh\.provider\s*\|\|\s*"brave"/);
  });

  it("PERFORMANCE_ORDER puts grounded answer engines ahead of chat-plugin search", () => {
    const block = sliceBetween(wtSrc, "const PERFORMANCE_ORDER = [", "];", "PERFORMANCE_ORDER");
    const order = [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    expect(order.length).toBeGreaterThan(15); // non-vacuity

    const idx = (p) => order.indexOf(p);
    // grounded/citation engines first
    expect(idx("perplexity")).toBeLessThan(idx("brave"));
    expect(idx("openai")).toBeLessThan(idx("brave"));
    expect(idx("google")).toBeLessThan(idx("brave"));
    expect(idx("anthropic")).toBeLessThan(idx("brave"));
    // raw SERP indexes before chat-plugin search
    expect(idx("serper")).toBeLessThan(idx("zai"));
    expect(idx("brave")).toBeLessThan(idx("qwen"));
  });

  it("ranking is applied to the tail (save order cannot win)", () => {
    expect(wtSrc).toContain("tail.sort((a, b) => rank(a.provider) - rank(b.provider))");
  });
});

describe("P1 — provider model safety (registry-verified web search)", () => {
  it("xAI resolves through the registry with a webSearch-capable fallback", () => {
    expect(stpSrc).toContain('_resolveSearchModel("xai", "grok-4.6")');
    // the unverified model must not be hardcoded anywhere as a search model
    expect(stpSrc).not.toMatch(/return\s+"grok-4\.7"/);
  });

  it("every search backend resolves its model through _resolveSearchModel", () => {
    for (const pair of [
      ['_resolveSearchModel("openai"', "openai"],
      ['_resolveSearchModel("google"', "google"],
      ['_resolveSearchModel("anthropic"', "anthropic"],
      ['_resolveSearchModel("qwen"', "qwen"],
      ['_resolveSearchModel("xai"', "xai"],
    ]) {
      expect(stpSrc, `missing resolver call for ${pair[1]}`).toContain(pair[0]);
    }
  });

  it("capability test is === true, never !== false (undefined must not pass)", () => {
    const block = sliceBetween(stpSrc, "function _resolveSearchModel(", "return fallback;", "_resolveSearchModel body");
    expect(block).toContain("d.capabilities?.webSearch === true");
    expect(block).not.toContain("webSearch !== false");
  });

  it("nano/lite tiers are ranked behind solid tiers for search synthesis", () => {
    const block = sliceBetween(stpSrc, "const usable = models.filter", "return fallback;", "usable-model block");
    expect(block).toMatch(/\/nano\|lite\/i/);
    expect(block).toContain("const pool = solid.length > 0 ? solid : usable;");
  });
});

// [SITE-CONSENT-REANCHOR 2026-12-13] This guard pins web-tools.js, whose router
// default changed. An unset browserMode must NOT fall through to the user's real
// profile: "auto" cascades there, so the only honest default is "isolated".
describe("P1 re-anchor — the web-tools router never defaults to the real profile", () => {
  const fs = require("fs");
  const path = require("path");
  const wt = fs.readFileSync(path.resolve(__dirname, "../../tool-handlers/web-tools.js"), "utf8");

  it("browserMode defaults to 'isolated', never 'auto'", () => {
    // [2026-12-24 re-anchor LANE-WORKFLOW] no pin = isolated (backend). browserMode is an
    // allowance now, not the routing default — the user lane needs control_user_browser.
    expect(wt).toMatch(/const browserMode = _pin \|\| sec\.browserMode \|\| "isolated";/);
    expect(wt).not.toMatch(/const browserMode = sec\.browserMode \|\| "auto";/);
  });
});
