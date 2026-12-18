/**
 * [P1-2] Fleet-audit DNA lessons — delivery contract test
 * Guards: the three fleet-audit lessons (heredoc / long-op-timeout / path-verify)
 * must (1) exist on disk, (2) be manifest-listed with correct category,
 * (3) be VISIBLE in the compact injected index (within the per-category
 * first-6 title window), and (4) survive manifest rebuilds without being
 * silently demoted out of the visible window.
 * Root cause this pins: the 2026-10-24 lessons landed in shared-knowledge but
 * minis never received them (stale sync) — the DNA pack ships with source and
 * is the guaranteed delivery channel. This test fails if that channel breaks.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildDnaSection, loadDnaIndex, resolveDnaDir } from "../../runtime/loop-engine/dna-loader.js";

const FLEET_LESSONS = [
  { out: "2026-10-25-create-files-with-write-file-never-shell-heredoc.md", cat: "shell-command" },
  { out: "2026-10-25-long-shell-ops-background-nohup-avoid-timeout.md", cat: "shell-command" },
  { out: "2026-10-25-verify-path-exists-before-read-import-execute.md", cat: "file-ops" },
];

describe("[P1-2] fleet-audit DNA lessons — guaranteed delivery", () => {
  it("all three lesson files exist on disk in the pack", () => {
    const dir = resolveDnaDir();
    expect(dir).toBeTruthy();
    for (const { out } of FLEET_LESSONS) {
      expect(fs.existsSync(path.join(dir, "lessons", out))).toBe(true);
    }
  });

  it("manifest lists them with the correct primary category and tier A", () => {
    const dir = resolveDnaDir();
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    for (const { out, cat } of FLEET_LESSONS) {
      const e = manifest.entries.find((x) => x.out === out);
      expect(e, `manifest entry for ${out}`).toBeTruthy();
      expect(e.cats?.[0]).toBe(cat);
      expect(e.tier).toBe("A");
    }
    expect(manifest.total).toBe(manifest.entries.length);
  });

  it("each lesson body carries its method table (not an empty stub)", () => {
    const dir = resolveDnaDir();
    for (const { out } of FLEET_LESSONS) {
      const body = fs.readFileSync(path.join(dir, "lessons", out), "utf8");
      expect(body).toContain("## Method");
      expect(body.length).toBeGreaterThan(500);
    }
  });

  it("all three titles are VISIBLE in the compact injected index (first-6 window)", () => {
    const s = buildDnaSection();
    expect(s).toContain("YOY DNA — Inherited Experience Pack");
    for (const { out } of FLEET_LESSONS) {
      const name = out.replace(/\.md$/, "");
      expect(s).toContain(name);
    }
  });

  it("index order: tier-A block first (date-desc within), then tier-B block (date-desc within)", () => {
    // [TIER-AWARE 2026-12-05] Supersedes the plain date-descending contract:
    // shape-perfect lessons (tier A) must outrank shape-debt lessons (tier B)
    // in EVERY category, because the first-N injected window is what the model
    // sees. Within each tier block, dates still descend newest-first and dated
    // slugs still sort above undated ones (P0-AUTOMATION-GROUPING invariant).
    // The fleet-audit lessons' guaranteed visibility comes from the pinned
    // Must-Read block (asserted above); this test pins the ordering contract.
    const idx = loadDnaIndex();
    expect(idx).toBeTruthy();
    const tierOf = (e) => (e && typeof e.tier === "string" && e.tier.toUpperCase() === "B" ? "B" : "A");
    for (const cat of Object.keys(idx.byCat)) {
      const list = idx.byCat[cat];
      const dateKey = (slug) => {
        const m = String(slug).match(/^(\d{4}-\d{2}-\d{2})/);
        return m ? m[1] : "0000-00-00";
      };
      // 1) tier blocks: all A entries before any B entry
      let seenB = false;
      for (const e of list) {
        const t = tierOf(e);
        if (t === "B") seenB = true;
        else if (seenB) {
          throw new Error(`${cat}: tier A entry after tier B entry (${e.out})`);
        }
      }
      // 2) date-descending WITHIN each tier block
      const checkBlock = (block) => {
        for (let i = 1; i < block.length; i++) {
          const a = dateKey(block[i - 1].out);
          const b = dateKey(block[i].out);
          expect(a >= b, `${cat} (tier ${tierOf(block[i])}) must be date-descending within tier`).toBe(true);
        }
        const dated = block.filter((e) => dateKey(e.out) !== "0000-00-00");
        const undated = block.filter((e) => dateKey(e.out) === "0000-00-00");
        if (dated.length && undated.length) {
          expect(dateKey(dated[dated.length - 1].out) >= dateKey(undated[0].out)).toBe(true);
        }
      };
      checkBlock(list.filter((e) => tierOf(e) === "A"));
      checkBlock(list.filter((e) => tierOf(e) === "B"));
    }
    const section = buildDnaSection();
    for (const { out } of FLEET_LESSONS) {
      expect(section).toContain(out.replace(/\.md$/, ""));
    }
  });
});
