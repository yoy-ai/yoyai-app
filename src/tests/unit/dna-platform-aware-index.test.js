/**
 * [DNA-PLATFORM-AWARE-INDEX 2026-12-07] A platform-only lesson is rendered
 * only on its own platform.
 *
 * Debt row 831 (Boss approved 2026-12-06: "A first, B queued"; A landed as
 * #4967 = data fix + guard). #4967 moved the 3 known Win11 lessons into the
 * "windows-specific" category. It did not remove the CLASS of bug: the loader
 * still has no platform notion, so on macOS the index spends a whole section
 * on "Windows Specific (15)" while on Windows it spends one on "Macos Specific
 * (9)" — titles the agent can read but can never act on.
 *
 * FIX (loader-side, this file pins it):
 *   - a lesson whose PRIMARY category is "windows-specific" renders only when
 *     process.platform === "win32";
 *   - a lesson whose PRIMARY category is "macos-specific" renders only when
 *     process.platform === "darwin";
 *   - any other platform keeps the CURRENT behaviour (render all) so no
 *     lesson is ever silently dropped;
 *   - a pinned lesson stays visible on every platform regardless of category.
 *
 * The pack and the manifest are NOT touched. The filter is applied at RENDER
 * time only: loadDnaIndex() keeps returning the full index so every other
 * consumer (src/runtime/sdk/dci-index.js) and the pinned block still see all
 * entries.
 *
 * The fixture is a throwaway pack written to the OS temp dir and pointed at
 * via YOY_DNA_DIR (same isolation the dna-loader tests already use). The real
 * pack under resources/yoy-dna is never modified.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDnaSection, loadDnaIndex } from "../../runtime/loop-engine/dna-loader.js";

const WIN_LESSON = "2026-12-07-win11-fixture-only-lesson"; // tier A, dated today
const MAC_LESSON = "2026-12-07-macos-fixture-only-lesson"; // tier A, dated today
const SHARED_LESSON = "2026-12-07-shared-fixture-only-lesson"; // tier A, dated today

/** Titles printed under one category header of the injected index. */
function windowTitles(section, header) {
  const block = section.split("### " + header)[1] || "";
  const body = block.split("\n### ")[0];
  return body
    .split("\n")
    .filter((l) => l.startsWith("- ") && l.includes(" -> read_file("))
    .map((l) => l.slice(2).split(" -> ")[0]);
}

function titlesAnywhere(section, slug) {
  return section.split("\n").filter((l) => l.startsWith("- ") && l.includes(slug + " -> read_file(")).length;
}

let dir = null;
let origDir = null;
let origPlatform = null;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "dna-platform-index-"));
  for (const slug of [WIN_LESSON, MAC_LESSON, SHARED_LESSON]) {
    fs.writeFileSync(path.join(dir, slug + ".md"), "# fixture\n");
  }
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      pack: "fixture",
      total: 3,
      entries: [
        { out: WIN_LESSON + ".md", cats: ["windows-specific"], tier: "A" },
        { out: MAC_LESSON + ".md", cats: ["macos-specific"], tier: "A" },
        { out: SHARED_LESSON + ".md", cats: ["general"], tier: "A" },
      ],
    }),
  );
  origDir = process.env.YOY_DNA_DIR;
  process.env.YOY_DNA_DIR = dir;
  origPlatform = process.platform;
  vi.stubGlobal("process", { ...process, platform: origPlatform });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (origDir === undefined) delete process.env.YOY_DNA_DIR;
  else process.env.YOY_DNA_DIR = origDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

function forcePlatform(p) {
  Object.defineProperty(process, "platform", { value: p, configurable: true, writable: true });
}

describe("[DNA-PLATFORM-AWARE-INDEX] platform-only lessons render only on their platform", () => {
  it("RED-FIRST: a windows-specific tier-A lesson dated today is NOT rendered when platform is forced to darwin", () => {
    forcePlatform("darwin");
    const section = buildDnaSection();
    expect(section).not.toContain("### Windows Specific");
    expect(titlesAnywhere(section, WIN_LESSON)).toBe(0);
  });

  it("RED-FIRST: the same lesson MUST be rendered when platform is forced to win32", () => {
    forcePlatform("win32");
    const section = buildDnaSection();
    expect(section).toContain("### Windows Specific");
    expect(windowTitles(section, "Windows Specific")).toEqual([WIN_LESSON]);
  });

  it("the mirror case: a macos-specific lesson is hidden on win32 and shown on darwin", () => {
    forcePlatform("win32");
    let section = buildDnaSection();
    expect(section).not.toContain("### Macos Specific");
    expect(titlesAnywhere(section, MAC_LESSON)).toBe(0);

    forcePlatform("darwin");
    section = buildDnaSection();
    expect(windowTitles(section, "Macos Specific")).toEqual([MAC_LESSON]);
  });

  it("a non-feeding platform keeps the current behaviour: every lesson renders (nothing silently dropped)", () => {
    forcePlatform("linux");
    const section = buildDnaSection();
    expect(windowTitles(section, "Windows Specific")).toEqual([WIN_LESSON]);
    expect(windowTitles(section, "Macos Specific")).toEqual([MAC_LESSON]);
    expect(windowTitles(section, "General")).toEqual([SHARED_LESSON]);
  });

  it("a lesson in a shared category is never filtered, on any platform", () => {
    for (const p of ["darwin", "win32", "linux"]) {
      forcePlatform(p);
      const section = buildDnaSection();
      expect(titlesAnywhere(section, SHARED_LESSON), `shared lesson on ${p}`).toBe(1);
    }
  });

  it("the filter is render-time only: loadDnaIndex() still returns every entry, on every platform", () => {
    for (const p of ["darwin", "win32", "linux"]) {
      forcePlatform(p);
      const idx = loadDnaIndex();
      expect(idx, `index on ${p}`).toBeTruthy();
      expect(idx.byCat["windows-specific"].map((e) => e.out)).toEqual([WIN_LESSON + ".md"]);
      expect(idx.byCat["macos-specific"].map((e) => e.out)).toEqual([MAC_LESSON + ".md"]);
    }
  });

  it("no empty category header and no stale '... and N more' line is left behind on a filtered platform", () => {
    forcePlatform("darwin");
    const section = buildDnaSection();
    expect(section).not.toMatch(/^### .*\(0\)$/m);
    expect(section).not.toContain("Windows Specific");
  });
});

describe("[DNA-PLATFORM-AWARE-INDEX] a pinned lesson stays visible on every platform", () => {
  it("real pack: every pinned lesson is present in the section on darwin, win32 and linux", () => {
    const realDir = path.resolve(__dirname, "../../../resources/yoy-dna");
    expect(fs.existsSync(path.join(realDir, "manifest.json"))).toBe(true);
    process.env.YOY_DNA_DIR = realDir;
    for (const p of ["darwin", "win32", "linux"]) {
      forcePlatform(p);
      const section = buildDnaSection();
      const pinnedBlock = section.split("### 📌 Must-Read (pinned)")[1] || "";
      const body = pinnedBlock.split("\n### ")[0];
      const pinned = body
        .split("\n")
        .filter((l) => l.startsWith("- ") && l.includes(" -> read_file("))
        .map((l) => l.slice(2).split(" -> ")[0]);
      expect(pinned.length, `pinned count on ${p}`).toBeGreaterThanOrEqual(5); // re-baselined 2026-12-08: Alex->Mac R1 ships tier A + gate-clean only (502 lessons -> 41 shipped; 463 held back for distillation);
      for (const name of pinned) {
        expect(titlesAnywhere(section, name), `pinned ${name} on ${p}`).toBeGreaterThanOrEqual(1);
      }
    }
  });
  // The real pack keeps every pinned lesson in a shared category, so the test above
  // would still pass if the loader dropped the pinned exemption entirely. This
  // fixture files a pinned lesson under a platform-only category and checks the
  // exemption itself.
  it("fixture: a pinned lesson filed under a platform-only category still renders on the foreign platform", () => {
    const slug = "2026-10-25-six-verification-laws-exam-to-production"; // a name on the loader's own pinned list
    fs.writeFileSync(path.join(dir, slug + ".md"), "# fixture\n");
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    m.entries.push({ out: slug + ".md", cats: ["windows-specific"], tier: "B" });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m));
    forcePlatform("darwin");
    const section = buildDnaSection();
    expect(section).not.toContain("### Windows Specific (0)");
    expect(windowTitles(section, "Windows Specific"), "pinned lesson kept in its hidden category").toEqual([slug]);
    expect(section).toContain("### 📌 Must-Read (pinned)");
    expect(titlesAnywhere(section, slug)).toBeGreaterThanOrEqual(1);
  });
});
