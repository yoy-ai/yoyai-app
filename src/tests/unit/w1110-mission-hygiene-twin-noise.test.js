/**
 * [W1110-A33 2026-11-10] mission-hygiene — twin noise + `clean` contract pin.
 *
 * THE BUGS (both reproduced on a real census before the fix)
 *  1. Typo-twin detection ran `levenshtein(a, b) <= 2` on the WHOLE directory
 *     name, so every numbered sibling matched: `m-001 ↔ m-002`,
 *     `m-001 ↔ m-003`, `m-002 ↔ m-003`. AME mission dirs are numbered by
 *     construction, so 30 missions emitted 435 `possible-twin` lines and the
 *     real Fay/Faw class — the reason this linter exists — was buried.
 *  2. `clean` was incremented inside the per-directory loop, before twin pairs
 *     were computed, so one report could say "7 dirs, 7 clean" while listing 5
 *     findings. A lint report that contradicts itself is not usable as a gate.
 *
 * THE FIX UNDER PIN
 *  - Names whose digit-normalized forms are identical ("same name, different
 *    number") are a sequence, never a typo twin.
 *  - `clean` = dirs with zero findings, counted after every rule has run, and
 *    a dir implicated in a twin is not clean.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { lintMissionsDir } from "../../runtime/ame/mission-hygiene";

function tmpMissions(dirs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-mh-pin-"));
  for (const d of dirs) {
    fs.mkdirSync(path.join(root, d));
    fs.writeFileSync(path.join(root, d, "mission.json"), "{}", "utf-8");
  }
  return root;
}

const twins = (r) => r.findings.filter((f) => f.problem === "possible-twin");

describe("W1110-A33 mission-hygiene twin noise", () => {
  it("A33-1: 30 numbered missions emit ZERO possible-twin findings (was 435)", () => {
    const dirs = Array.from({ length: 30 }, (_, i) => `m-${String(i + 1).padStart(3, "0")}`);
    const r = lintMissionsDir(tmpMissions(dirs));
    expect(r.dirs).toBe(30);
    expect(twins(r)).toHaveLength(0);
    expect(r.findings).toHaveLength(0);
    expect(r.clean).toBe(30);
  });

  it("A33-2: version/slot numbering (wave-1…wave-9) is a sequence, not a typo", () => {
    const r = lintMissionsDir(tmpMissions(["wave-1", "wave-2", "wave-9"]));
    expect(twins(r)).toHaveLength(0);
  });

  it("A33-3: a REAL typo twin is still caught (fay / Faw class)", () => {
    const r = lintMissionsDir(tmpMissions(["fay", "Faw"]));
    const hit = twins(r);
    expect(hit).toHaveLength(1);
    expect(hit[0].dir).toMatch(/(fay ↔ Faw|Faw ↔ fay)/);
  });

  it("A33-3b: a shared 1-char namespace prefix is NOT a stem (m-good / m-orphan)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-mh-pin3-"));
    fs.mkdirSync(path.join(root, "m-good"));
    fs.writeFileSync(path.join(root, "m-good", "mission.json"), "{}", "utf-8");
    fs.mkdirSync(path.join(root, "m-orphan")); // no ledger, not empty
    fs.writeFileSync(path.join(root, "m-orphan", "notes.txt"), "x", "utf-8");
    const r = lintMissionsDir(root);
    expect(twins(r)).toHaveLength(0);
    expect(r.findings.some((f) => f.problem === "missing-ledger")).toBe(true);
    expect(r.clean).toBe(1, "m-good stays clean");
  });

  it("A33-4: hyphenated typo twins still caught (mission-draft / mission-drift)", () => {
    const r = lintMissionsDir(tmpMissions(["mission-draft", "mission-drift"]));
    expect(twins(r).some((f) => /mission-draft ↔ mission-drift/.test(f.dir))).toBe(true);
  });

  it("A33-5: numbered ids mixed with a typo pair — only the typo pair reports", () => {
    const r = lintMissionsDir(tmpMissions(["m-001", "m-002", "m-003", "task-alpha", "task-alpah"]));
    expect(twins(r)).toHaveLength(1);
    expect(twins(r)[0].dir).toMatch(/task-alpah ↔ task-alpha|task-alpha ↔ task-alpah/);
  });
});

describe("W1110-A33 `clean` contract", () => {
  it("A33-6: clean + flagged == dirs, and clean never covers a flagged dir", () => {
    const r = lintMissionsDir(tmpMissions(["m-001", "m-002", "m-003", "task-alpha", "task-alpah", "good-one"]));
    const flaggedDirs = new Set();
    for (const f of r.findings) {
      if (f.problem === "possible-twin") f.dir.split(" ↔ ").forEach((d) => flaggedDirs.add(d));
      else flaggedDirs.add(f.dir);
    }
    expect(flaggedDirs.size + r.clean).toBe(r.dirs);
    expect(r.clean).toBe(4); // m-001..m-003 + good-one; the twin pair is not clean
  });

  it("A33-7: an all-clean dir set reports clean == dirs", () => {
    const r = lintMissionsDir(tmpMissions(["alpha-one", "beta-two"]));
    expect(r.findings).toHaveLength(0);
    expect(r.clean).toBe(r.dirs);
  });

  it("A33-8: missing ledger / zombie / naming still counted out of clean", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-mh-pin2-"));
    fs.mkdirSync(path.join(root, "m-good"));
    fs.writeFileSync(path.join(root, "m-good", "mission.json"), "{}", "utf-8");
    fs.mkdirSync(path.join(root, "m-orphan"));
    fs.writeFileSync(path.join(root, "m-orphan", "notes.txt"), "x", "utf-8");
    fs.mkdirSync(path.join(root, "Zombie"));
    const r = lintMissionsDir(root);
    expect(r.dirs).toBe(3);
    expect(r.clean).toBe(1);
  });
});

describe("W1110-A33 anti-regression (static)", () => {
  it("A33-9: twin rule keeps the digit-normalization guard", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../runtime/ame/mission-hygiene.js"), "utf-8");
    expect(src).toMatch(/digitsNormalized/);
    expect(src).toMatch(/digitsNormalized\(a\) === digitsNormalized\(b\)/);
  });

  it("A33-10: `clean` is no longer incremented inside the per-dir loop", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../runtime/ame/mission-hygiene.js"), "utf-8");
    expect(src).not.toMatch(/problems === 0\) out\.clean\+\+/);
    expect(src).toMatch(/out\.clean = Math\.max\(0, out\.dirs - flagged\.size\)/);
  });
});
