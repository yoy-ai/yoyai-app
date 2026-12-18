/**
 * instance-lock-holder-identity.test.js
 *
 * WHY (row #339, measured live 2026-11-22): a second instance STOLE the lock from a healthy first instance at
 * lock-age 141s (both PIDs alive, two Electron instances on ports 9352+9354). Root cause: the "is the holder YOY?"
 * probe was a 100ms SYNCHRONOUS spin around an ASYNCHRONOUS `net.connect` callback — the callback cannot run while the
 * thread spins, so the probe always answered "no", and the caller fell back to a 90-second age window. Any instance
 * whose boot exceeds 90s (embedding model load, busy machine) got stolen.
 *
 * This pins the replacement: a synchronous process-identity check, and the rule that a verified YOY holder blocks
 * acquisition regardless of lock age.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/main/instance-lock.js");
const src = fs.readFileSync(SRC, "utf8");

describe("instance lock holder identity", () => {
  it("does not spin synchronously waiting for an async socket callback", () => {
    // The old shape: a while-loop waiting on a flag only a callback could set.
    expect(src).not.toMatch(/while\s*\(!connected[^)]*\)\s*\{/);
    expect(src).not.toMatch(/_holderAnswersHealthPort/);
  });

  it("identifies the holder with a synchronous process check", () => {
    expect(src).toMatch(/function _holderIsYoyProcess\(pid\)/);
    expect(src).toMatch(/execFileSync\(\s*"ps",\s*\["-p"/);
    expect(src).toMatch(/Electron\|yoyai\|YOY/);
  });

  it("a verified YOY holder blocks acquisition before the age window is consulted", () => {
    const body = src.slice(src.indexOf("_holderIsYoyProcess(stalePid)"));
    const holderCheck = body.indexOf("_holderIsYoyProcess(stalePid)");
    const ageCheck = body.indexOf("_lockAgeMs < 90000");
    expect(holderCheck).toBeGreaterThan(-1);
    expect(ageCheck).toBeGreaterThan(holderCheck); // identity first, age second
    expect(body.slice(0, 400)).toMatch(/return true/);
  });
});
