// w-b1: TESTING-DOCTRINE-2026-11-23.md must live IN the repo.
// Charles fleet-checks cite "ops/TESTING-DOCTRINE-2026-11-23.md" as the
// standing evidence rules, but the file only ever existed in the machine-local
// ~/YOY/ops/ (outside git). A rule that is not in the repo cannot bind
// fresh clones or CI. Guard: file exists in repo ops/ and contains the
// three load-bearing clauses quoted by the fleet.
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const DOC = path.resolve(__dirname, "../../../ops/TESTING-DOCTRINE-2026-11-23.md");

describe("w-b1 testing doctrine is in-repo", () => {
  it("ops/TESTING-DOCTRINE-2026-11-23.md exists", () => {
    expect(fs.existsSync(DOC)).toBe(true);
  });

  it("carries the three load-bearing clauses fleet-checks cite", () => {
    const doc = fs.readFileSync(DOC, "utf8");
    // Rule 1 — model prose is banned evidence
    expect(doc).toMatch(/never depend on what the model says/i);
    // Rule 2 — reading code is not evidence
    expect(doc).toMatch(/reading.*is not evidence|讀.*唔係 evidence|讀咗 code/i);
    // Rule 3 — verdicts are app-level: cause → trigger → read back
    expect(doc).toMatch(/cause → .*trigger.* → .*read back|cause.*app-level/i);
  });
});
