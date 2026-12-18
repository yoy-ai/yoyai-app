/**
 * W1115-SHELL-DISCIPLINE — the three fleet-wide beat wasters are stated up front.
 *
 * Measured on 2026-11-14 from agent failure-log.jsonl:
 *   Brian 12 + David 32  "fatal: not a git repository" / "'main' is already checked out"
 *   Brian 14 + David 20  "M6 gate: NOTHING RAN"  (home-wide find/grep -r)
 *   David 6              "grep: invalid option -- P" (BSD grep has no -P)
 *
 * Each retry costs a full model turn, so the rules are injected proactively
 * instead of being rediscovered after the gate refuses.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const InstructionEngine = require_("../../runtime/instruction-engine.js");

function section() {
  const e = new InstructionEngine({ personality: {} });
  const s = e.buildShellDiscipline();
  expect(s).toBeTruthy();
  expect(s.content).toBeTruthy();
  return s;
}

describe("W1115 shell discipline", () => {
  it("exists with title and priority 72", () => {
    const s = section();
    expect(s.title).toBe("Shell Discipline");
    expect(s.priority).toBe(72);
  });

  it("forbids checking out main in a worktree and gives the replacement", () => {
    const c = section().content;
    expect(c).toMatch(/git checkout main/);
    expect(c).toMatch(/git switch -c/);
  });

  it("forbids machine-wide find/grep and names mdfind", () => {
    const c = section().content;
    expect(c).toMatch(/NEVER SEARCH THE WHOLE MACHINE/);
    expect(c).toMatch(/mdfind/);
  });

  it("covers the BSD grep trap on macOS", () => {
    if (process.platform === "win32") return;
    const c = section().content;
    expect(c).toMatch(/grep -P/);
    expect(c).toMatch(/grep -E/);
  });

  it("is wired into the composed prompt", () => {
    const e = new InstructionEngine({ personality: {} });
    const prompt = e.compose({ model: "glm-5.3" });
    expect(prompt).toMatch(/Shell Discipline/);
  });
});
