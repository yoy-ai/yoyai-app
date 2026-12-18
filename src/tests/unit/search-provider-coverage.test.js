/**
 * Regression test — web-search provider coverage consistency.
 *
 * Bug class this guards against:
 *   search-tiered.js had a `supportedProviders` gate that listed FEWER providers
 *   than `_tryApiKey()` actually implemented. Result: a user's Z.AI/GLM or xAI
 *   key never powered search even though the implementation existed — the search
 *   silently skipped the key and dropped to the DDG/Google floor.
 *
 * The test asserts the gate set and the _tryApiKey dispatch table stay in sync,
 * and that web-tools.js SEARCH_CAPABLE covers every implemented provider.
 *
 * Vacuity guard: the old version sliced with bare indexOf(), so any reformat of a
 * marker made the slices empty and every "sets are equal" assertion passed on two
 * empty sets — the exact drift this suite exists to catch went undetected. Marker
 * extraction now throws when a marker is missing, and a non-vacuity test asserts
 * the parsed sets are non-empty.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const stPath = path.join(repoRoot, "src/tools/search-tiered.js");
const stpPath = path.join(repoRoot, "src/tools/search-tiered-providers.js");
const wtPath = path.join(repoRoot, "src/tool-handlers/web-tools.js");

// AME Cycle 29 split: provider implementations moved to
// search-tiered-providers.js; the supportedProviders gate and _tryApiKey
// dispatch stay in the search-tiered.js facade. Text-contract reads
// concatenate both halves so every assertion below keeps its meaning.
const stSrc =
  fs.readFileSync(stPath, "utf8") + fs.readFileSync(stpPath, "utf8");
const wtSrc = fs.readFileSync(wtPath, "utf8");

function parseQuotedList(block) {
  return [...block.matchAll(/"([a-z0-9._-]+)"/gi)].map((m) => m[1]);
}

/**
 * Extract the quoted members of a `new Set([...])` literal.
 * Throws (instead of returning an empty set) when a marker is missing or
 * reformatted, so drift can never pass vacuously.
 */
function extractQuotedSet(src, startMarker, endMarker, label) {
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`[${label}] start marker not found: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  if (end === -1) throw new Error(`[${label}] end marker not found: ${endMarker}`);
  return new Set(parseQuotedList(src.slice(start + startMarker.length, end)));
}

// [re-pin 2026-11-19] The gate and the dispatch chain are now ONE registry:
//   const _PROVIDER_HANDLERS = new Map([["brave", _handlerBrave], ...])
// `supportedProviders.has(key)` is `_PROVIDER_HANDLERS.has(key)`, so a provider cannot be gated without an
// implementation. Parse the Map; throw when the marker is gone (never return an empty set silently).
function extractMapKeys(src, startMarker, label) {
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`[${label}] map marker not found: ${startMarker}`);
  const end = src.indexOf("]);", start + startMarker.length);
  if (end === -1) throw new Error(`[${label}] map terminator not found`);
  const block = src.slice(start + startMarker.length, end);
  const pairs = [...block.matchAll(/\[\s*"([a-z0-9._-]+)"\s*,\s*([A-Za-z0-9_$.]+)\s*\]/gi)].map((m) => ({
    key: m[1],
    handler: m[2],
  }));
  return pairs;
}

const HANDLER_PAIRS = extractMapKeys(
  stSrc,
  "const _PROVIDER_HANDLERS = new Map([",
  "PROVIDER_HANDLERS_MAP",
);
const GATE = new Set(HANDLER_PAIRS.map((h) => h.key));
// Dispatch and gate are the same registry by construction; keep the name so the assertions below still read as
// "is this provider actually serviced", and add the handler-existence check separately.
const DISPATCH = GATE;

const CAPABLE = extractQuotedSet(
  wtSrc,
  "const SEARCH_CAPABLE = new Set([",
  "]);",
  "CAPABLE",
);

describe("web-search provider coverage", () => {
  it("parses non-empty provider sets (guards against vacuous passes)", () => {
    expect(GATE.size, "GATE parsed empty — marker drift or vacuous assert").toBeGreaterThan(0);
    expect(
      DISPATCH.size,
      "DISPATCH parsed empty — marker drift or vacuous assert",
    ).toBeGreaterThan(0);
    expect(
      CAPABLE.size,
      "CAPABLE parsed empty — marker drift or vacuous assert",
    ).toBeGreaterThan(0);
  });

  it("every implemented provider is allowed through the tier-1 gate", () => {
    const blocked = [...DISPATCH].filter((p) => !GATE.has(p));
    expect(blocked, `providers implemented but blocked by gate: ${blocked.join(", ")}`).toEqual([]);
  });

  it("every gated provider has an implementation", () => {
    const unimplemented = [...GATE].filter((p) => !DISPATCH.has(p));
    expect(unimplemented, `gated but not implemented: ${unimplemented.join(", ")}`).toEqual([]);
  });

  it("every registry key points at a handler that exists in the source", () => {
    // The Map merges gate+dispatch, so the remaining failure mode is a key bound to a missing/renamed function.
    const missing = HANDLER_PAIRS.filter((h) => {
      const name = h.handler.replace(/^this\./, "");
      return !new RegExp(`(function\\s+${name}\\b|const\\s+${name}\\s*=)`).test(stSrc);
    }).map((h) => `${h.key}->${h.handler}`);
    expect(missing, `registry keys bound to a missing handler: ${missing.join(", ")}`).toEqual([]);
  });

  it("GLM / Z.AI keys can power search (regression: gate previously blocked them)", () => {
    expect(GATE.has("zai")).toBe(true);
    expect(GATE.has("glm")).toBe(true);
    expect(DISPATCH.has("zai")).toBe(true);
  });

  it("xAI / Grok keys can power search", () => {
    expect(GATE.has("xai")).toBe(true);
    expect(GATE.has("grok")).toBe(true);
  });

  it("Anthropic + Qwen search are implemented and gated", () => {
    expect(stSrc).toContain("async function searchAnthropic(");
    expect(stSrc).toContain("async function searchQwen(");
    expect(GATE.has("anthropic")).toBe(true);
    expect(GATE.has("qwen")).toBe(true);
  });

  it("web-tools key collector covers every gated provider", () => {
    const missing = [...GATE].filter((p) => !CAPABLE.has(p) && p !== "custom");
    expect(missing, `gated providers missing from SEARCH_CAPABLE: ${missing.join(", ")}`).toEqual(
      [],
    );
  });

  it("no superseded hardcoded model IDs in search paths", () => {
    expect(stSrc).not.toContain("grok-4-1-fast");
    expect(stSrc).not.toContain("gemini-2.0-flash");
    expect(stSrc).not.toContain('"gpt-4o-mini"');
  });
});
