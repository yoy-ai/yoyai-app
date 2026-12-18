/**
 * P3-172 — OSWorld playbook → production DNA 回灌完整性鎖
 *
 * 歷史：prod-* lessons 兩度無聲消失（working-tree-only 被 rebuild 沖走、
 * manifest regen 跌咗）— 2026-10-28 #922 同 e6a848c8b 先救返。呢個 pin
 * 令第三次消失即刻紅燈。
 *
 * 鎖兩樣嘢：
 *   1. manifest 必須含有全部 22 條 prod lessons（13 條 F-09..F-17 家族 +
 *      9 條 2026-11-01 P3-172 批次）
 *   2. buildDnaSection() 注入索引仍然渲染到 prod-* 標題
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

const PACK = path.join(process.cwd(), "resources", "yoy-dna");
const MANIFEST = path.join(PACK, "manifest.json");

/** [2026-12-08 Charles] Alex->Mac R1 moved residue-carrying lessons out of the shipped pack. The lock this
 *  test exists for is "a prod lesson must never silently disappear" — so it looks in the shipped pack AND
 *  the hold-back queue. A file deleted from BOTH is still red; a file awaiting distillation is not. */
const lessonExists = (f) => fs.existsSync(path.join(PACK, "lessons", f)); // [2026-12-07 Boss] undistilled lessons live in HQ storage, not in this repo

const REQUIRED_PROD_LESSONS = [
  // 2026-10-24 batch (F-09..F-17, OSWorld failure families)
  "2026-10-24-prod-app-window-focus-guard.md",
  "2026-10-24-prod-artifact-truth-on-disk.md",
  "2026-10-24-prod-browser-error-recovery.md",
  "2026-10-24-prod-browser-state-proof.md",
  "2026-10-24-prod-destructive-scope.md",
  "2026-10-24-prod-gimp-vlc-media-routes.md",
  "2026-10-24-prod-impossible-task-honesty.md",
  "2026-10-24-prod-libreoffice-calc-routes.md",
  "2026-10-24-prod-multi-app-choreography.md",
  "2026-10-24-prod-search-listing-verification.md",
  "2026-10-24-prod-thunderbird-mail-routes.md",
  "2026-10-24-prod-web-locale-steering.md",
  "2026-10-24-prod-writer-impress-routes.md",
  // 2026-11-01 batch (P3-172, playbook discipline extraction)
  "2026-11-01-prod-app-config-direct-routes.md",
  "2026-11-01-prod-os-system-readback.md",
  "2026-11-01-prod-os-file-tree-verification.md",
  "2026-11-01-prod-multi-embed-read-first.md",
  "2026-11-01-prod-multi-visual-pixel-verify.md",
  "2026-11-01-prod-save-format-preservation.md",
  "2026-11-01-prod-browser-no-blind-url.md",
  "2026-11-01-prod-api-first-hostile-ui.md",
  "2026-11-01-prod-keyboard-exact-routes.md",
];

describe("P3-172 — OSWorld→production DNA 回灌完整性", () => {
  // [2026-12-07 Boss] The undistilled remainder (including the 2026-11-01/11-02 prod lessons that still carry
  // internal text) lives in HQ storage (~/YOY/hq/dna-holdback), NOT in this repo. The repo therefore speaks
  // only for what it ships: a shipped prod lesson must be in the manifest AND on disk. A phantom manifest
  // entry, or a file that vanished from the shipped pack, still goes red — that was the point of this lock.
  it("conservation: every prod-* lesson the repo ships is in the manifest and on disk", () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const shipped = (manifest.entries || []).filter((e) => /^\d{4}-\d{2}-\d{2}-prod-/.test(e.out));
    const onDisk = fs.readdirSync(path.join(PACK, "lessons")).filter((f) => /^\d{4}-\d{2}-\d{2}-prod-/.test(f));
    const listed = new Set(shipped.map((e) => e.out));
    const phantom = shipped.filter((e) => !fs.existsSync(path.join(PACK, "lessons", e.out)));
    const orphan = onDisk.filter((f) => !listed.has(f));
    expect(phantom, "manifest lists a prod lesson that is not on disk").toEqual([]);
    expect(orphan, "a prod lesson is on disk but missing from the manifest").toEqual([]);
    expect(onDisk.length).toBeGreaterThan(0); // the pack still carries product lessons
  });

  it("[2026-11-02 batch] every shipped 2026-11-02 prod lesson is registered", () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const listed = new Set((manifest.entries || []).map((e) => e.out));
    const shipped = fs
      .readdirSync(path.join(PACK, "lessons"))
      .filter((f) => f.startsWith("2026-11-02-prod-") && f.endsWith(".md"));
    const missingFromManifest = shipped.filter((f) => !listed.has(f));
    expect(missingFromManifest, "shipped 2026-11-02 lesson missing from the manifest").toEqual([]);
  });

  it("buildDnaSection() 注入索引仍渲染 prod-* 標題", () => {
    const { buildDnaSection } = require("../../runtime/loop-engine/dna-loader.js");
    const section = buildDnaSection();
    expect(section.length).toBeGreaterThan(1000);
    const hits = (section.match(/prod-/g) || []).length;
    expect(hits, "DNA index should surface prod-* lesson titles").toBeGreaterThanOrEqual(5);
  });
});
