/**
 * [LaneB b18 2026-11-09] Pin tests — sdk tail silent-catch fixes (Bible §5).
 *
 * Scope (2026-11-10 rebase onto main @74760c256): sections 1 (cold-start-guard
 * onFailoverHint) and 2 (lesson-backfill-scheduler flag I/O) are ALREADY
 * landed on main via the b24 §5 sweep and are pinned by
 * laneb-sdk-tail5-silent-catch.test.js + failover-silent-catch-observability
 * — deliberately dropped here to avoid duplicate pins. This file now pins
 * ONLY the net-new coverage:
 *
 *   context-prompt-family._buildRecentLessonsBlock: unreadable dirs are
 *   counted + warn-once and the block degrades to "" (fail-open), while a
 *   healthy scan produces the SAME block shape and stays warn-free.
 *
 * [RE-PIN 2026-11-13 C977, provenance f77e34d9a "restore lessons-scan failure
 * trail reverted by conflict sweep"] — the counter seam changed shape twice:
 * 724fe3062 added __getLaneBLessonScanFailures(); 69716ea0c restored it; the
 * newer f77e34d9a restore (now on main) exports the counter directly as
 * `lessonsScanFailures = { dir, file }` with warn-once via _warnLessonsScanOnce
 * (wording: "lessons <kind> unavailable: <target> (<detail>) - that history is
 * omitted from the prompt (fail-open by design)"). Same visibility contract;
 * pins re-anchored: counter read = dir + file sum; warn assertion follows the
 * landed wording. Tests-only, zero source seams added.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getPath } from "../../runtime/paths.js";

const cpf = require("../../runtime/sdk/context-prompt-family.js");

function lessonsFailureTotal() {
  return cpf.lessonsScanFailures.dir + cpf.lessonsScanFailures.file;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("context-prompt-family: lesson scan failures visible, block fail-open", () => {
  it("healthy scan produces the block and stays warn-free (content + zero-tax pins)", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-cpf-"));
    // [w1209 2026-12-09] Hermetic: getDciLearningDir() falls back to the machine's real lesson dir
    // (11,983 files on the fleet box), so this test listed the host's lessons besides its own - and
    // read every one of them inline. Point it at a private, empty dir.
    const prevLearnDir = process.env.YOY_DCI_LEARNING_DIR;
    process.env.YOY_DCI_LEARNING_DIR = path.join(dataDir, "dci-learning");
    try {
      const memDir = getPath("memories", dataDir);
      fs.mkdirSync(memDir, { recursive: true });
      const body = "# Lesson one\n" + "content ".repeat(60) + " deployment rollback ";
      fs.writeFileSync(path.join(memDir, "lesson-one.md"), body, "utf8");
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const before = lessonsFailureTotal();
      const block = cpf._buildRecentLessonsBlock(dataDir, "how to rollback deployment");
      expect(block).toContain("## RECENT LESSONS");
      expect(block).toContain("Lesson one");
      expect(lessonsFailureTotal()).toBe(before); // zero tax
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      if (prevLearnDir === undefined) delete process.env.YOY_DCI_LEARNING_DIR;
      else process.env.YOY_DCI_LEARNING_DIR = prevLearnDir;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("unreadable dir degrades to empty block, counted + warn-once (fail-open pin)", () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = new Error("EACCES scan");
    let first = true;
    vi.spyOn(fs, "readdirSync").mockImplementation(() => {
      if (first) {
        first = false;
        throw err;
      }
      return [];
    });
    const before = lessonsFailureTotal();
    const block = cpf._buildRecentLessonsBlock("/tmp/laneb-b18-unused", "anything");
    expect(block).toBe(""); // fail-open: never throws, block degrades
    expect(lessonsFailureTotal()).toBe(before + 1); // dir failure counted
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain("unavailable"); // f77e34d9a wording
    expect(String(warnSpy.mock.calls[0][0])).toContain("fail-open by design");
  });
});
