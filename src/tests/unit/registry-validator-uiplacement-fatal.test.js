/**
 * registry-validator-uiplacement-fatal.test.js — the publish gate passes a registry
 * that carries uiPlacement keys the schema never declared.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main 0dd344073):
 *   `node scripts/validate-registry.js <pre-#5161 registry>` printed 30 lines of
 *       WARN ...uiPlacement.capabilities :: unknown uiPlacement key
 *       WARN ...uiPlacement.chat        :: unknown uiPlacement key
 *   and then     RESULT: PASS   exit 0.
 *   validate-registry.js exited purely on `r.valid`, and unknown uiPlacement keys
 *   are WARNINGS, so the one gate that stands between the truth registry and
 *   nindeai.cn / the public feed happily published vocabulary drift.
 *
 *   That is exactly how the retired pair { "capabilities": true, "chat": false }
 *   reached 15 shipped models. The vitest guard (fay-uiplacement-vocabulary-drift
 *   G2/G3) catches it, but only if vitest runs; registry:sync, the weekly job and
 *   publish-registry.yml all trust this CLI's exit code and nothing else.
 *
 * INVARIANTS LOCKED HERE
 *   G1 an unknown uiPlacement key makes the CLI exit non-zero with RESULT: FAIL.
 *   G2 the offending path is named, so the failure states where to fix it.
 *   G3 advisory warnings stay advisory: the real truth registry (which carries
 *      legit emoji/pricing warnings) must still PASS — the gate is not a
 *      blanket fail-on-any-warning.
 *
 * FIX WHEN THIS FAILS: map the retired key onto its declared equivalent
 * (mainApiSelectable / capabilitiesSelectable) in src/ai/ai-model-registry.json,
 * then `npm run registry:sync`. Never hand-edit the legacy copy.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uipval-"));
  const p = path.join(dir, "registry.json");
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
  return p;
}

/** Deep clone of the truth registry with one model given a retired uiPlacement key. */
function withRetiredKey() {
  const reg = JSON.parse(fs.readFileSync(TRUTH, "utf8"));
  let injected = null;
  for (const [pid, prov] of Object.entries(reg.providers || {})) {
    for (const [mid, model] of Object.entries(prov.models || {})) {
      model.uiPlacement = Object.assign({}, model.uiPlacement, { chat: false });
      injected = `${pid}/${mid}`;
      break;
    }
    if (injected) break;
  }
  expect(injected, "truth registry must contain at least one provider+model").toBeTruthy();
  return { reg, injected };
}

describe("validate-registry.js — unknown uiPlacement keys are fatal", () => {
  it("G1+G2: an undeclared uiPlacement key fails the publish gate and names the path", () => {
    const { reg, injected } = withRetiredKey();
    const { code, out } = runCli(writeTemp(reg));
    expect(code, "unknown uiPlacement key must NOT exit 0:\n" + out).not.toBe(0);
    expect(out).toContain("RESULT: FAIL");
    expect(out).toContain(".uiPlacement.chat");
    expect(out).toContain("unknown uiPlacement key");
    expect(out).toContain("mainApiSelectable");
    expect(injected.length).toBeGreaterThan(0);
  });

  it("G3: the shipped truth registry still PASSES (advisory warnings stay advisory)", () => {
    const { code, out } = runCli(TRUTH);
    expect(code, "truth registry must pass the gate:\n" + out).toBe(0);
    expect(out).toContain("RESULT: PASS");
    expect(out).not.toContain("RESULT: FAIL");
  });
});
