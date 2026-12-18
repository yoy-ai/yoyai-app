/**
 * W60 guard — renderer await safety (unprotected `await window.YOY.*`)
 *
 * Locks three things:
 *   1. the DETECTOR keeps working (anti-neuter: it must still flag an unsafe
 *      await, so nobody can "fix" the audit by making it blind);
 *   2. the three false-positive classes that a naive v1 would report
 *      (try/catch, try/finally, `.catch()` chain) stay silent;
 *   3. the save-failure feedback copy stays in the renderer.
 */

import { describe, it, expect } from "vitest";
import path from "path";
import fs from "fs";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const audit = require("../../../scripts/audit-renderer-await-safety.js");

const RENDERER = path.join(process.cwd(), "src", "renderer");
const SRC = path.join(process.cwd(), "src");

// Single owner for "put a renderer body under the detector, read channels back".
// Seven fixtures hand-spelled the `async function f() { ... }` wrapper and two
// sites hand-spelled audit.auditSource(src) then field-picked the report, so the
// harness shape and the report shape each had to be re-edited at every case.
// chanOf is the only way a channel assertion is spelled now.
const auditOf = (src) => audit.auditSource(src);
const FN = (body) => `async function f() { ${body} }`;
const chanOf = (body) => auditOf(FN(body)).unsafe.map((u) => u.channel);

describe("W60 — renderer await safety detector", () => {
  it("flags an unprotected awaited bridge call (anti-neuter)", () => {
    expect(chanOf(`btn.disabled = true; await window.YOY.saveSecurity(cfg); btn.disabled = false;`)).toEqual([
      "saveSecurity",
    ]);
  });

  it("flags an await inside a catch block (catch body is NOT protected)", () => {
    expect(chanOf(`try { await window.YOY.a(); } catch (e) { await window.YOY.b(); }`)).toEqual(["b"]);
  });

  it("FP-1: does NOT flag an await inside a try block", () => {
    expect(chanOf(`try { await window.YOY.saveSecurity(cfg); } catch (e) { showToast(e.message); }`)).toEqual([]);
  });

  it("FP-2: does NOT flag an await inside try/finally (finally still runs)", () => {
    expect(chanOf(`try { await window.YOY.savePersonality(p); } finally { btn.disabled = false; }`)).toEqual([]);
  });

  it("FP-3: does NOT flag an await chained with .catch()", () => {
    expect(chanOf(`await window.YOY.saveApiKeys(keys).catch((e) => showToast(e.message));`)).toEqual([]);
  });

  it("ignores non-bridge awaits entirely", () => {
    const src = FN(`await fetch("/x"); await sleep(10);`);
    expect(auditOf(src).bridgeCalls).toBe(0);
    expect(chanOf(`await fetch("/x"); await sleep(10);`)).toEqual([]);
  });

  it("detects the optional-chaining bridge form window.YOY?.x()", () => {
    expect(chanOf(`await window.YOY?.qaLogEvent("x");`)).toEqual(["qaLogEvent"]);
  });

  it("reports a parse error instead of throwing", () => {
    const r = auditOf("async function ( {");
    expect(r.parseError).toBeTruthy();
    expect(r.unsafe).toEqual([]);
  });
});

describe("W60 — repo ratchet", () => {
  it("renderer tree audits cleanly and stays at or below the frozen baseline", () => {
    const results = audit.auditTree(RENDERER);
    expect(results.length).toBeGreaterThan(50);
    const parseErrors = results.filter((r) => r.parseError);
    expect(parseErrors.map((r) => r.file)).toEqual([]);
    const unsafe = results.reduce((n, r) => n + r.unsafe.length, 0);
    // Ratchet: this number may only fall. Raise it in the same PR that
    // documents why a new unsafe site is unavoidable.
    expect(unsafe).toBeLessThanOrEqual(16);
  });

  const pins = [
    ["js/security-safety.js", "Security settings were NOT saved"],
    ["js/personality-settings.js", "Personality NOT saved"],
    ["js/advanced-tab.js", "Local AI settings NOT saved"],
    ["js/advanced-tab.js", "Developer settings NOT saved"],
  ];

  for (const [rel, marker] of pins) {
    it(`${rel} keeps its save-failure feedback ("${marker}")`, () => {
      const code = fs.readFileSync(path.join(SRC, "renderer", rel), "utf8");
      expect(code).toContain(marker);
    });
  }
});
