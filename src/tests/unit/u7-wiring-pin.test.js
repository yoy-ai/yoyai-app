/**
 * u7-wiring-pin.test.js — [U7 wiring 2026-11-29] PR #4781 follow-up.
 *
 * The wiring contract: every LIVE Runtime.evaluate call site in the CDP tool
 * family is raced by withEvaluateTimeout (bounded 20s default) so a hung page
 * can never lock the run. Census = 0 unguarded sites.
 *
 * Teeth: W1 parses each file's real bytes — unwrapping ANY single site (delete
 * one wrapper) makes the census count go non-zero and this suite goes RED.
 * Verified RED-first before landing: one wrap reverted -> 1 unguarded -> fail.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const TOOLS = path.join(__dirname, "..", "..", "tools");
const WIRED = [
  "cdp-interact.js",
  "cdp-registry.js",
  "cdp-nav.js",
  "cdp-nav-settle.js",
  "cdp-browser.js",
  "cdp-cookie-banner.js",
  "file-upload.js",
  "drag-drop.js",
];
const GUARD = "cdp-evaluate-guard.js";

function unguardedSites(file, src) {
  const lines = src.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\/\//.test(line)) continue; // comment lines are not call sites
    if (!/Runtime\.evaluate/.test(line)) continue;
    // message-builders pass the method name as a string — guarded by the funnel
    if (/method:\s*["']Runtime\.evaluate["']/.test(line)) continue;
    // the call must sit inside a withEvaluateTimeout wrapper on the same line
    // (all wired sites are single- or multi-line with the opening on the call line)
    if (line.includes("withEvaluateTimeout(")) continue;
    // multi-line wrappers: the call line is inside a wrapper opened earlier
    // → check up to 3 preceding lines for an open wrapper (paren depth guard)
    let wrapped = false;
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      const prev = lines[k];
      if (
        /withEvaluateTimeout\(\s*$|withEvaluateTimeout\(async\s*\(\)\s*=>\s*$/.test(prev) ||
        /withEvaluateTimeout\(async \(\) =>/.test(prev)
      ) {
        wrapped = true;
        break;
      }
      if (/^\s*(const|let|return|await)\b/.test(prev) && !prev.includes("withEvaluateTimeout")) break;
    }
    if (!wrapped) out.push(`${file}:${i + 1}`);
  }
  return out;
}

describe("U7 wiring pin (PR #4781 follow-up — census + teeth)", () => {
  it("W1 — census: zero unguarded live Runtime.evaluate sites across the CDP tool family", () => {
    const all = [];
    for (const f of WIRED) {
      const src = readFileSync(path.join(TOOLS, f), "utf8");
      all.push(...unguardedSites(f, src));
    }
    expect(all, `unguarded sites (remove a wrapper → this list is non-empty → RED):\n${all.join("\n")}`).toEqual([]);
  });

  it("W2 — every wired file requires the guard module", () => {
    for (const f of WIRED) {
      const src = readFileSync(path.join(TOOLS, f), "utf8");
      expect(src, `${f} must require ${GUARD}`).toMatch(/require\(["']\.\/cdp-evaluate-guard["']\)/);
    }
  });

  it("W3 — browser-addressed-commands funnel guards Runtime.evaluate messages", () => {
    const src = readFileSync(path.join(TOOLS, "browser-addressed-commands.js"), "utf8");
    // the funnel must branch on the evaluate method and race it
    expect(src).toMatch(/msg\.method === "Runtime\.evaluate"/);
    expect(src).toMatch(/withEvaluateTimeout\(async \(\) => opts\.sendToTab/);
  });

  it("W4 — the guard module itself is present and exports the contract", () => {
    const guard = readFileSync(path.join(TOOLS, GUARD), "utf8");
    expect(guard).toContain("DEFAULT_EVAL_TIMEOUT_S = 20");
    expect(guard).toContain(
      "module.exports = { withEvaluateTimeout, DEFAULT_EVAL_TIMEOUT_S, __guardStats, __activeTimers }",
    );
  });

  it("W5 — real require: withEvaluateTimeout from every wired file resolves and races", async () => {
    const createRequire = (await import("node:module")).createRequire;
    const req = createRequire(import.meta.url);
    for (const f of WIRED) {
      // smoke: the file's own require of the guard must resolve (ENOENT / syntax → throw)
      expect(() => req(path.join(TOOLS, f)), `${f} require chain broken`).not.toThrow();
    }
    const { withEvaluateTimeout } = req(path.join(TOOLS, GUARD));
    await expect(
      withEvaluateTimeout(() => new Promise(() => {}), { timeoutS: 0.05, label: "pin" }),
    ).rejects.toMatchObject({ code: "EVAL_TIMEOUT", label: "pin" });
  });
});
