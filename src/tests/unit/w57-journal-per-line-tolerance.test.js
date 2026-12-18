/**
 * W57 — AME journal must survive a torn line.
 *
 * Contract under test:
 *   1. One corrupt line does NOT erase the rest of the audit trail.
 *   2. Corrupt lines are counted (`lastJournalCorruption`), not silently swallowed.
 *   3. Order of surviving entries is preserved.
 *   4. A missing journal still returns [] (fresh mission is not an error).
 *   5. Unreadable/non-object lines are skipped, not pushed as entries.
 *   6. Anti-neutering: a fully valid journal still round-trips byte-identically,
 *      and a non-array/primitive payload never masquerades as a journal entry.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");

let dir;

function mkStore() {
  return new MissionStore({ dir, id: "w57" });
}

function writeJournal(store, lines) {
  fs.writeFileSync(store.journalPath, lines.join("\n") + "\n", "utf-8");
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-w57-"));
});

afterEach(() => {
  rmTmpDir(dir);
});

describe("W57 — mission journal per-line tolerance", () => {
  it("recovers every valid entry when one line is torn", () => {
    const ms = mkStore();
    writeJournal(ms, [
      JSON.stringify({ type: "plan", n: 1 }),
      JSON.stringify({ type: "unit_start", n: 2 }),
      '{"type":"unit_done","trunc', // process killed mid-append
      JSON.stringify({ type: "complete", n: 4 }),
    ]);

    const journal = ms.readJournal();
    expect(journal).toHaveLength(3);
    expect(journal.map((e) => e.type)).toEqual(["plan", "unit_start", "complete"]);
  });

  it("recovers entries AFTER the corrupt line (not just before it)", () => {
    const ms = mkStore();
    writeJournal(ms, ["not json at all", JSON.stringify({ type: "after_1" }), JSON.stringify({ type: "after_2" })]);

    const journal = ms.readJournal();
    expect(journal).toHaveLength(2);
    expect(journal[0].type).toBe("after_1");
    expect(journal[1].type).toBe("after_2");
  });

  it("counts corrupt lines instead of swallowing them", () => {
    const ms = mkStore();
    writeJournal(ms, [JSON.stringify({ type: "ok" }), "{{{broken", "also broken"]);

    expect(ms.readJournal()).toHaveLength(1);
    expect(ms.lastJournalCorruption).toBe(2);
  });

  it("reports zero corruption on a clean journal", () => {
    const ms = mkStore();
    writeJournal(ms, [JSON.stringify({ type: "a" }), JSON.stringify({ type: "b" })]);

    expect(ms.readJournal()).toHaveLength(2);
    expect(ms.lastJournalCorruption).toBe(0);
  });

  it("warns once with the corrupt count (observable, not silent)", () => {
    const ms = mkStore();
    writeJournal(ms, ["{bad"]);
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});

    ms.readJournal();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0][0])).toContain("1 corrupt");
    spy.mockRestore();
  });

  it("returns [] for a missing journal without throwing", () => {
    const ms = mkStore();
    expect(fs.existsSync(ms.journalPath)).toBe(false);
    expect(ms.readJournal()).toEqual([]);
  });

  it("skips valid-JSON primitives that are not journal entries", () => {
    const ms = mkStore();
    writeJournal(ms, ["42", '"a string"', "null", JSON.stringify({ type: "real" })]);

    const journal = ms.readJournal();
    expect(journal).toHaveLength(1);
    expect(journal[0].type).toBe("real");
    expect(ms.lastJournalCorruption).toBe(3);
  });

  it("ignores blank lines without counting them as corruption", () => {
    const ms = mkStore();
    fs.writeFileSync(
      ms.journalPath,
      `${JSON.stringify({ type: "a" })}\n\n\n${JSON.stringify({ type: "b" })}\n\n`,
      "utf-8",
    );

    expect(ms.readJournal()).toHaveLength(2);
    expect(ms.lastJournalCorruption).toBe(0);
  });

  it("ANTI-NEUTER: clean journal round-trips in order with all fields intact", () => {
    const ms = mkStore();
    const originals = [
      { type: "plan", version: 1, units: ["a", "b"] },
      { type: "replan", rationale: "scope cut", after: ["a"] },
    ];
    writeJournal(
      ms,
      originals.map((o) => JSON.stringify(o)),
    );

    expect(ms.readJournal()).toEqual(originals);
  });
});
