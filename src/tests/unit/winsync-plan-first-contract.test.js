/**
 * [win-sync w1133b] The prompt used to give two opposite instructions: "Chain tools directly. No planning text
 * between steps." (EXECUTION RULES) and "Suggest before execute for multi-step tasks — show the plan first."
 * (LEAST PRIVILEGE, buried). Chaining won because it sat in the rules block — which is exactly why the behaviour
 * looked arbitrary: sometimes it planned, usually it just acted.
 *
 * The reconciled contract is a pair, and deleting either half must break this test rather than silently drift.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = readFileSync(path.join(ROOT, "src/runtime/sdk/context-prompt-family.js"), "utf8");

describe("the plan-first contract is stated once, clearly", () => {
  it("keeps direct chaining — it is what makes the agent fast", () => {
    expect(SRC).toMatch(/Chain tools directly, once the approach is agreed/);
  });

  it("no longer forbids planning outright (only narration)", () => {
    expect(SRC).not.toMatch(/No planning text between steps/);
    expect(SRC).toMatch(/No planning \*narration\* between steps/);
  });

  it("requires a plan before mutating multi-step work, with the three parts", () => {
    expect(SRC).toMatch(/Plan before mutating multi-step work/);
    expect(SRC).toMatch(/goal · steps · risks/);
  });

  it("says what happens when the plan is refused (read-only research)", () => {
    expect(SRC).toMatch(/read-only research until the plan is approved/);
  });
});
