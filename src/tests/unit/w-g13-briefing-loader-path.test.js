/**
 * w-g13 — briefing/monitor optional modules must actually LOAD
 *
 * Root cause (2026-12-23): loadOptional() passed a caller-relative path
 * ("./morning-briefing") to tryRequire(), whose require() runs inside
 * src/runtime/util/optional-module.js — so Node resolved against
 * src/runtime/util/ instead of src/runtime/routine-agent/. The require always
 * threw, the fallback no-op ran, and morning/afternoon/evening briefings never
 * scheduled a timer at all (logged: "optional module ./morning-briefing
 * unavailable — feature disabled").
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const OWNER = path.join(ROOT, "src/runtime/util/optional-module.js");
const INDEX = path.join(ROOT, "src/runtime/routine-agent/index.js");
const TARGET = path.join(ROOT, "src/runtime/routine-agent/morning-briefing.js");

const { tryRequire } = require(OWNER);

describe("G13 briefing optional-module loader resolves against the caller dir", () => {
  it("documents the trap: a caller-relative name resolves wrong from the owner file", () => {
    expect(tryRequire("./morning-briefing", "FALLBACK")).toBe("FALLBACK");
  });

  it("an absolute path to the sibling module really loads", () => {
    const mod = tryRequire(TARGET, "FALLBACK");
    expect(mod).not.toBe("FALLBACK");
    expect(typeof mod.initMorningBriefing).toBe("function");
  });

  it("loadOptional resolves relPath against __dirname before requiring", () => {
    const src = fs.readFileSync(INDEX, "utf8");
    expect(src).toMatch(/resolve\(__dirname,\s*relPath\)/);
    expect(src).toMatch(/tryRequire\(\s*absPath\s*,/);
  });

  it("all three optional feature modules load by absolute path", () => {
    for (const name of ["morning-briefing", "weekly-briefing", "smart-monitor"]) {
      const mod = tryRequire(path.join(ROOT, "src/runtime/routine-agent", name), "FALLBACK");
      expect(mod).not.toBe("FALLBACK");
    }
  });
});
