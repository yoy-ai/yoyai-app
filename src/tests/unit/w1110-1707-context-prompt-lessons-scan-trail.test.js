/**
 * AME W1110 (2026-11-10, tick -1707): context-prompt lessons-scan trail pin.
 *
 * _buildRecentLessonsBlock() is the single source of truth for the RECENT
 * LESSONS prompt block (R12-F002). It fails open on purpose: a broken lessons
 * hub must never break a turn. But both failure paths used to swallow
 * silently, so an unreadable dir or an unreadable lesson file quietly
 * REMOVED history from the prompt — the turn ran on a dumber context and
 * nothing anywhere said so. Fail-open is about not blocking, not about
 * not speaking.
 *
 * Contract:
 *  L1 - unreadable lessons dir: one warn, block still returns a string (no throw).
 *  L2 - unreadable lesson file: one warn, and the READABLE lessons still make it
 *       into the block (fail-open continues past the bad file).
 *  L3 - warn-once per target: 5 calls against one dead dir emit exactly 1 warn.
 *  L4 - counter counts EVERY occurrence (dedupe must not hide repeats).
 *  L5 - happy path: zero new warns.
 *  L6 - audit contract: the pinned file has ZERO empty catch bodies, parsed
 *       with the shared balanced-brace reader from helpers/silent-catch-common.js
 *       (single owner, same vocabulary as scripts/audit-silent-catch.cjs) —
 *       replacing the hand-rolled literal split that could be defeated by a
 *       reformat and re-seeded the very shape it pinned against.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { catchBodies } from "./helpers/silent-catch-common.js";

const require = createRequire(import.meta.url);
const cpf = require("../../runtime/sdk/context-prompt-family.js");

const FILE_UNDER_TEST = path.resolve(__dirname, "../../runtime/sdk/context-prompt-family.js");

const LESSON_A = "# Settlement ordering lesson\n\n" + "alpha ".repeat(60);
const LESSON_B = "# Auth refresh lesson\n\n" + "beta ".repeat(60);

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

let tmp, dataDir, learnDir, memDir;

function build() {
  return cpf._buildRecentLessonsBlock(dataDir, "settlement ordering");
}

// [hugo debt 2026-11-13] this file's own teardown used to swallow chmod/readdir
// errors with bare empty catches — the exact debt shape it pins against. One
// bounded-log owner now: best-effort perms unwind stays best-effort, it just
// says so. Behaviour unchanged (rmSync force still runs last).
function _unwindPerms(p, mode) {
  try {
    fs.chmodSync(p, mode);
  } catch (e) {
    console.warn("[w1110-1707] cleanup chmod failed:", p, e.message);
  }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cpf-1707-"));
  dataDir = path.join(tmp, "data");
  learnDir = path.join(tmp, "learning");
  memDir = path.join(dataDir, "profile", "memories");
  fs.mkdirSync(learnDir, { recursive: true });
  fs.mkdirSync(memDir, { recursive: true });
  process.env.YOY_DCI_LEARNING_DIR = learnDir;
});

afterEach(() => {
  let names = [];
  try {
    fs.chmodSync(learnDir, 0o755);
    names = fs.readdirSync(learnDir);
  } catch (e) {
    console.warn("[w1110-1707] cleanup readdir failed:", learnDir, e.message);
  }
  for (const f of names) _unwindPerms(path.join(learnDir, f), 0o644);
  delete process.env.YOY_DCI_LEARNING_DIR;
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("w1110 context-prompt lessons-scan trail", () => {
  it("L1: unreadable lessons dir warns once and still returns a string", () => {
    if (isRoot) return; // root bypasses the permission bits
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = cpf.lessonsScanFailures.dir;

    fs.chmodSync(learnDir, 0o000);

    let out;
    expect(() => {
      out = build();
    }).not.toThrow();

    expect(typeof out).toBe("string");
    expect(cpf.lessonsScanFailures.dir).toBe(before + 1);
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain("[context-prompt-family]");
    expect(msg).toContain("lessons dir unavailable");
    expect(msg).toContain("EACCES");
  });

  it("L2: unreadable lesson file warns and readable lessons still surface", () => {
    if (isRoot) return;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = cpf.lessonsScanFailures.file;

    const good = path.join(learnDir, "good-settlement.md");
    const bad = path.join(learnDir, "locked-auth.md");
    fs.writeFileSync(good, LESSON_A);
    fs.writeFileSync(bad, LESSON_B);
    fs.chmodSync(bad, 0o000);

    const out = build();

    expect(cpf.lessonsScanFailures.file).toBe(before + 1);
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain("lessons file unavailable");
    expect(msg).toContain("locked-auth.md");
    // fail-open: the good lesson must NOT be collateral damage
    expect(out).toContain("Settlement ordering lesson");
  });

  it("L3+L4: 5 calls against one dead dir -> 1 warn, counter +5", () => {
    if (isRoot) return;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = cpf.lessonsScanFailures.dir;

    fs.chmodSync(learnDir, 0o000);
    for (let i = 0; i < 5; i++) build();

    expect(warn).toHaveBeenCalledTimes(1); // dedupe holds
    expect(cpf.lessonsScanFailures.dir).toBe(before + 5); // counter does not
  });

  it("L5: happy path emits zero warns", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dirBefore = cpf.lessonsScanFailures.dir;
    const fileBefore = cpf.lessonsScanFailures.file;

    fs.writeFileSync(path.join(learnDir, "a.md"), LESSON_A);
    const out = build();

    expect(warn).not.toHaveBeenCalled();
    expect(cpf.lessonsScanFailures.dir).toBe(dirBefore);
    expect(cpf.lessonsScanFailures.file).toBe(fileBefore);
    expect(out).toContain("Settlement ordering lesson");
  });

  it("L6: no catch site in the pinned file swallows silently any more", () => {
    const src = fs.readFileSync(FILE_UNDER_TEST, "utf8");
    // both lessons-scan sites still route through the warn-once trail
    expect(src).toContain('_warnLessonsScanOnce("dir", dir, e)');
    expect(src).toContain('_warnLessonsScanOnce("file", f.path, e)');
    // zero empty catch bodies anywhere in the file — parsed with the shared
    // balanced-brace reader (single owner), not a hand-copied literal split.
    const empties = catchBodies(src).filter((b) => b.body.trim() === "");
    expect(
      empties.map((b) => b.line),
      "empty catch sites in context-prompt-family.js",
    ).toEqual([]);
  });
});
