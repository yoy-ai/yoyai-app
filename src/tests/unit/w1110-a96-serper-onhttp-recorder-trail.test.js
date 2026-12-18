/**
 * W1110-A96 pin test — serper-search onHttp recorder silent-catch observability
 * Lane: fix/serper-onhttp-recorder-trail-w1110 (AME heartbeat 11:50)
 * Bug class (W1110-A96, found by scripts/audit-silent-catch.cjs at src/tools/serper-search.js:91):
 *   The D30 telemetry recorder (onHttp) is invoked inside
 *   `try { onHttp(resp.status); } catch (_) { ignored }`.
 *   A throwing recorder vanished with ZERO trail — exactly the silent-failure
 *   class the W1110 sweep removes (Bible §5 degradation trails).
 * Fix: bounded `console.debug("[Search] Serper onHttp recorder failed:", e && e.message)`
 *   (logger.debug is YOY_DEBUG-gated and invisible in production — A94/A95 precedent).
 *   Search must STILL succeed (telemetry never breaks the search) — unchanged.
 * Rig: same node-fetch mock as d30-search-http-health-cache.test.js (no network).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

const repoRoot = process.cwd();
const read = (p) => fs.readFileSync(path.join(repoRoot, p), "utf8");

// Healthy 200 response with organic results.
vi.mock("node-fetch", () => ({
  default: async () => ({
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    text: async () => "",
    json: async () => ({
      organic: [{ title: "T", link: "https://x.test/a", snippet: "S" }],
    }),
  }),
}));

// Capture via vi.spyOn(console, "debug") — global object, zero CJS-interop risk
// (a vi.mock of runtime/logger.js does not reliably intercept the serper
// module's CJS require across vitest's module registry — fail-first evidence
// in the 11:54/11:55 runs: A96-2 red while the real logger was level-gated).
async function captureConsoleDebug(fn) {
  const lines = [];
  const spy = vi.spyOn(console, "debug").mockImplementation((...a) => lines.push(a.map(String).join(" ")));
  try {
    await fn();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

import serper from "../../tools/serper-search.js";

describe("W1110-A96 — serper onHttp recorder failure leaves a bounded trail", () => {
  it("A96-1: throwing recorder does NOT break the search (results still returned)", async () => {
    const res = await serper.searchSerper("hello serper", "k", 5, () => {
      throw new Error("recorder exploded");
    });
    expect(Array.isArray(res)).toBe(true);
    expect(res.length).toBeGreaterThan(0);
    expect(res[0]).toMatchObject({ source: "serper", url: "https://x.test/a" });
  });

  it("A96-2: failure leaves a debug trail with the recorder error message", async () => {
    const lines = await captureConsoleDebug(() =>
      serper.searchSerper("trail serper", "k", 5, () => {
        throw new Error("recorder exploded");
      }),
    );
    expect(lines.some((l) => l.includes("Serper onHttp recorder failed:") && l.includes("recorder exploded"))).toBe(
      true,
    );
  });

  it("A96-3 (anti-regression): zero empty catches remain in serper-search.js", () => {
    const src = read("src/tools/serper-search.js");
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*(\/\*[^*]*\*\/\s*)?\}/);
  });

  it("A96-4: healthy recorder — no failure trail, status forwarded", async () => {
    const seen = [];
    const lines = await captureConsoleDebug(() => serper.searchSerper("healthy serper", "k", 5, (s) => seen.push(s)));
    expect(seen).toContain(200);
    expect(lines.some((l) => l.includes("recorder failed"))).toBe(false);
  });

  it("A96-5 (bounded): trail region passes e && e.message only — no JSON.stringify", () => {
    const src = read("src/tools/serper-search.js");
    const m = src.match(/catch \(e\) \{([\s\S]{0,600}?console\.debug[^;]*;)[\s\S]{0,80}?\}/);
    expect(m).not.toBeNull();
    expect(m[1]).toContain("console.debug");
    expect(m[1]).toContain("e && e.message");
    expect(m[1]).not.toContain("JSON.stringify");
  });
});
