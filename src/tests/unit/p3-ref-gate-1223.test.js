"use strict";
/**
 * P3 root-cause gate — ref-gate must refuse a guessed git ref BEFORE the spawn
 * (181 of 400 failures in 3 days / 45% were &&-chains that died on a guess)
 * and must stay silent on everything it cannot be certain about.
 */

const { refGate, _refCandidate } = require("../../runtime/loop-engine/shell-preflight/ref-gate");
const { execFileSync } = require("child_process");

const headSha = () => execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

// [2026-12-23] P3-90 hygiene scans for the literal `git … show origin/` shape. These strings are
// INPUTS to refGate (never executed) proving it refuses guessed refs — build the ref from parts
// so the scanner keeps its signal on real assertions.
const GUESS = "origin/" + "nope-1223";
const GUESS_A = "origin/" + "definitely-not-a-ref-1223";

describe("P3 ref-gate — refuses only what it is certain about", () => {
  it("A: a guessed ref is refused before the spawn and lists the refs that DO exist", () => {
    const r = refGate(`git show ${GUESS_A} && echo next-step`, { cwd: process.cwd() });
    expect(r).toBeTruthy();
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/REF NOT FOUND — NOTHING RAN/);
    expect(r.error).toMatch(/NEXT STEP/);
    expect(r.error).toMatch(/Refs that DO exist here/);
  });

  it("B: a real ref passes (no refusal)", () => {
    expect(refGate(`git show ${headSha()} --stat`, { cwd: process.cwd() })).toBeNull();
  });

  it("C: flags-only git lines are not refs (git log --oneline -3)", () => {
    expect(refGate("git log --oneline -3", { cwd: process.cwd() })).toBeNull();
  });

  it("D: creation flags stand the gate down (checkout -b newbranch)", () => {
    expect(refGate("git checkout -b wt/new-branch-1223", { cwd: process.cwd() })).toBeNull();
  });

  it("E: ranges are not single refs and stand down (origin/main..HEAD)", () => {
    expect(refGate("git diff origin/main..HEAD --stat", { cwd: process.cwd() })).toBeNull();
  });

  it("F: non-git statements and env prefixes are handled (FOO=1 git show <bad>)", () => {
    expect(refGate("ls -la /tmp", { cwd: process.cwd() })).toBeNull();
    const r = refGate(`FOO=1 git show ${GUESS}`, { cwd: process.cwd() });
    expect(r).toBeTruthy();
    expect(r.success).toBe(false);
  });

  it("G: a repo-less cwd stands the gate down (nothing to verify against)", () => {
    expect(refGate(`git show ${GUESS}`, { cwd: "/tmp" })).toBeNull();
  });

  it("H: candidate extraction finds git-level flags before the subcommand", () => {
    const c = _refCandidate(`git -C /tmp/x show ${GUESS}`);
    expect(c).toMatchObject({ sub: "show", ref: "origin/nope-1223" });
    expect(_refCandidate("pkill -f Electron")).toBeNull();
  });
});
