// W1109-A5 — gmail-oauth.js OAuth callback timeout handle must be released.
// Regression guard: the 5-minute Promise.race timeout handle used to be dropped,
// leaving a 300s zombie timer pinning the loopback redirect server + closure
// after the user had already completed consent in seconds.
//
// C958 (2026-11-12): rewritten from node:test to vitest — the repo's unit
// runner is vitest, so the node:test build reported "No test suite found in
// file" and the whole guard was silently dead at the file level. Assertions
// are unchanged; only the framework binding moved.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(__dirname, "..", "..", "email", "gmail-oauth.js");
const src = fs.readFileSync(SRC, "utf8");

describe("w1109-a5 gmail-oauth timeout release", () => {
  it("A5-1: timeout handle is bound (not dropped inline)", () => {
    expect(src.includes("let _oauthTimeoutHandle = null;")).toBe(true);
    expect(src.includes("_oauthTimeoutHandle = setTimeout(")).toBe(true);
  });

  it("A5-2: the losing side is released (clearTimeout in finally)", () => {
    expect(src.includes("clearTimeout(_oauthTimeoutHandle);")).toBe(true);
    const finallyIdx = src.indexOf("} finally {");
    const clearIdx = src.indexOf("clearTimeout(_oauthTimeoutHandle);");
    expect(clearIdx).toBeGreaterThan(finallyIdx);
  });

  it("A5-3: handle is unref'd so it cannot hold the process open", () => {
    expect(src.includes('typeof _oauthTimeoutHandle.unref === "function"')).toBe(true);
  });

  it("A5-4: the old dropped-handle pattern must not come back", () => {
    const bad = /new Promise\(\(_, reject\) =>\s*\n\s*setTimeout\(\(\) => reject\(new Error\("OAuth timed out/;
    expect(bad.test(src)).toBe(false);
  });

  it("A5-5: redirect server is still closed on the success path", () => {
    expect(src.includes("server.close();")).toBe(true);
  });
});
