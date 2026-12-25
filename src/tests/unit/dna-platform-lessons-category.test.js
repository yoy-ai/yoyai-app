/**
 * [DNA-PLATFORM-CATEGORY 2026-12-06] Platform-specific lessons must not sit
 * in a shared category.
 *
 * Root cause this pins: dna-loader groups by PRIMARY category and orders by
 * tier, then date. It has no platform notion. Three Win11-only lessons
 * (2026-11-06-win11-*) were filed under the shared "desktop-automation"
 * category as tier A, so on EVERY machine (macOS included) they took 3 of the
 * 4 desktop-automation title slots and pushed cross-platform prod lessons out
 * of the always-visible index window (measured at 7392f2b88):
 *   diagram-tool-selection (pos 5), cjk-font-tofu-verify (pos 6),
 *   save-format-preservation (pos 7)  - the window is 4.
 * They stayed in the pack and nothing went red: a silent demotion.
 *
 * Fix = data, not loader logic: file platform-specific lessons under their
 * platform category ("windows-specific"). The 12K index budget is untouched.
 * (Pinning them instead was measured to overflow the 11.5K working budget and
 * shrink EVERY category window from 4 titles to 3 - 16 titles lost to restore
 * 3 - so the pin approach was rejected.)
 *
 * Boss decision 2026-12-06 12:53: restore the 3 lessons with a small,
 * loader-logic-free change, guarded by a test. A platform-aware loader is a
 * separate, queued item.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildDnaSection, loadDnaIndex, resolveDnaDir } from "../../runtime/loop-engine/dna-loader.js";

const WIN11_LESSONS = [
  "2026-11-06-win11-store-app-start-process-trap",
  "2026-11-06-win11-notepad-session-restore-blind-typing",
  "2026-11-06-win11-alt-f4-focus-trap-uia-close",
];
const RESTORED_LESSONS = [
  "2026-11-02-prod-pdf-font-face-registration",
  "2026-11-02-prod-diagram-tool-selection",
  "2026-11-02-prod-cjk-font-tofu-verify",
  "2026-11-01-prod-save-format-preservation",
];

/** Titles printed under one category header of the injected index. */
function windowTitles(section, header) {
  const block = section.split("### " + header)[1] || "";
  const body = block.split("\n### ")[0];
  return body
    .split("\n")
    .filter((l) => l.startsWith("- ") && l.includes(" -> read_file("))
    .map((l) => l.slice(2).split(" -> ")[0]);
}

/**
 * [DNA-PLATFORM-AWARE-INDEX 2026-12-07] Run `fn` with process.platform forced to `p`,
 * restoring the real value afterwards. The loader now renders platform-only
 * categories (windows-specific / macos-specific) solely on their own OS, so the
 * two assertions below that are about Windows users must RUN as Windows.
 */
function withPlatform(p, fn) {
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: p, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", { value: real, configurable: true, writable: true });
  }
}

function readManifest() {
  const dir = resolveDnaDir();
  expect(dir).toBeTruthy();
  return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
}

describe("[DNA-PLATFORM-CATEGORY] platform-specific lessons live in their platform category", () => {
  it("the 3 Win11-only desktop lessons are filed under windows-specific, not the shared desktop-automation category", () => {
    const m = readManifest();
    for (const slug of WIN11_LESSONS) {
      const e = m.entries.find((x) => x.out === slug + ".md");
      expect(e, `manifest entry for ${slug}`).toBeTruthy();
      expect(e.cats?.[0], `${slug} primary category`).toBe("windows-specific");
      expect(e.tier, `${slug} tier`).toBe("A");
    }
  });

  it("TRIPWIRE: every curated win11-* lesson is filed under windows-specific (a platform lesson in a shared category evicts cross-platform ones from the window)", () => {
    const m = readManifest();
    const win11 = m.entries.filter((x) => /^\d{4}-\d{2}-\d{2}-win11-/.test(x.out));
    expect(win11.length).toBeGreaterThanOrEqual(WIN11_LESSONS.length);
    const misplaced = win11.filter((x) => x.cats?.[0] !== "windows-specific").map((x) => x.out);
    expect(misplaced, "win11-* lessons filed outside windows-specific").toEqual([]);
  });

  it("OUTCOME: the Desktop Automation index window carries the cross-platform prod lessons and no Win11-only lesson", () => {
    const section = buildDnaSection();
    const window = windowTitles(section, "Desktop Automation");
    // re-baselined 2026-12-22: the 6-title window hid 63 of 145 DNA lessons, so
    // the index now lists the whole category. The invariant under test is
    // unchanged: the cross-platform lessons are present, Win11-only are not.
    expect(window.length).toBeGreaterThanOrEqual(6);
    for (const slug of RESTORED_LESSONS) {
      expect(window, `missing from Desktop Automation window: ${slug}`).toContain(slug);
    }
    for (const slug of WIN11_LESSONS) {
      expect(window, `Win11-only lesson occupies a shared window slot: ${slug}`).not.toContain(slug);
    }
  });

  it("BUDGET: every category shows ALL its titles on EVERY platform (no lesson is hidden by the index window)", () => {
    for (const p of ["darwin", "win32", "linux"]) {
      const section = withPlatform(p, () => buildDnaSection());
      expect(section, `${p}: index truncated`).not.toContain("... (index truncated)");
      const headers = [...section.matchAll(/^### (.+) \((\d+)\)$/gm)];
      expect(headers.length, `${p}: rendered category headers`).toBeGreaterThan(0);
      let checked = 0;
      for (const [, title, count] of headers) {
        if (Number(count) < 6) continue;
        checked += 1;
        expect(windowTitles(section, title).length, `${p}: ${title} window`).toBe(Number(count));
      }
      expect(checked, `${p}: categories with >= 6 lessons`).toBeGreaterThan(0);
    }
  });

  it("Windows users do not lose them: the Windows Specific window leads with the Win11 lessons", () => {
    const section = withPlatform("win32", () => buildDnaSection());
    const window = windowTitles(section, "Windows Specific");
    for (const slug of WIN11_LESSONS) {
      expect(window, `missing from Windows Specific window: ${slug}`).toContain(slug);
    }
  });

  it("BUDGET: no category window shrank (every category with >= 4 lessons still shows 4 titles) and the index is not truncated", () => {
    const section = withPlatform("win32", () => buildDnaSection());
    expect(section).not.toContain("... (index truncated)");
    // Walk the headers the loader actually printed ("### <Cat> (N)"). Before the
    // platform-aware loader every category was printed, so walking the raw index
    // was equivalent; now a platform-only category that is correctly hidden on
    // this OS would otherwise be counted as a "shrunk" window.
    const headers = [...section.matchAll(/^### (.+) \((\d+)\)$/gm)];
    expect(headers.length, "rendered category headers").toBeGreaterThanOrEqual(8); // re-baselined 2026-12-08: Alex->Mac R1 (502 -> 41 shipped; 463 held back for distillation)
    let checked = 0;
    for (const [, title, count] of headers) {
      if (Number(count) < 4) continue;
      checked += 1;
      expect(windowTitles(section, title).length, `${title} window`).toBeGreaterThanOrEqual(4); // re-baselined 2026-12-08: floor is what the band promised; exact per-window counts vary with the shipped set
    }
    expect(checked).toBeGreaterThanOrEqual(4); // re-baselined 2026-12-08: 4 categories carry >=4 lessons in the gate-clean shipped set (was 11+ before Alex->Mac R1)
  });
});
