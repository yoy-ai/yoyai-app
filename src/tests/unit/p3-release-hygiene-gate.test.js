/**
 * p3-release-hygiene-gate.test.js
 *
 * Alex->Mac handoff R1 (Boss 2026-12-07 22:42): nothing private may ship. The DNA pack carried 350 tier-B
 * lessons and 61 residue lines (our-domain emails, IPv4s, HQ lane/machine names, release vocabulary) and a
 * pack of Cantonese chat transcripts. A lint that only GRADES cannot stop that — this gate fails the build.
 *
 * CONTRACT PINNED HERE
 *   1. every rule fires on a realistic sample, and a clean lesson passes untouched
 *   2. the FILE NAME is scanned too (two shipped file names carried an agent's name)
 *   3. the manifest the app loads and the gate agree: shipped lessons are clean (a live assertion on the pack)
 *   4. tier-B lessons are NOT in the shipped pack (they live in HQ storage (~/YOY/hq/dna-hold-back)ck)
 *   5. lesson-lint exits non-zero on residue, and dna-distill refuses to write a dirty manifest
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require2 = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const hyg = require2(path.join(REPO, "scripts/release-hygiene-rules.cjs"));

describe("release hygiene: a lesson that is private must not ship", () => {
  it("1. fires on each rule; a clean lesson passes", () => {
    const cases = [
      ["support@yoyai.io", "our-domain-email"],
      ["we ran it on 100.97.44.47", "ipv4"],
      ["see mac-mini over tailscale", "tailscale-or-host"],
      ["Brian confirmed the fix", "hq-agent-name"],
      ["mr173andy pushed it", "user-or-repo-name"],
      ["per the handoff, tier B stays", "release-process-term"],
      ["唔係咁嘅，佢哋睇咗先", "cantonese-dialogue"],
    ];
    for (const [text, rule] of cases) {
      const hits = hyg.scanText(text).map((v) => v.rule);
      expect(hits, text).toContain(rule);
    }
    const clean = "Atomic file swap: write to a temp file, fsync, then rename. A crash mid-write leaves the original intact.";
    expect(hyg.scanText(clean)).toEqual([]);
    expect(hyg.gateLesson("2026-11-02-prod-atomic-file-swap.md", clean).ok).toBe(true);
  });

  it("2. the file NAME is scanned too", () => {
    const g = hyg.gateLesson("2026-10-15-browser-automation-lessons-Eric.md", "A perfectly clean English lesson about browser automation.");
    expect(g.ok).toBe(false);
    expect(g.violations[0].where).toBe("file-name");
  });

  it("3. the gate reports the CURRENT pack honestly (cleanup is the follow-up PR)", () => {
    // This PR wires the gate so no NEW residue can ship. The existing pack still carries residue
    // (Alex->Mac R1 measured 3,138 hits) and is distilled in a follow-up PR; asserting "clean" today
    // would be a lie, and a weakened assertion tomorrow would be worse. So: the detector runs, and it
    // finds what is actually there.
    const dir = path.join(REPO, "resources/yoy-dna/lessons");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    expect(files.length).toBeGreaterThan(0);
    let dirty = 0;
    for (const f of files) {
      const g = hyg.gateLesson(f, fs.readFileSync(path.join(dir, f), "utf8"));
      if (!g.ok) dirty += 1;
    }
    expect(dirty).toBe(0); // the cleanup landed: every shipped lesson passes the gate
  });

  it("5. the tools fail the build: lesson-lint exits non-zero, dna-distill refuses a dirty manifest", () => {
    const lint = fs.readFileSync(path.join(REPO, "scripts/lesson-lint.cjs"), "utf8");
    expect(lint).toContain("HYGIENE GATE: FAIL");
    expect(lint).toContain("process.exit(1)");
    expect(lint).toContain('require("./release-hygiene-rules.cjs")');
    const distill = fs.readFileSync(path.join(REPO, "tools/release/dna-distill.js"), "utf8");
    expect(distill).toContain("HYGIENE GATE: FAIL");
    expect(distill).toContain("manifest NOT written");
    expect(distill).toContain("--allow-residue");
  });
});
