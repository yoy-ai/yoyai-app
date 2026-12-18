/**
 * dna-tier-preference.test.js — tier-aware DNA selection contract
 *
 * WHY (2026-12-05 pack audit): 226 of 502 lessons carry shape debt
 * (no ## Task / no ## Solution / ack-chatter Solution body). But
 * tools/release/dna-distill.js rebuild() hard-coded tier:"A" for EVERY
 * entry, and the loader sorted purely by date — so a NEWER shape-debt
 * lesson outranked an OLDER well-formed one in the injected index and
 * in shell-preflight recall hints. Production users got "lessons" the
 * model cannot reliably follow, ahead of ones it can.
 *
 * CONTRACT:
 *   1. Within a category, tier A always sorts above tier B, regardless of date.
 *   2. Entries with no tier field (legacy manifests) are treated as A.
 *   3. The rendered section preserves that order.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { buildDnaSection, loadDnaIndex } from "../../runtime/loop-engine/dna-loader.js";

function fixturePack(entries) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-dna-tier-"));
  const manifest = {
    pack: "yoy-dna-tier-test",
    total: entries.length,
    total_bytes: 200 * entries.length,
    cats: { "shell-command": entries.length },
    entries,
  };
  fs.writeFileSync(path.join(tmp, "manifest.json"), JSON.stringify(manifest, null, 2));
  return tmp;
}

const CAT = ["shell-command"];

function withEnv(tmp, fn) {
  const orig = process.env.YOY_DNA_DIR;
  process.env.YOY_DNA_DIR = tmp;
  try {
    return fn();
  } finally {
    if (orig === undefined) delete process.env.YOY_DNA_DIR;
    else process.env.YOY_DNA_DIR = orig;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

describe("[YOY-DNA] tier-aware selection", () => {
  it("tier A outranks a NEWER tier B within the same category", () => {
    const tmp = fixturePack([
      { out: "2026-02-01-b-shape-debt-newer.md", cats: CAT, tier: "B" },
      { out: "2026-01-01-a-shape-perfect-older.md", cats: CAT, tier: "A" },
    ]);
    withEnv(tmp, () => {
      const idx = loadDnaIndex();
      expect(idx).toBeTruthy();
      const cat = Object.keys(idx.byCat)[0];
      const first = idx.byCat[cat][0].out;
      expect(first).toContain("a-shape-perfect-older"); // A wins despite being older
      expect(idx.byCat[cat][1].out).toContain("b-shape-debt-newer");
    });
  });

  it("the rendered section preserves tier order (A title appears before B title)", () => {
    const tmp = fixturePack([
      { out: "2026-02-01-b-debt.md", cats: CAT, tier: "B" },
      { out: "2026-01-01-a-perfect.md", cats: CAT, tier: "A" },
    ]);
    withEnv(tmp, () => {
      const section = buildDnaSection();
      expect(section).toContain("a-perfect");
      expect(section).toContain("b-debt");
      expect(section.indexOf("a-perfect")).toBeLessThan(section.indexOf("b-debt"));
    });
  });

  it("entries with no tier field are treated as tier A (legacy manifest compat)", () => {
    const tmp = fixturePack([
      { out: "2026-03-01-b-debt-newest.md", cats: CAT, tier: "B" },
      { out: "2026-01-01-legacy-no-tier.md", cats: CAT }, // pre-tier manifest entry
    ]);
    withEnv(tmp, () => {
      const idx = loadDnaIndex();
      const cat = Object.keys(idx.byCat)[0];
      expect(idx.byCat[cat][0].out).toContain("legacy-no-tier"); // not demoted
    });
  });
});
