import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const hp = require("../../runtime/sdk/history-projection");

/**
 * [2026-11-22 launch] The archive must store the words, never the lens.
 *
 * Measured on the deployed build: GraceRoy home archive held 82,801
 * `⟦ref: arc …⟧` markers (2.4MB) and HugoDay 78,434 (3.4MB), because a
 * rehydrated record (which carries the anchor inline) is re-archived next turn
 * with another anchor appended — the count compounds every turn. The local
 * model had also started copying the marker into its own answers.
 */
describe("archive annotation scrubbing (2026-11-22)", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "hp-scrub-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.YOY_HISTORY_PROJECTION;
  });

  it("strips ref anchors and leading stamps from stored text", () => {
    const res = hp.appendToArchive(dir, "t1", [
      { role: "assistant", timestamp: 1000, text: "⟨11-22 17:39⟩ MAY-OK2 ⟦ref: arc home@1795329591913⟧" },
    ]);
    expect(res.appended).toBe(1);
    const rows = hp.readArchive(dir, "t1");
    expect(rows[0].text).toBe("MAY-OK2");
  });

  it("strips every stacked anchor, not just the last one", () => {
    hp.appendToArchive(dir, "t2", [
      {
        role: "assistant",
        timestamp: 1100,
        text: "answer ⟦ref: arc home@1⟧ ⟦ref: arc home@2⟧ ⟦ref: arc home@3⟧",
      },
    ]);
    expect(hp.readArchive(dir, "t2")[0].text).toBe("answer");
  });

  it("dedupes a re-archived record that differs only by its anchor", () => {
    const first = hp.appendToArchive(dir, "t3", [{ role: "user", timestamp: 1200, text: "same words" }]);
    const second = hp.appendToArchive(dir, "t3", [
      { role: "user", timestamp: 1200, text: "same words ⟦ref: arc home@1200⟧" },
    ]);
    expect(first.appended).toBe(1);
    expect(second.appended).toBe(0);
    expect(second.skipped).toBe(1);
    expect(hp.readArchive(dir, "t3")).toHaveLength(1);
  });

  it("leaves ordinary prose and inline brackets untouched", () => {
    const text = "See [note] and ⟦unrelated⟧ and 2 ⟦ 3 for details.";
    hp.appendToArchive(dir, "t4", [{ role: "user", timestamp: 1300, text }]);
    expect(hp.readArchive(dir, "t4")[0].text).toBe(text);
  });
});
