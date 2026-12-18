// p7-census-cache.test.js — the census must be fast enough to be trusted.
//
// WHY (2026-11-25): inside a full `vitest run` the silent-catch audit took 31,299ms
// (1,500 files parsed per invocation, ~28 invocations). Every census test has a 15s
// test timeout, so ~30 tests failed in the suite while passing in isolation. A merge
// gate that reports red on a green tree is worse than no gate — I merged on a batch
// result earlier tonight precisely because this signal was unreadable.
//
// The parse depends only on (path, mtime, size), so the audit caches its stdout keyed
// on that signature. This test pins the two properties that matter: the SECOND run is
// dramatically faster, and the cached output is byte-identical to a fresh parse.

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SCRIPT = path.join(ROOT, "scripts/audit-silent-catch.cjs");

function run(args) {
  const t0 = Date.now();
  let out = "";
  let code = 0;
  try {
    out = execFileSync("node", [SCRIPT, ...args], { encoding: "utf8", timeout: 120000 });
  } catch (e) {
    out = String(e.stdout || "");
    code = e.status || 1;
  }
  return { out, code, ms: Date.now() - t0 };
}

describe("silent-catch census cache (P7)", () => {
  it("the second run is served from cache and agrees with a fresh parse", () => {
    // warm the cache (this run may be the slow one)
    run(["--json"]);
    const cold = run(["--json", "--no-cache"]);
    const warm = run(["--json"]);

    expect(warm.out).toBe(cold.out); // cached output is byte-identical
    expect(warm.ms).toBeLessThan(Math.max(1500, cold.ms / 2)); // and it is actually faster
  }, 180000);

  it("writes a cache file into the OS temp dir (not the repo)", () => {
    run(["--json"]);
    const tmp = os.tmpdir();
    const files = fs.readdirSync(tmp).filter((f) => f.startsWith("yoy-silent-catch-"));
    expect(files.length).toBeGreaterThan(0);
  }, 180000);

  it("--no-cache still parses and reports the same verdict line", () => {
    const fresh = run(["--json", "--no-cache"]);
    expect(fresh.out).toMatch(/PASS: \d+ site\(s\) <= baseline/);
  }, 180000);
});
