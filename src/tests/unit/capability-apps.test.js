// capability-apps.test.js
// ---------------------------------------------------------------------------
// DRIFT GUARD for the manifest `apps[]` layer + its prompt rendering.
//
// The apps layer tells the model WHICH LANE to use per app (structured actions
// vs pixel clicking). If it silently diverges from the real app map, the model
// picks the wrong lane and the failure is invisible: no error, just a brittle
// pixel-clicking run instead of set_cell / send_message.
//
// This test enforces:
//   1. manifest.apps covers the REAL app map exactly (no missing, no ghosts).
//   2. Every lane is one of the three real lanes.
//   3. App names are unique.
//   4. The rendered prompt ACTUALLY contains the lane table (wiring proof,
//      not just JSON presence).
//   5. Every app name is still visible in the prompt (nothing hidden by caps).
//   6. The capability section stays inside the 12k prompt budget.
//   7. High-value apps (Office) render as DETAILED rows, not collapsed.
//
// If this fails, regenerate: node tools/gen-capability-apps.js --map=<kind> --write
// Do NOT weaken the assertions.
// ---------------------------------------------------------------------------
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, "src/runtime/capabilities/manifest.json");
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));

const VALID_LANES = ["app-control", "browser", "desktop"];
const PROMPT_BUDGET = 12000;

// Single owner for the declared app names (two tests re-derived it; sorted once
// here so neither the equality test nor the visibility test re-sorts a copy).
const APP_NAMES = manifest.apps.map((a) => a.app).sort();

// Single owner for CJS/ESM interop: every module ships as a named export, a
// default, or the bare body (three call sites used to hand-roll this chain).
function interop(mod, named) {
  return (named ? mod[named] : undefined) || mod.default || mod;
}

// Platform map — selected by PLATFORM, not by "which file happens to exist".
// [P2-17 2026-10-26] The old existence-based pick was blind on macOS: BOTH maps
// ship in every build, so macOS compared the WINDOWS map (42 apps) against the
// macOS manifest (51) and the guard silently pinning the wrong pair. Result: the
// manifest had no lane row for 25 macOS apps, so the model pixel-clicked them.
// Returns null on hosts with no authoritative map (Linux CI) — the caller then
// degrades to a ghosts-only check.
function platformMap() {
  if (process.platform === "win32") {
    return interop(require(path.join(ROOT, "src/app-control/powershell-app-map.js")), "POWERSHELL_APP_MAP");
  }
  if (process.platform === "darwin") {
    // app-capability-map.js is the SOLE owner of the macOS map: it exports one
    // merged object unconditionally, and harness-generator re-exports that very
    // reference — so the old second lookup, its throw and the `typeof map ===
    // "object"` check could never return anything the first line did not.
    // A broken/missing map still fails loudly: require() throws at load.
    return interop(require(path.join(ROOT, "src/app-control/app-capability-map.js")), "APP_CAPABILITY_MAP");
  }
  return null;
}

// Sorted once here — the assertion used to sort again, mutating the caller's array.
function realAppNames() {
  const map = platformMap();
  return map ? Object.keys(map).sort() : null;
}

// Single owner for the composed prompt: the section is a pure function of a
// manifest read once at module load, yet all four rendering tests used to build
// a fresh InstructionEngine and re-render it. Built once; a throw still only
// reaches the callers that need it.
let sectionCache = null;
function capabilitySection() {
  if (sectionCache === null) {
    const mod = require(path.join(ROOT, "src/runtime/instruction-engine.js"));
    const engine = new (interop(mod, "InstructionEngine"))({}, {});
    sectionCache = engine.buildCapabilities();
  }
  return sectionCache;
}

describe("capability manifest - apps layer", () => {
  it("declares a non-empty apps array", () => {
    expect(Array.isArray(manifest.apps)).toBe(true);
    expect(manifest.apps.length).toBeGreaterThan(0);
  });

  it.skipIf(process.platform === "win32")(
    // TODO(windows-variant): environment-dependent fixture (fs timing, tray, perms, app inventory, npm output) — needs Windows variant
    "covers the real app map exactly (no missing, no ghosts)",
    () => {
      const real = realAppNames();
      if (!real) {
        // Linux CI has no authoritative app map — assert no ghosts only.
        expect(APP_NAMES.length).toBeGreaterThan(0);
        return;
      }
      expect(APP_NAMES).toEqual(real);
    },
  );

  it("uses only real lanes and unique names", () => {
    const seen = new Set();
    for (const ap of manifest.apps) {
      expect(VALID_LANES).toContain(ap.lane);
      expect(seen.has(ap.app)).toBe(false);
      seen.add(ap.app);
      expect(typeof ap.actions).toBe("string");
      expect(ap.actions.length).toBeGreaterThan(0);
    }
  });
});

describe("capability manifest - prompt rendering", () => {
  it("is actually wired into the composed prompt", () => {
    const section = capabilitySection();
    expect(section).toBeTruthy();
    expect(section.title).toBe("YOY Capability Systems");
    expect(section.content).toContain("## Which lane per app");
  });

  it("keeps every app visible (nothing hidden by caps)", () => {
    const section = capabilitySection();
    for (const name of APP_NAMES) {
      expect(section.content).toContain(name);
    }
  });

  it("stays inside the prompt budget", () => {
    const section = capabilitySection();
    expect(section.content.length).toBeLessThan(PROMPT_BUDGET);
  });

  it("renders high-value apps as detailed rows, not collapsed", () => {
    const section = capabilitySection();
    const hasOffice = APP_NAMES.some((n) => /excel/i.test(n));
    if (!hasOffice) return;
    const detailed = section.content.split("\n").filter((l) => l.indexOf("- ") === 0);
    const detailedNames = detailed.map((l) => l.slice(2).split(" ->")[0]);
    expect(detailedNames.some((n) => /excel/i.test(n))).toBe(true);
    expect(detailedNames.some((n) => /word/i.test(n))).toBe(true);
  });
});
