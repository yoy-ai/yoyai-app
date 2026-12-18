import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { planVacuum, vacuumTopic, scrub } from "../../../scripts/archive-vacuum.js";

/**
 * archive-vacuum.test.js — the verified hygiene pass.
 *
 * Contract under test:
 *  - residual render markers are scrubbed; hash recomputed for scrubbed twins
 *  - CONSECUTIVE identical runs >= 3 collapse to first+last; pairs are kept;
 *    interleaved repeats are NEVER collapsed
 *  - unchanged lines pass through BYTE-VERBATIM (zero formatting churn)
 *  - torn/unparseable lines are passed through verbatim, never dropped
 *  - coverage verify gates the apply; dry-run writes nothing
 *  - apply swaps atomically and keeps the original forever
 */

let tmp;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arc-vac-"));
});

afterEach(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    process.stderr.write(`[archive-vacuum] tmp cleanup failed: ${String(e && e.message).slice(0, 120)}\n`);
  }
});

const h = (role, ts, text) =>
  JSON.stringify({
    ts,
    role,
    type: null,
    text,
    hash: require("crypto").createHash("sha1").update(`${role}\u0000${ts}\u0000${text}`).digest("hex"),
  });

describe("scrub", () => {
  it("strips ref markers and lead stamps, preserves words", () => {
    expect(scrub("hello \u27e6ref: arc home@123\u27e7")).toBe("hello");
    expect(scrub("\u27e811-27 14:00\u27e9 hello")).toBe("hello");
    expect(scrub("clean text")).toBe("clean text");
  });
});

describe("planVacuum", () => {
  it("passes clean records through byte-verbatim", () => {
    const lines = [h("user", 1, "a"), h("assistant", 2, "b"), h("user", 3, "c")].join("\n") + "\n";
    const p = planVacuum(lines);
    expect(p.outLines).toEqual(lines.slice(0, -1).split("\n"));
    expect(p.scrubbedRecords).toBe(0);
    expect(p.coverage.ok).toBe(true);
  });

  it("scrubs residual markers and recomputes the hash for the scrubbed twin", () => {
    const marked = "hello \u27e6ref: arc home@123\u27e7";
    const lines = [h("user", 1, marked), h("user", 2, "hello")].join("\n") + "\n";
    const p = planVacuum(lines);
    expect(p.scrubbedRecords).toBe(1);
    const first = JSON.parse(p.outLines[0]);
    const second = JSON.parse(p.outLines[1]);
    expect(first.text).toBe("hello");
    // hash must be recomputed over the SCRUBBED text (role \0 ts \0 clean text) —
    // a rehydrated record with the SAME ts and clean text then dedups against it
    const expectedHash = require("crypto")
      .createHash("sha1")
      .update("user\u0000" + String(first.ts) + "\u0000" + "hello")
      .digest("hex");
    expect(first.hash).toBe(expectedHash);
    expect(p.coverage.ok).toBe(true);
  });

  it("collapses only consecutive runs >= 3 to first+last; pairs and interleaved repeats stay", () => {
    const dup = "IVAN-OK";
    const lines =
      [
        h("user", 1, "start"),
        h("assistant", 2, dup),
        h("assistant", 3, dup),
        h("assistant", 4, dup),
        h("assistant", 5, dup),
        h("user", 6, "middle"),
        h("assistant", 7, dup), // interleaved repeat — different run, kept
        h("user", 8, "pair-a"),
        h("user", 9, "pair-a"), // pair — legitimate repeat, kept
      ].join("\n") + "\n";
    const p = planVacuum(lines);
    expect(p.collapsedRuns).toBe(1);
    expect(p.droppedMiddles).toBe(2); // ts 3,4 dropped; ts 2 (first) and 5 (last) kept
    const texts = p.outLines.map((l) => JSON.parse(l).text);
    expect(texts.filter((t) => t === dup)).toHaveLength(3); // first + last of the run + the interleaved one
    expect(texts.filter((t) => t === "pair-a")).toHaveLength(2);
    expect(p.coverage.ok).toBe(true);
  });

  it("passes torn/unparseable lines through verbatim and never drops them", () => {
    const torn = '{"ts":99,"role":"user","text":"half a mes';
    const lines = [h("user", 1, "a"), torn, h("user", 2, "b")].join("\n") + "\n";
    const p = planVacuum(lines);
    expect(p.unparseable).toBe(1);
    expect(p.outLines).toContain(torn);
    expect(p.outLines.length).toBe(3);
    expect(p.coverage.ok).toBe(true);
  });
});

describe("vacuumTopic (filesystem)", () => {
  const dup = "QA-OK";
  // i 2..6 are a consecutive same-(role,text) run of 5 (first+last kept, 3 middles dropped)
  const mk = (n) =>
    Array.from({ length: n }, (_, i) => h("user", 1000 + i, i >= 2 && i <= 6 ? dup : "words " + i)).join("\n") + "\n";

  it("dry-run writes nothing and reports the plan", () => {
    fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "home", "archive.jsonl"), mk(9), "utf8");
    const before = fs.readFileSync(path.join(tmp, "home", "archive.jsonl"), "utf8");

    const r = vacuumTopic(tmp, "home", { write: false });
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.records).toBe(9);
    expect(fs.readFileSync(path.join(tmp, "home", "archive.jsonl"), "utf8")).toBe(before);
    expect(fs.readdirSync(path.join(tmp, "home"))).toEqual(["archive.jsonl"]);
  });

  it("apply swaps atomically, keeps the original forever, coverage green", () => {
    fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
    const original = mk(9);
    fs.writeFileSync(path.join(tmp, "home", "archive.jsonl"), original, "utf8");

    const r = vacuumTopic(tmp, "home", { write: true, quietMs: 0 });
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(false);
    expect(r.saving).toBeGreaterThan(0);
    expect(r.coverage.ok).toBe(true);

    const now = fs.readFileSync(path.join(tmp, "home", "archive.jsonl"), "utf8");
    expect(Buffer.byteLength(now)).toBeLessThan(Buffer.byteLength(original));
    // every distinct original text survives
    const nowTexts = new Set(
      now
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l).text),
    );
    for (const t of new Set(
      original
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l).text),
    )) {
      expect(nowTexts.has(t)).toBe(true);
    }
    // original preserved
    const files = fs.readdirSync(path.join(tmp, "home"));
    expect(files.some((f) => f.startsWith("archive.jsonl.pre-vacuum-"))).toBe(true);
    expect(
      fs.readFileSync(
        path.join(
          tmp,
          "home",
          files.find((f) => f.startsWith("archive.jsonl.pre-vacuum-")),
        ),
        "utf8",
      ),
    ).toBe(original);
    expect(fs.readdirSync(path.join(tmp, "home")).includes("archive.vacuumed.jsonl")).toBe(false); // swapped away
  });
});
