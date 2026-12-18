/**
 * [W50 2026-10-18] Ratchet — swallowed `catch` blocks may shrink, never grow.
 *
 * Failure class: a catch that neither logs nor rethrows nor settles the caller
 * destroys the error; control then continues with an undefined/stale value and
 * the failure only shows up far away (or never). Same "silent death" family as
 * ghost-tools / unbound-callee / unbounded-fetch — but on the ERROR path.
 *
 * Baseline (docs/audits/silent-catch-baseline.json) was set AFTER fixing a real
 * money bug: token-budget-manager.load() treated every failure as "no file" and
 * overwrote stored usage counters. See token-budget-corrupt-safety.test.js.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const SCRIPT = path.join(ROOT, "scripts/audit-silent-catch.cjs");
const BASELINE = path.join(ROOT, "docs/audits/silent-catch-baseline.json");

describe("silent-catch ratchet (W50)", () => {
  it("audit script exists and is executable by node", () => {
    expect(fs.existsSync(SCRIPT)).toBe(true);
    expect(fs.existsSync(BASELINE)).toBe(true);
  });

  it("does not exceed the recorded baseline of swallowed catches", () => {
    const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")).total;
    let out = "";
    let code = 0;
    try {
      out = execFileSync(process.execPath, [SCRIPT], {
        timeout: 120000,
        cwd: ROOT,
        encoding: "utf8",
        env: { ...process.env, YOY_SILENT_CATCH_OFFLINE: "1" },
      });
    } catch (e) {
      code = e.status;
      out = (e.stdout || "") + (e.stderr || "");
    }
    // Floor assertions: the audit must really have parsed the tree, not gone blind.
    const files = Number((out.match(/files parsed\s+:\s+(\d+)/) || [])[1]);
    const catches = Number((out.match(/catch clauses\s+:\s+(\d+)/) || [])[1]);
    expect(files).toBeGreaterThan(400);
    expect(catches).toBeGreaterThan(1000);
    expect(code).toBe(0);
    expect(out).toMatch(new RegExp(`<=\\s*baseline ${base}`));
  });
});
