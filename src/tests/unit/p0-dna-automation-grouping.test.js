/**
 * [P0-AUTOMATION-GROUPING 2026-11-03] Regression lock for DNA index visibility.
 *
 * Three defects were fixed here, all of which made the highest-value
 * automation lessons unreachable from the injected system prompt:
 *
 *   1. SORT INVERSION — categories were sorted by plain slug-desc, so undated
 *      legacy slugs ("w7-lesson", "lesson-md-8") outranked every dated
 *      2026-* lesson ("w" > "2" in reverse lexical order). Measured before the
 *      fix: 124 undated vs 448 dated slugs, and 9 of 17 macro categories
 *      rendered a top-6 window containing ZERO dated lessons — the entire
 *      mined batch (every prod-* automation lesson) was invisible.
 *
 *   2. HIDDEN LAW LESSON — the six-verification-laws lesson sat at position
 *      19/42 inside desktop-automation, far outside the 6-title window, so it
 *      never appeared in the index at all.
 *
 *   3. MISSING PLAYBOOK — the five-rule automation playbook (FOCUS-GUARD,
 *      CHART-BUDGET, ORDER-TEXT-FIRST, ONE-MENU-PASS, MACRO-TRAP) shipped only
 *      in the benchmark harness, never in the production pack.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildDnaSection, loadDnaIndex, resolveDnaDir } from "../../runtime/loop-engine/dna-loader.js";

const dateKey = (slug) => {
  const m = String(slug || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "0000-00-00";
};

const AUTOMATION_LAWS = [
  "2026-10-25-six-verification-laws-exam-to-production",
  "2026-10-25-automation-playbook-five-rules",
];

describe("DNA automation grouping [P0-AUTOMATION-GROUPING]", () => {
  it("every category sorts dated slugs newest-first, above all undated slugs — inside each tier", () => {
    const idx = loadDnaIndex();
    expect(idx).toBeTruthy();
    let datedSeen = 0;
    for (const cat of Object.keys(idx.byCat)) {
      const list = idx.byCat[cat];
      // [TIER-AWARE 2026-12-05] The list is tier-major (all A, then all B).
      // Walk it and apply the date rules to each consecutive same-tier run —
      // tier decides which pool comes first, never the order inside a pool.
      let runTier = list[0].tier === "B" ? "B" : "A";
      let runStart = 0;
      for (let i = 1; i <= list.length; i++) {
        const cur = i < list.length ? (list[i].tier === "B" ? "B" : "A") : null;
        if (cur !== runTier) {
          for (let j = runStart + 1; j < i; j++) {
            expect(
              dateKey(list[j - 1].out) >= dateKey(list[j].out),
              `${cat} [tier ${runTier}]: dated lessons must descend newest-first with undated last`,
            ).toBe(true);
          }
          runTier = cur;
          runStart = i;
        }
      }
      // Tier-major invariant: once a B appears, no A may follow it.
      let seenB = false;
      for (const e of list) {
        if (e.tier === "B") seenB = true;
        else expect(seenB, `${cat}: a tier-A lesson must never follow a tier-B one`).toBe(false);
      }
      datedSeen += list.filter((e) => dateKey(e.out) !== "0000-00-00").length;
    }
    // The pack really does carry a large dated corpus — guards against the
    // assertion above passing vacuously on an all-undated pack.
    expect(datedSeen).toBeGreaterThan(30); // re-baselined 2026-12-08: Alex->Mac R1 ships tier A + gate-clean only (502 lessons -> 41 shipped; 463 held back for distillation);
  });

  it("every category's first-6 window is free of tier-B lessons whenever the category has >=6 tier-A lessons", () => {
    // The whole point of tier-aware ranking: a one-session chat log must never
    // occupy a window slot while a followable lesson of the same category is
    // pushed out of it.
    const idx = loadDnaIndex();
    for (const cat of Object.keys(idx.byCat)) {
      const list = idx.byCat[cat];
      const aCount = list.filter((e) => e.tier !== "B").length;
      if (aCount >= 6) {
        const window = list.slice(0, 6);
        expect(
          window.filter((e) => e.tier === "B"),
          `${cat}: window leaked a tier-B lesson`,
        ).toHaveLength(0);
      }
    }
  });

  it("the injected index window actually shows a dated automation lesson", () => {
    const idx = loadDnaIndex();
    const list = idx.byCat["desktop-automation"] || [];
    expect(list.length).toBeGreaterThan(6);
    const window = list.slice(0, 6).map((e) => e.out);
    expect(window.some((s) => /^2026-\d{2}-\d{2}/.test(s))).toBe(true);
  });

  it("the automation law lessons are reachable from the rendered index", () => {
    const section = buildDnaSection();
    expect(section.length).toBeGreaterThan(0);
    for (const name of AUTOMATION_LAWS) {
      expect(section, `${name} must appear in the rendered index`).toContain(name);
    }
  });

  it("the five-rule playbook exists on disk and is in the manifest", () => {
    const dir = resolveDnaDir();
    expect(dir).toBeTruthy();
    const lessonPath = path.join(dir, "lessons", "2026-10-25-automation-playbook-five-rules.md");
    expect(fs.existsSync(lessonPath)).toBe(true);
    const body = fs.readFileSync(lessonPath, "utf8");
    for (const rule of ["FOCUS-GUARD", "CHART-BUDGET", "ORDER-TEXT-FIRST", "ONE-MENU-PASS", "MACRO-TRAP"]) {
      expect(body, `${rule} must be documented`).toContain(rule);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const entry = (manifest.entries || []).find((e) => e.out === "2026-10-25-automation-playbook-five-rules.md");
    expect(entry).toBeTruthy();
    expect(entry.cats).toContain("desktop-automation");
  });
});
