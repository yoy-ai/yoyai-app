/**
 * registry-validator-visionselectable-fatal.test.js — the publish gate passes a
 * registry where a model declares vision but the vision surface is switched off.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main dc24715aa):
 *   validatePlacement() cross-checks uiPlacement against capabilities three times
 *   for mainApiSelectable — all three are ctx.err(). The fourth cross-check, the
 *   vision one, was the only ctx.warn() left in the block:
 *
 *       if (m.capabilities && m.capabilities.visionChat === true
 *           && m.uiPlacement.visionSelectable !== true) {
 *         ctx.warn(M + ".uiPlacement.visionSelectable",
 *                  "capabilities.visionChat is true but visionSelectable is not");
 *       }
 *
 *   validateRegistry() computes valid = errors.length === 0, and
 *   registry-auto-updater.js gates the weekly publication on _schemaReport.valid
 *   alone (it never calls partitionWarnings). So a drifted registry validates,
 *   publishes, and the model is then dropped from EVERY vision surface:
 *       src/ai/model-classifier.js:128          if (placement.visionSelectable)
 *                                               surfaces.vision.push(model)
 *       src/ai/model-capability-registry.js:255 .filter(m => m.uiPlacement?.visionSelectable)
 *       src/renderer/js/enhanced-capabilities.js:31  return placement.visionSelectable === true
 *
 *   The user-visible result: a model that advertises vision (visionChat: true) is
 *   silently missing from the vision picker and its vision capability reads as
 *   unsupported. Warning-only means nothing ever blocks that drift from shipping.
 *   Same defect class already made fatal for riskFlags (#5160), undeclared
 *   uiPlacement keys (#5165) and undeclared capability keys (#5166).
 *
 * INVARIANTS LOCKED HERE
 *   G1 visionChat:true with visionSelectable absent fails the publish gate
 *      (non-zero exit, RESULT: FAIL) instead of warn-and-publish.
 *   G2 the failure names the offending model path and .uiPlacement.visionSelectable,
 *      so the operator is told exactly where to fix it.
 *   G3 the shipped truth registry still PASSES — promoting this one cross-check
 *      must not turn advisory warnings into a blanket fail-on-any-warning.
 *      Measured at the time of writing: 378 models, 125 with visionChat === true,
 *      all 125 already declare visionSelectable === true, so 0 models are
 *      newly blocked by the stricter gate. That is why this promotion is safe.
 *
 * FIX WHEN THIS FAILS: if a model genuinely has vision, set
 *   capabilities.visionChat = true AND uiPlacement.visionSelectable = true.
 * If it should not be offered in the vision picker, set visionChat = false.
 * Edit src/ai/ai-model-registry.json, then `npm run registry:sync`. Never
 * hand-edit the legacy copy (src/ai-model-registry.json).
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

const ROOT = process.cwd();
const CLI = path.join(ROOT, "scripts", "validate-registry.js");
const TRUTH = path.join(ROOT, "src", "ai", "ai-model-registry.json");

function runCli(target) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, target], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out: stdout };
  } catch (e) {
    return { code: e.status, out: String(e.stdout || "") + String(e.stderr || "") };
  }
}

function writeTemp(obj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "visiongate-"));
  const p = path.join(dir, "registry.json");
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

/**
 * Deep clone of the truth registry where the FIRST vision-capable model is made
 * to declare visionChat:true while its visionSelectable is removed — i.e. exactly
 * the drift the warn-only cross-check used to let through.
 */
function withVisionDrift() {
  const reg = JSON.parse(fs.readFileSync(TRUTH, "utf8"));
  let injected = null;
  for (const [pid, prov] of Object.entries(reg.providers || {})) {
    for (const [mid, model] of Object.entries(prov.models || {})) {
      model.capabilities = Object.assign({}, model.capabilities, { visionChat: true });
      const placement = Object.assign({}, model.uiPlacement);
      delete placement.visionSelectable;
      model.uiPlacement = placement;
      // The CLI reports paths in dotted form: providers.<pid>.models.<mid>
      injected = `providers.${pid}.models.${mid}`;
      break;
    }
    if (injected) break;
  }
  expect(injected, "truth registry must contain at least one provider+model").toBeTruthy();
  return { reg, injected };
}

describe("validate-registry.js — visionChat without visionSelectable is fatal", () => {
  it("G1: a model declaring vision with the vision surface off fails the publish gate", () => {
    const { reg } = withVisionDrift();
    const { code, out } = runCli(writeTemp(reg));
    expect(code, "visionChat:true with visionSelectable off must NOT exit 0:\n" + out).not.toBe(0);
    expect(out).toContain("RESULT: FAIL");
  });

  it("G2: the failure is reported as an ERROR naming the model path and the offending field", () => {
    const { reg, injected } = withVisionDrift();
    const { out } = runCli(writeTemp(reg));
    // Severity matters: a WARN also prints the path, so asserting only the path
    // would pass against the warn-only validator and guard nothing. The gate is
    // only real if this line is an ERR and says publication was blocked.
    expect(out).toContain(`ERR  ${injected}.uiPlacement.visionSelectable`);
    expect(out).toContain("publish blocked");
  });

  it("G3: the shipped truth registry still PASSES (advisory warnings stay advisory)", () => {
    const { code, out } = runCli(TRUTH);
    expect(code, "truth registry must pass the gate:\n" + out).toBe(0);
    expect(out).toContain("RESULT: PASS");
    expect(out).not.toContain("RESULT: FAIL");
  });
});
