/**
 * [LaneB 2026-11-09 b23] Pin — history-projection readArchive silent-catch fixes (Bible §5).
 *
 * Two fixes pinned (both were zero-signal fail-opens, memory-integrity blind spot):
 *   A. outer :178 readFileSync failure — swallowed into `[]`, agent quietly
 *      "forgot" its whole archive. Now: counter + warn-once; [] return pinned.
 *   B. inner per-line JSON.parse failure — corrupt line silently skipped
 *      (the audit-flagged SILENT site). Now: counter + warn-once; skip pinned.
 *
 * Fail-open semantics NEVER change (a bad archive must never break a turn).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { freshHistoryProjection as freshRequire } from "../helpers/history-projection-fresh.js";

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "laneb-hp-"));
}

function makeDirArchive(topic) {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, topic, "archive.jsonl"), { recursive: true });
  return root;
}

describe("laneB b23: history-projection readArchive silent-catch", () => {
  let warns;
  let origWarn;

  beforeEach(() => {
    warns = 0;
    origWarn = console.warn;
    console.warn = (...a) => {
      if (String(a[0] || "").includes("[history-projection]")) warns += 1;
    };
  });

  afterEach(() => {
    console.warn = origWarn;
  });

  it("A: fail-open pinned — unreadable archive (EISDIR) still returns [], never throws, counted", () => {
    const hp = freshRequire();
    const root = makeDirArchive("t1");
    expect(hp.readArchive(root, "t1")).toEqual([]); // exists() passes, readFileSync throws
    expect(hp.__laneBArchiveReadFailures()).toBe(1);
    expect(warns).toBe(1);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("A: warn single-flight — 2nd failure counted, not warned", () => {
    const hp = freshRequire();
    const root = makeDirArchive("t2");
    hp.readArchive(root, "t2");
    hp.readArchive(root, "t2");
    expect(hp.__laneBArchiveReadFailures()).toBe(2);
    expect(warns).toBe(1);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("B: corrupt line — skipped (fail-open) + counted + warn-once; healthy lines survive", () => {
    const hp = freshRequire();
    const root = tmpRoot();
    const dir = path.join(root, "t3");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "archive.jsonl"),
      JSON.stringify({ ts: 1000, role: "user", content: "hi" }) +
        "\n" +
        "NOT-JSON-CORRUPT-A\n" +
        "NOT-JSON-CORRUPT-B\n" +
        JSON.stringify({ ts: 2000, role: "assistant", content: "yo" }) +
        "\n",
      "utf8",
    );
    const rows = hp.readArchive(root, "t3");
    expect(rows).toHaveLength(2); // skip pinned — one bad line never kills the rest
    expect(rows[0].ts).toBe(1000);
    expect(rows[1].ts).toBe(2000);
    expect(hp.__laneBArchiveCorruptLines()).toBe(2); // every corrupt line counted
    expect(warns).toBe(1); // single-flight
    expect(hp.__laneBArchiveReadFailures()).toBe(0); // read itself succeeded
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("happy path: healthy archive — zero warn, zero counters (no visibility tax)", () => {
    const hp = freshRequire();
    const root = tmpRoot();
    const dir = path.join(root, "t4");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "archive.jsonl"),
      JSON.stringify({ ts: 1000, role: "user", content: "hi" }) + "\n",
      "utf8",
    );
    expect(hp.readArchive(root, "t4")).toHaveLength(1);
    expect(warns).toBe(0);
    expect(hp.__laneBArchiveReadFailures()).toBe(0);
    expect(hp.__laneBArchiveCorruptLines()).toBe(0);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
