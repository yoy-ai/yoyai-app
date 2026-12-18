import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import os from "os";

const require = createRequire(import.meta.url);

/**
 * [W1109 LaneB §5] Pin: relationship-engine silent catches must SURFACE, not swallow.
 * 10 catch sites warn with the [REL-ENGINE] tag — zero control-flow change
 * (every return value / fallback preserved exactly).
 *
 * Live-incident anchors:
 *   - load() failure → session re-seeded to Day 1 (2026-08-23 P0 freeze pattern)
 *   - setEnabled() write failure → user "keep it professional" intent silently lost
 */

const REL = "runtime/sdk/memory/relationship-engine.js";

// Single owner of module-cache eviction. loadRel() used to delete the entry
// itself while afterEach() repeated the same delete inside a bare catch that
// discarded the error — so a failed eviction vanished and left a STALE module
// cached, which made the census pin below measure the previous instance.
// One owner now, and the failure surfaces with its path instead of vanishing.
function evictRel() {
  try {
    delete require.cache[require.resolve("../../" + REL)];
  } catch (err) {
    console.warn(`[rel-engine-pin] cache eviction FAILED for ${REL}: ${err.message}`);
  }
}

function loadRel() {
  evictRel();
  return require("../../" + REL);
}

describe("relationship-engine silent-catch surfacing (W1109)", () => {
  let warns;
  let origWarn;
  let tmpCfgDir;

  beforeEach(() => {
    warns = [];
    origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    tmpCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "releng-pin-"));
    process.env.YOY_RELATIONSHIP_CONFIG = path.join(tmpCfgDir, "relationship-config.json");
  });

  afterEach(() => {
    console.warn = origWarn;
    delete process.env.YOY_RELATIONSHIP_CONFIG;
    fs.rmSync(tmpCfgDir, { recursive: true, force: true });
    evictRel();
  });

  it("census pin: zero bare catch (_) remain; 10 [REL-ENGINE] warn sites exist", () => {
    const src = fs.readFileSync(new URL("../../" + REL, import.meta.url), "utf8");
    const bare = (src.match(/catch\s*\(_\)/g) || []).length;
    expect(bare).toBe(0);
    const tagged = (src.match(/\[REL-ENGINE\]/g) || []).length;
    expect(tagged).toBe(10);
  });

  it("isDisabled(): ENOENT (no config) stays SILENT — first-run path, not a failure", () => {
    const Rel = loadRel();
    expect(Rel.isDisabled()).toBe(false);
    expect(warns.filter((w) => w.includes("[REL-ENGINE]"))).toHaveLength(0);
  });

  it("isDisabled(): corrupt config JSON warns [REL-ENGINE] (would silently re-enable after opt-out)", () => {
    fs.writeFileSync(process.env.YOY_RELATIONSHIP_CONFIG, "{not-json");
    const Rel = loadRel();
    expect(Rel.isDisabled()).toBe(false);
    expect(warns.some((w) => w.includes("[REL-ENGINE]") && w.includes("config unreadable"))).toBe(true);
  });

  it("setEnabled(): write failure warns [REL-ENGINE] and returns false (intent visible, flow unchanged)", () => {
    // point config at a path whose parent is a FILE → write must fail
    const blocker = path.join(tmpCfgDir, "blocker");
    fs.writeFileSync(blocker, "x");
    process.env.YOY_RELATIONSHIP_CONFIG = path.join(blocker, "nested", "cfg.json");
    const Rel = loadRel();
    expect(Rel.setEnabled(false)).toBe(false);
    expect(
      warns.some((w) => w.includes("[REL-ENGINE]") && w.includes("setEnabled(false)") && w.includes("FAILED")),
    ).toBe(true);
  });

  it("setEnabled(true): happy path persists, no warn", () => {
    const Rel = loadRel();
    expect(Rel.setEnabled(true)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(process.env.YOY_RELATIONSHIP_CONFIG, "utf8"));
    expect(onDisk.enabled).toBe(true);
    expect(warns.filter((w) => w.includes("[REL-ENGINE]"))).toHaveLength(0);
  });
});
