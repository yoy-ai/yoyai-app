/**
 * registry-copy-parity.test.js — the registry has TWO git-tracked copies and
 * nothing stopped them drifting apart. This is the guard.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main cf690e78c):
 *   src/ai/ai-model-registry.json   (TRUTH, 739,930 B, md5 984d8944…) — 38 providers / 378 models
 *   src/ai-model-registry.json      (legacy, 741,085 B, md5 5ed815b8…) — 35 providers / 372 models
 * They were NOT the same file. The legacy copy:
 *   • shipped 8 GHOST models the runtime registry never declared
 *     (dall-e-4, sora-turbo, whisper-large-v4, veo-4, gpt-image-2.5-flare,
 *      gpt-image-2.5-sunburst, gpt-image-2.6-flare, gpt-image-2.6-sunburst)
 *   • was MISSING 3 whole providers (brave, serpapi, tavily)
 *   • was MISSING 6 web-search/grounding entry models (gpt-5.1-web-search,
 *     claude-web-search, gemini-grounding-search, deepseek-web-tools,
 *     grok-live-search, sonar-web-search)
 *
 * WHY IT SHIPS: package.json `build.files` includes `src/**\/*`, so BOTH copies
 * are packaged into the app, and `src/tests/unit/w1110-a135-imagegen-picker-registry-agreement.test.js`
 * validates the picker against the LEGACY copy — a test could therefore pass on a
 * registry the app never loads, and ghost models reappear in the image-gen picker.
 *
 * WHY THE GUARD WAS NEEDED: scripts/sync-registry.js exists and its own header says
 * "THE #1 HISTORICAL BUG … makes every copy byte-identical, or fails loudly", but
 * nothing in CI ran it or asserted parity (only cn-mirror-sync.yml has a job that
 * merely shares the name). So any edit to one copy re-drifting was invisible until a
 * user hit it. This test makes drift impossible to merge.
 *
 * INVARIANT: byte-identical. That is exactly what sync-registry.js promises for this
 * target — asserting anything weaker (e.g. JSON deep-equal) would let formatting drift
 * silently re-appear the moment someone hand-edits one copy.
 *
 * FIX WHEN THIS FAILS: `npm run registry:sync` (source of truth is always
 * src/ai/ai-model-registry.json — never sync backwards from the legacy copy).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";

const ROOT = process.cwd();
const TRUTH_REL = "src/ai/ai-model-registry.json";
const LEGACY_REL = "src/ai-model-registry.json";
const SYNC_SCRIPT_REL = "scripts/sync-registry.js";

const abs = (p) => path.join(ROOT, p);
const readText = (p) => fs.readFileSync(abs(p), "utf8");
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
const parse = (p) => JSON.parse(readText(p));

/** modelId -> true for every model in a registry, across all providers. */
function modelIndex(reg) {
  const out = new Set();
  for (const [pid, prov] of Object.entries(reg.providers || {})) {
    for (const mid of Object.keys(prov.models || {})) out.add(pid + "/" + mid);
  }
  return out;
}

describe("model registry copy parity", () => {
  it("both git-tracked registry copies exist", () => {
    expect(fs.existsSync(abs(TRUTH_REL)), TRUTH_REL + " must exist (source of truth)").toBe(true);
    expect(fs.existsSync(abs(LEGACY_REL)), LEGACY_REL + " must exist (shipped copy)").toBe(true);
  });

  it("the legacy copy is byte-identical to the truth registry", () => {
    const truth = readText(TRUTH_REL);
    const legacy = readText(LEGACY_REL);
    const t = md5(truth);
    const l = md5(legacy);

    // Actionable diagnostic: name the actual offenders, don't just say "differs".
    let detail = "";
    if (t !== l) {
      try {
        const tReg = JSON.parse(truth);
        const lReg = JSON.parse(legacy);
        const tModels = modelIndex(tReg);
        const lModels = modelIndex(lReg);
        const ghosts = [...lModels].filter((m) => !tModels.has(m));
        const missing = [...tModels].filter((m) => !lModels.has(m));
        const tProv = Object.keys(tReg.providers || {});
        const lProv = Object.keys(lReg.providers || {});
        const provMissing = tProv.filter((p) => !lProv.includes(p));
        detail =
          "\n  truth  " +
          TRUTH_REL +
          " md5=" +
          t +
          " bytes=" +
          Buffer.byteLength(truth) +
          "\n  legacy " +
          LEGACY_REL +
          " md5=" +
          l +
          " bytes=" +
          Buffer.byteLength(legacy) +
          "\n  ghost models only in legacy (" +
          ghosts.length +
          "): " +
          (ghosts.slice(0, 12).join(", ") || "none") +
          "\n  models missing from legacy (" +
          missing.length +
          "): " +
          (missing.slice(0, 12).join(", ") || "none") +
          "\n  providers missing from legacy (" +
          provMissing.length +
          "): " +
          (provMissing.join(", ") || "none") +
          "\n  FIX: npm run registry:sync   (never edit the legacy copy by hand)";
      } catch (e) {
        detail = "\n  (could not parse for a richer diff: " + e.message + ")";
      }
    }

    expect(t + detail, "legacy registry copy drifted from the truth registry — see detail").toBe(l);
  });

  it("the shipped legacy copy declares no model the truth registry does not declare", () => {
    const tModels = modelIndex(parse(TRUTH_REL));
    const lModels = modelIndex(parse(LEGACY_REL));
    const ghosts = [...lModels].filter((m) => !tModels.has(m)).sort();
    // A ghost here is a model the picker/runtime can offer that the source of
    // truth does not know about — precisely the class of bug behind PR #5150.
    expect(ghosts, "ghost models present in " + LEGACY_REL).toEqual([]);
  });

  it("the shipped legacy copy exposes every provider the truth registry declares", () => {
    const tProv = Object.keys(parse(TRUTH_REL).providers || {}).sort();
    const lProv = Object.keys(parse(LEGACY_REL).providers || {}).sort();
    const missing = tProv.filter((p) => !lProv.includes(p));
    expect(missing, "providers absent from " + LEGACY_REL).toEqual([]);
  });

  it("sync-registry.js still declares the legacy in-repo copy as a sync target", () => {
    // The parity fix above is only durable while the sync tooling covers this
    // exact path. If someone removes the target, sync would stop repairing the
    // copy the app ships and this guard would be the only thing left holding.
    const src = readText(SYNC_SCRIPT_REL);
    expect(src).toMatch(/src['"],\s*['"]ai-model-registry\.json['"]/);
  });
});
