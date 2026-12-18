import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * G2 gate coverage — every deliverable generator family must run the
 * deliverable-manifest pre-flight. Added 2026-11-06 after AME unit
 * u1-gate-coverage found create_pdf was the only unguarded family.
 */

const SRC = path.resolve(__dirname, "../../..");
const EXECUTOR = path.join(SRC, "src/tool-executor.js");

function caseBlock(name) {
  const src = fs.readFileSync(EXECUTOR, "utf8");
  const idx = src.indexOf(`case "${name}"`);
  if (idx === -1) return "";
  return src.slice(idx, idx + 2200);
}

describe("G2 gate coverage across deliverable families", () => {
  it("create_document runs the manifest pre-flight", () => {
    expect(caseBlock("create_document")).toMatch(/deliverable-manifest/);
    // [AME C748] gate logic moved to the dedup family mixin — assert the arm
    // still routes through it (a silent unwiring would leave the family blind)
    expect(caseBlock("create_document")).toMatch(/_deliverableDedupCheck/);
    expect(caseBlock("create_document")).toMatch(/_deliverableDedupRecord/);
  });

  it("create_pdf runs the manifest pre-flight (regression: found ungated 2026-11-06)", () => {
    const block = caseBlock("create_pdf");
    expect(block).not.toBe("");
    expect(block).toMatch(/deliverable-manifest/);
    expect(block).toMatch(/_deliverableDedupCheck/);
  });

  it("create_pdf honours the dedup:false opt-out", () => {
    // [AME C748] opt-out lives in the dedup family mixin — assert the
    // implementation keeps it AND the dispatcher arm calls the family method
    const mixin = fs.readFileSync(path.join(SRC, "src/tool-handlers/executor-deliverable-dedup.js"), "utf8");
    expect(mixin).toMatch(/dedup !== false/);
    expect(mixin).toMatch(/action === "reuse"/);
    expect(caseBlock("create_pdf")).toMatch(/_deliverableDedupCheck/);
  });

  it("dedup family is wired onto ToolExecutor.prototype [AME C748]", () => {
    const { ToolExecutor } = require(path.join(SRC, "src/tool-executor.js"));
    expect(typeof ToolExecutor.prototype._deliverableDedupCheck).toBe("function");
    expect(typeof ToolExecutor.prototype._deliverableDedupRecord).toBe("function");
  });

  it("manifest module stays dependency-free and non-throwing", () => {
    const m = require(path.join(SRC, "src/runtime/deliverable-manifest.js"));
    expect(() => m.check({ title: null })).not.toThrow();
    expect(() => m.record({})).not.toThrow();
    expect(m.check({ title: null }).action).toBe("allow");
  });
});
