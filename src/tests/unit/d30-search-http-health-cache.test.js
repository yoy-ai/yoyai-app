/**
 * D30 — Search & Web Intelligence: provider HTTP-status health-cache coverage.
 *
 * Bug class this guards against (D30-F001):
 *   search-tiered.js owns a provider health cache (#1, 2026-09-16): a key that
 *   returns 401/403 (bad/expired) or 429 (rate-limited) is parked for 10 minutes
 *   so a dead key is NOT re-tried on every single query. The recorder is the
 *   module-level `fetch` wrapper in search-tiered.js, which calls
 *   `_recordHttp(status)`; `_tryApiKey` then reads `_authStatusFrom(_httpLog)`
 *   and calls `_coolKey()`.
 *
 *   DEFECT: `serper-search.js` and `meta-search.js` each declare their OWN local
 *   `const fetch`, so their HTTP status NEVER reached `_recordHttp`. Result:
 *   a dead/expired/rate-limited serper or tavily key yielded `_httpLog === []` →
 *   `_authStatusFrom()` returned null → `_coolKey()` was never called → the key
 *   was retried on EVERY query. That contradicted the cache's own documented
 *   contract ("Every fetch records its response status... parked for 10 minutes
 *   instead of being re-tried on every single query") and defeated the cache for
 *   the two paid-tier providers (card test point: "付費 key 缺失/失效").
 *
 * Fail-first evidence (before the fix): tests 1 & 2 were RED with the exact
 * assertion error `expected [] to include 401`; the wiring assertions were RED
 * too (search-tiered passed no recorder). After the fix: all green.
 *
 * Pure-logic / source-wiring tests — no network.
 */

import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";

const repoRoot = process.cwd();
const read = (p) => fs.readFileSync(path.join(repoRoot, p), "utf8");

// Force a 401 (bad/expired key) from every fetch.
vi.mock("node-fetch", () => ({
  default: async () => ({
    ok: false,
    status: 401,
    headers: { get: () => "application/json" },
    text: async () => "",
    json: async () => ({}),
  }),
}));

import serper from "../../tools/serper-search.js";
import meta from "../../tools/meta-search.js";

describe("D30-F001 — HTTP status reaches the provider health cache", () => {
  it("searchSerper forwards the HTTP status to the recorder (fail-first: seen was [])", async () => {
    const seen = [];
    await serper.searchSerper("some query", "dead-serper-key", 5, (s) => seen.push(s));
    expect(seen).toContain(401);
  });

  it("searchTavily forwards the HTTP status to the recorder (fail-first: seen was [])", async () => {
    const seen = [];
    await meta.searchTavily("some query", "dead-tavily-key", 5, (s) => seen.push(s));
    expect(seen).toContain(401);
  });

  it("serper-search.js reports the HTTP status through the onHttp recorder", () => {
    const src = read("src/tools/serper-search.js");
    expect(src).toContain('typeof onHttp === "function"');
    expect(src).toContain("onHttp(resp.status)");
  });

  it("meta-search.js reports the HTTP status through the onHttp recorder", () => {
    const src = read("src/tools/meta-search.js");
    expect(src).toContain('typeof onHttp === "function"');
    expect(src).toContain("onHttp(resp.status)");
  });

  it("tieredSearch wires _recordHttp into BOTH serper and tavily", () => {
    const src = read("src/tools/search-tiered.js");
    expect(src).toContain("searchSerper(query, key, count, _recordHttp)");
    expect(src).toContain("searchTavily(query, key, count, _recordHttp)");
  });
});
