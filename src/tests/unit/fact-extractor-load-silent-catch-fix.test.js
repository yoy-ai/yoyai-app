/**
 * Pin test — fact-extractor load() silent-catch fix (2026-11-09, Bible §5).
 *
 * WHY (audited 2026-11-09): FactIndex.load() had a per-file EMPTY catch —
 * one corrupt .facts.json silently vanished ALL its facts (user memory
 * thinned with zero signal, the exact data-integrity bomb class flagged in
 * the silent-catch sweep; convention: summarizer bb33af9a9,
 * store-sessions e339a6310, tools.js DF-probe 64ca4cae1).
 *
 * This test pins:
 *   1. Corrupt file: its facts are absent BUT the good file's facts still
 *      load (fail-open) AND exactly ONE warn names the failure.
 *   2. Happy path: zero warns (no noise).
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { FactIndex } = require("../../memory-dci-pure/fact-extractor");

function makeIndex(dir) {
  const fi = new FactIndex(dir);
  // constructor maps _corpusDir via getPath("dciCorpus", dir) — override to
  // the temp corpus directly (same convention as store-sessions test).
  fi._corpusDir = dir;
  const warns = [];
  fi._log = { warn: (msg) => warns.push(String(msg)), info: () => {} };
  return { fi, warns };
}

function makeCorpus() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fact-load-silent-"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

describe("fact-extractor load() silent-catch answers", () => {
  it("corrupt .facts.json skipped + warned ONCE; good file's facts still load (fail-open)", async () => {
    const dir = makeCorpus();
    // healthy file — 2 facts
    fs.writeFileSync(
      path.join(dir, "2026-11-01.facts.json"),
      JSON.stringify({
        sessionDate: "2026-11-01",
        facts: [
          { subject: "Nate", predicate: "has", object: "a dog named Max", category: "pets", date: "2026-11-01" },
          { subject: "Nate", predicate: "likes", object: "espresso", category: "food", date: "2026-11-01" },
        ],
      }),
    );
    // corrupt file — unparseable JSON; its 1 fact must NOT kill the load
    fs.writeFileSync(path.join(dir, "2026-11-02.facts.json"), "{ totally not json");

    const { fi, warns } = makeIndex(dir);
    await fi.load();

    // fail-open: good file's facts survived
    const all = fi._facts.map((f) => f.subject);
    expect(all).toContain("Nate");
    expect(fi._facts.length).toBe(2);
    expect(fi._loaded).toBe(true);

    // exactly ONE warn naming the corrupt file
    expect(warns.length).toBe(1);
    expect(warns[0]).toMatch(/1 corrupt\/unreadable \.facts\.json/);
    expect(warns[0]).toMatch(/2026-11-02\.facts\.json/);
  });

  it("happy path: zero warns (no noise)", async () => {
    const dir = makeCorpus();
    fs.writeFileSync(
      path.join(dir, "2026-11-03.facts.json"),
      JSON.stringify({
        sessionDate: "2026-11-03",
        facts: [
          {
            subject: "Joanna",
            predicate: "submitted",
            object: "her screenplay",
            category: "work_project",
            date: "2026-11-03",
          },
        ],
      }),
    );
    const { fi, warns } = makeIndex(dir);
    await fi.load();
    expect(fi._facts.length).toBe(1);
    expect(fi._loaded).toBe(true);
    expect(warns.length).toBe(0);
  });
});
