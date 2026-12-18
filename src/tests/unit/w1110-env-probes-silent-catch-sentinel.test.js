// [W1110] Pin: env-probes.js 4 silent-catch sentinels — anti-regression.
// Sites (census 0606): L349 _probeGitRemote verify (SILENT), L537 _getDiskFreeGB
// statfs fallthrough (EMPTY), L571 _getGitRepos scan (EMPTY), L591 _detectTools
// (EMPTY). All four are INTENTIONAL best-effort probe swallows — comment-only
// sentinel fix per W1110 playbook, zero behaviour change; probe fallback chain
// must never be deleted (probe report must never crash on a hostile env).
// Auditor vocab regex requires these words — keep them:
//   intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../runtime/sdk/specialists/env-probes.js");
const SRC = readFileSync(srcPath, "utf-8");

describe("W1110 env-probes silent-catch sentinels", () => {
  it("A1: git-remote verify catch keeps expected/non-fatal sentinel", () => {
    expect(SRC).toMatch(/expected: repo might not be a git repo anymore — record mismatch, non-fatal/);
  });

  it("A2: statfs fallthrough catch keeps expected/best-effort sentinel", () => {
    expect(SRC).toMatch(/expected: statfs unsupported here — fall through to legacy df probe, best-effort/);
  });

  it("A3: git-repo scan catch keeps optional/not-an-error sentinel", () => {
    expect(SRC).toMatch(/expected: not a git repo or doesn't exist — optional, skip \(not an error\)/);
  });

  it("A4: tool-detect catch keeps optional/safe-to-ignore sentinel", () => {
    expect(SRC).toMatch(/expected: tool not found — optional, safe to ignore \(not all are required\)/);
  });

  it("B1: fallback chain intact — statfs miss must still fall through to df -k (no rethrow added)", () => {
    expect(SRC).toMatch(/df -k \./);
    expect(SRC.match(/} catch \(_\) \{ \/\* expected: statfs unsupported/)).toBeTruthy();
  });

  it("B2: comment-only invariant — no throw/return added inside the 4 pinned catch bodies", () => {
    for (const frag of [
      "} catch {\n          // expected: repo might not be a git repo anymore",
      "/* expected: statfs unsupported here",
      "// expected: not a git repo or doesn't exist",
      "// expected: tool not found",
    ]) {
      expect(SRC).toContain(frag);
    }
  });
});
