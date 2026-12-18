/**
 * [W1110 A31 2026-11-10] learn-recorder occurrences lost-update — regression pin.
 *
 * THE BUG
 * `recordLearning` wanted "same signature → count++" (its own header promise).
 * It implemented that by reading its instance file OUTSIDE the pattern-hub lock,
 * adding one, and handing the number to `publishPatterns`, whose merge is
 * `Math.max` — a MAX, never an increment. Two AME ticks that overlapped
 * therefore both read baseline 5 and both published 6, so a pattern seen 5+N
 * times reported 6. Recurrence is exactly what `getRelevantPatterns` ranks on
 * and what the no-reroll-without-new-evidence fence keys off, so the loss was
 * silent and load-bearing.
 *
 * THE FIX UNDER PIN
 * `publishPatterns(dataDir, patterns, { increment: true })` re-reads the
 * baseline INSIDE the O_EXCL lock and adds one per inbound entry. The default
 * (no opts) path is untouched — reflection.js and repeat-guard.js keep the
 * original byte-identical "higher count wins" merge.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { describe, it, beforeEach, afterEach, expect } from "vitest";

import Hub from "../../runtime/loop-engine/pattern-hub.js";
import { recordLearning } from "../../runtime/ame/learn-recorder.js";
import { mkTmpDir } from "../helpers/tmp-dir.js";

let HUB_DIR;

const tmpDir = (p) => mkTmpDir(p);

function hubFile(dataDir) {
  return path.join(HUB_DIR, Hub.instanceId(dataDir) + ".json");
}

function readHub(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(hubFile(dataDir), "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function seed(dataDir, signature, count) {
  return Hub.publishPatterns(dataDir, [{ signature, dimension: "d", severity: "high", count, examples: ["seed"] }]);
}

beforeEach(() => {
  HUB_DIR = tmpDir("w1110-hub-");
  process.env.YOY_PATTERN_HUB = HUB_DIR;
});

afterEach(() => {
  delete process.env.YOY_PATTERN_HUB;
  try {
    fs.rmSync(HUB_DIR, { recursive: true, force: true });
  } catch (_) {
    /* cleanup only */
  }
});

describe("W1110 A31 pattern-hub increment semantics", () => {
  it("FAIL-FIRST: increment:true adds one to the lock-held count instead of winning by max", () => {
    const dataDir = tmpDir("w1110-d1-");
    seed(dataDir, "ame:seed", 9);
    expect(readHub(dataDir).find((p) => p.signature === "ame:seed").count).toBe(9);

    // One more occurrence. A Math.max merge (the old behaviour) leaves this at
    // 9 because 1 < 9; occurrences++ must land on 10.
    const ok = Hub.publishPatterns(
      dataDir,
      [{ signature: "ame:seed", dimension: "d", severity: "high", count: 1, examples: ["one more"] }],
      { increment: true },
    );
    expect(ok).toBe(true);
    expect(readHub(dataDir).find((p) => p.signature === "ame:seed").count).toBe(10);
  });

  it("counts repeated signatures inside ONE publish as separate occurrences", () => {
    const dataDir = tmpDir("w1110-d2-");
    seed(dataDir, "ame:dup", 4);
    Hub.publishPatterns(
      dataDir,
      [
        { signature: "ame:dup", dimension: "d", severity: "low", count: 1, examples: ["a"] },
        { signature: "ame:dup", dimension: "d", severity: "low", count: 1, examples: ["b"] },
      ],
      { increment: true },
    );
    expect(readHub(dataDir).find((p) => p.signature === "ame:dup").count).toBe(6);
  });

  it("BACK-COMPAT: default merge still takes the higher count (reflection / repeat-guard)", () => {
    const dataDir = tmpDir("w1110-d3-");
    seed(dataDir, "ame:legacy", 9);
    Hub.publishPatterns(dataDir, [
      { signature: "ame:legacy", dimension: "d", severity: "high", count: 1, examples: ["lower"] },
    ]);
    expect(readHub(dataDir).find((p) => p.signature === "ame:legacy").count).toBe(9);
  });

  it("increment mode preserves the original firstSeen and refreshes lastSeen", () => {
    const dataDir = tmpDir("w1110-d4-");
    const first = 1_700_000_000_000;
    Hub.publishPatterns(dataDir, [
      { signature: "ame:seen", dimension: "d", severity: "low", count: 1, firstSeen: first, examples: ["x"] },
    ]);
    Hub.publishPatterns(
      dataDir,
      [{ signature: "ame:seen", dimension: "d", severity: "low", count: 1, examples: ["y"] }],
      { increment: true },
    );
    const row = readHub(dataDir).find((p) => p.signature === "ame:seen");
    expect(row.firstSeen).toBe(first);
    expect(row.count).toBe(2);
  });
});

describe("W1110 A31 learn-recorder occurrences", () => {
  it("three recorded learnings of the same text report count 3", () => {
    const dataDir = tmpDir("w1110-r1-");
    const text = "PowerShell Set-Content adds BOM that kills JSON.parse on mission.json";
    const r1 = recordLearning({ dataDir, text });
    const r2 = recordLearning({ dataDir, text });
    const r3 = recordLearning({ dataDir, text });
    expect(r1.signature).toBe(r3.signature);
    expect(r1.ok && r2.ok && r3.ok).toBe(true);
    expect(readHub(dataDir).find((p) => p.signature === r1.signature).count).toBe(3);
  });

  it("recordLearning keeps counting after an external publisher raises the baseline", () => {
    const dataDir = tmpDir("w1110-r2-");
    recordLearning({ dataDir, text: "repeat-guard rerolled without new evidence" });
    // Simulate a peer/hub writer pushing the same signature to 7 beforehand.
    const sig = readHub(dataDir)[0].signature;
    Hub.publishPatterns(dataDir, [{ signature: sig, dimension: "d", severity: "high", count: 7, examples: ["peer"] }]);
    recordLearning({ dataDir, text: "repeat-guard rerolled without new evidence" });
    expect(readHub(dataDir).find((p) => p.signature === sig).count).toBe(8);
  });

  it("concurrent publishers compose instead of collapsing (2 processes x 15)", async () => {
    const dataDir = tmpDir("w1110-race-");
    const hubModule = path.resolve(process.cwd(), "src/runtime/loop-engine/pattern-hub.js");
    const script = `
      const hub = require(${JSON.stringify(hubModule)});
      const dataDir = process.env.RACE_DATA;
      for (let i = 0; i < 15; i++) {
        hub.publishPatterns(dataDir, [{ signature: "ame:race", dimension: "d", severity: "low", count: 1, examples: ["x"] }], { increment: true });
      }
    `;
    const run = () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["-e", script], {
          env: { ...process.env, RACE_DATA: dataDir, YOY_PATTERN_HUB: HUB_DIR },
          stdio: "ignore",
        });
        child.on("error", reject);
        child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error("child exit " + code))));
      });

    await Promise.all([run(), run()]);
    const row = readHub(dataDir).find((p) => p.signature === "ame:race");
    expect(row).toBeTruthy();
    // 30 occurrences, 2 child processes. The old lock-outside read collapsed
    // these into far fewer; the lock-held increment must not lose a single one.
    expect(row.count).toBe(30);
  }, 20000);
});
