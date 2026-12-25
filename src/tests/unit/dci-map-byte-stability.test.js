/**
 * [cache-stability 2026-12-21] Guard: the DCI file map must be BYTE-STABLE across
 * rebuilds even when knowledge files are added.
 *
 * WHY: buildRichFileMap() is injected into the STATIC system prefix
 * (system-prompt-builder._appendDciFileMap -> system += map). The provider
 * prompt-cache split point is the first DYNAMIC heading ("QUERY-AWARE CONTEXT",
 * appended later from _dynSections), so the whole map sits INSIDE the cached
 * block. When the map carried per-turn volatile literals — file sizes ("Size:
 * 18.1KB"), entry counts ("(7899 entries)"), and mtime-sorted "newest N" lists —
 * every rebuild after the 3-min memo TTL produced a different prefix and the
 * provider prompt cache missed for the ENTIRE system prompt.
 *
 * This pins the property: adding files must not change the map bytes.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require2 = createRequire(import.meta.url);
const srcRoot = path.resolve(__dirname, "../../..");
const MODULE = path.join(srcRoot, "src/runtime/sdk/dci-index.js");

function freshRequire() {
  const resolved = require2.resolve(MODULE);
  delete require2.cache[resolved];
  return require2(resolved);
}

let tmp;
let prevEnv;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dci-stable-"));
  prevEnv = process.env.YOY_DATA_DIR;
  process.env.YOY_DATA_DIR = tmp;
});

afterEach(() => {
  if (prevEnv === undefined) delete process.env.YOY_DATA_DIR;
  else process.env.YOY_DATA_DIR = prevEnv;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("DCI file map — byte-stability (prompt-cache prefix)", () => {
  it("adding a learning file must NOT change the map bytes", () => {
    const dci = freshRequire();
    dci.ensureDirs();

    const learnDir = dci.DCI_DIRS.learning;
    fs.mkdirSync(learnDir, { recursive: true });
    for (let i = 0; i < 20; i++) {
      fs.writeFileSync(path.join(learnDir, `2026 01 ${String(i + 1).padStart(2, "0")} lesson-${i}.md`), "x");
    }

    const map1 = dci.buildRichFileMap({ name: "Boss" });

    // A new lesson lands (this is what other HQ agents do constantly).
    fs.writeFileSync(path.join(learnDir, "2026 12 21 brand-new-lesson.md"), "x");
    const map2 = dci.buildRichFileMap({ name: "Boss" });

    expect(map2).toBe(map1);
  });

  it("adding a daily log must NOT change the map bytes", () => {
    const dci = freshRequire();
    dci.ensureDirs();

    const logDir = dci.DCI_DIRS.dailyLog;
    fs.mkdirSync(logDir, { recursive: true });
    // 8 recent days so the visible window (6) is fully populated
    for (const d of ["2026-12-01","2026-12-02","2026-12-03","2026-12-04","2026-12-05","2026-12-06","2026-12-07","2026-12-08"]) {
      fs.writeFileSync(path.join(logDir, d + ".md"), "log");
    }

    const map1 = dci.buildRichFileMap({ name: "Boss" });
    // an older day lands — outside the 6-day visible window, so the bytes must not move
    fs.writeFileSync(path.join(logDir, "2026-11-01.md"), "log");
    const map2 = dci.buildRichFileMap({ name: "Boss" });

    expect(map2).toBe(map1);
  });

  it("the map carries no volatile literals (sizes / entry counts)", () => {
    const dci = freshRequire();
    dci.ensureDirs();

    const learnDir = dci.DCI_DIRS.learning;
    fs.mkdirSync(learnDir, { recursive: true });
    fs.writeFileSync(path.join(learnDir, "2026 01 01 sample.md"), "hello world");

    const map = dci.buildRichFileMap({ name: "Boss" });

    // sizes like "12B" / "3.6KB" and count phrases like "(1 entries)" bust the cache
    expect(map).not.toMatch(/\bSize:\s*\d/);
    expect(map).not.toMatch(/\(\d+\s+entries\)/);
    expect(map).not.toMatch(/\(\d+\s+lessons from ALL agents\)/);
    expect(map).not.toMatch(/\(\d+\s+days\)/);
  });
});
