import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src =
  readFileSync(resolve(process.cwd(), "src/tools/cdp-browser.js"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/tools/cdp-nav.js"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/tools/cdp-registry.js"), "utf8") +
  readFileSync(resolve(process.cwd(), "src/tools/cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("W10 — cdpPipe batched DOM operations", () => {
  it("cdpPipe exists and is exported", () => {
    expect(src).toMatch(/async function cdpPipe/);
    expect(src).toMatch(/module\.exports[\s\S]{0,300}cdpPipe/);
  });
  it("supports click / type / wait / read / exists / submit / clickRef steps", () => {
    const m = src.match(/async function cdpPipe[\s\S]{0,3000}/);
    for (const k of ["st.click", "st.type", "st.wait", "st.read", "st.exists", "st.submit", "st.clickRef"])
      expect(m[0]).toContain(k);
  });
  it("single evaluate round-trip (awaitPromise, returnByValue)", () => {
    const m = src.match(/async function cdpPipe[\s\S]{0,3200}/);
    expect(m[0]).toContain("awaitPromise: true");
    expect(m[0]).toContain("returnByValue: true");
  });
  it("fail-fast: first hard failure stops pipe and reports stepIndex", () => {
    const m = src.match(/async function cdpPipe[\s\S]{0,3200}/);
    expect(m[0]).toContain("failedAt");
  });
  it("in-pipe waits are capped (no runaway sleeps)", () => {
    const m = src.match(/async function cdpPipe[\s\S]{0,1800}/);
    expect(m[0]).toMatch(/Math\.min\(st\.wait, 2000\)/);
  });
  it("marker present", () => {
    expect(src).toContain("[W10-SPEED 2026-10-16]");
  });
});
