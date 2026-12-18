/**
 * Pin test — W1110-1712: DCI Pure "Reset All Memories" must never report success
 * for a wipe that did not happen.
 *
 * Findings pinned here (all were empty catches in src/memory-dci-pure/index.js):
 *
 *   W1  happy path — wipe() still deletes everything and reports incomplete:false
 *       (byte-identical behaviour to before the fix).
 *   W2  knowledge-file unlink fails (EPERM/EBUSY) → the file SURVIVES, so
 *       wipe() must return incomplete:true naming the file. Before: silent
 *       `catch { /* skip *\/ }` → user told "Memory wiped" with data still on disk.
 *   W3  knowledge dir scan fails (EACCES) → incomplete:true. Before: silent
 *       `catch { /* dir missing *\/ }` → an unreadable dir looked like an empty one.
 *   W4  FactIndex reset throws → incomplete:true. Before: silent → recall keeps
 *       answering from facts the user asked us to forget.
 *   W5  ENOENT is SUCCESS, not failure: a missing dir / already-deleted file must
 *       NOT mark the wipe incomplete (otherwise every fresh install reports a
 *       failed wipe — the same trap the whisper 416 lane hit with ENOENT).
 *   W6  resetMemory() — the method the IPC "wipe-memory" handler actually calls —
 *       must clear the summarizer corpus like wipe() does. Before: it skipped
 *       summarizer cache + knowledge dirs, so stale .topic.json cards survived
 *       "Memory wiped" (regression of the 2026-11-06 fix, on the live UI path).
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { DCIPureMemory } = require("../../memory-dci-pure/index.js");

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "dci-wipe-1712-"));
}

// Build an instance whose heavy collaborators are inert stubs, but whose
// knowledge-dir deletion path (_countKnowledgeFiles) runs REAL fs calls on a
// temp dataDir — that path is the thing under test.
function makeMemory(dataDir, overrides = {}) {
  const mem = new DCIPureMemory(dataDir);
  mem._log = { info() {}, warn() {}, debug() {}, error() {} };
  mem._store = { wipe: async () => ({ removed: 0 }), _sessionCounter: 7, ...overrides.store };
  mem._factIndex = { reset() {}, clear() {}, count: () => 0, ...overrides.factIndex };
  mem._summarizer = { _cache: new Map([["stale", {}]]), clearCache() {}, ...overrides.summarizer };
  return mem;
}

function seedKnowledge(dataDir, dir, name, content = "x") {
  const d = path.join(dataDir, "profile", "memories", "dci", dir);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, name), content);
  return path.join(d, name);
}

describe("W1110-1712 — DCI wipe() reports incomplete wipes instead of swallowing", () => {
  let tmp;
  beforeEach(() => {
    tmp = mkTmp();
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("W1: happy path removes seeded files and reports incomplete:false", async () => {
    const f1 = seedKnowledge(tmp, "learning", "a.md");
    const f2 = seedKnowledge(tmp, "long-term", "b.jsonl");
    const mem = makeMemory(tmp, { store: { wipe: async () => ({ removed: 2 }) } });

    const r = await mem.wipe();

    expect(r.incomplete).toBe(false);
    expect(r.failures).toEqual([]);
    expect(r.removed).toBe(4); // 2 store + 2 files
    expect(fs.existsSync(f1)).toBe(false);
    expect(fs.existsSync(f2)).toBe(false);
  });

  it("W2: an unlink that fails leaves the file on disk and marks the wipe incomplete", async () => {
    const kept = seedKnowledge(tmp, "corrections", "survives.md");
    const realUnlink = fs.unlinkSync.bind(fs);
    vi.spyOn(fs, "unlinkSync").mockImplementation((p) => {
      if (String(p).endsWith("survives.md")) {
        const err = new Error("operation not permitted");
        err.code = "EPERM";
        throw err;
      }
      return realUnlink(p);
    });
    const mem = makeMemory(tmp);

    const r = await mem.wipe();

    expect(r.incomplete).toBe(true);
    const f = r.failures.find((x) => x.stage === "knowledge-file-delete");
    expect(f).toBeTruthy();
    expect(f.code).toBe("EPERM");
    expect(f.path).toBe(kept);
    expect(fs.existsSync(kept)).toBe(true); // the honest proof: data survived
    expect(r.removed).toBe(0);
  });

  it("W3: an unreadable knowledge dir is reported, not mistaken for an empty one", async () => {
    seedKnowledge(tmp, "briefings", "x.md");
    const realReaddir = fs.readdirSync.bind(fs);
    vi.spyOn(fs, "readdirSync").mockImplementation((p, o) => {
      if (String(p).endsWith(path.join("dci", "briefings"))) {
        const err = new Error("permission denied");
        err.code = "EACCES";
        throw err;
      }
      return realReaddir(p, o);
    });
    const mem = makeMemory(tmp);

    const r = await mem.wipe();

    expect(r.incomplete).toBe(true);
    const f = r.failures.find((x) => x.stage === "knowledge-dir-scan");
    expect(f).toBeTruthy();
    expect(f.code).toBe("EACCES");
  });

  it("W4: a failed FactIndex reset is fatal to the wipe's success claim", async () => {
    const mem = makeMemory(tmp, {
      factIndex: {
        reset() {
          const err = new Error("index frozen");
          err.code = "EFROZEN";
          throw err;
        },
      },
    });

    const r = await mem.wipe();

    expect(r.incomplete).toBe(true);
    const f = r.failures.find((x) => x.stage === "fact-index-reset");
    expect(f).toBeTruthy();
    expect(f.code).toBe("EFROZEN");
  });

  it("W5: ENOENT means 'already gone' — it must never mark a wipe incomplete", async () => {
    // No knowledge dirs created at all → every dir is missing (ENOENT path).
    const mem = makeMemory(tmp, {
      summarizer: { _corpusDir: path.join(tmp, "does-not-exist"), _cache: new Map(), clearCache() {} },
    });

    const r = await mem.wipe();

    expect(r.incomplete).toBe(false);
    expect(r.failures).toEqual([]);
  });
});

describe("W6 — resetMemory() (the live IPC wipe path) clears summarizer cards", () => {
  let tmp;
  beforeEach(() => {
    tmp = mkTmp();
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("deletes stale .topic.json/.facts.json cards and keeps the {ok} contract", async () => {
    const corpus = path.join(tmp, "corpus");
    fs.mkdirSync(corpus, { recursive: true });
    const card = path.join(corpus, "s1.topic.json");
    const facts = path.join(corpus, "s1.facts.json");
    const keep = path.join(corpus, "s1.notes.txt");
    fs.writeFileSync(card, "{}");
    fs.writeFileSync(facts, "[]");
    fs.writeFileSync(keep, "unrelated");

    let cleared = 0;
    const mem = makeMemory(tmp, {
      summarizer: {
        _corpusDir: corpus,
        _cache: new Map([["s1", {}]]),
        clearCache() {
          cleared++;
        },
      },
    });

    const r = await mem.resetMemory();

    expect(r.ok).toBe(true);
    expect(r.incomplete).toBe(false);
    expect(cleared).toBe(1);
    expect(fs.existsSync(card)).toBe(false); // the regression this fixes
    expect(fs.existsSync(facts)).toBe(false);
    expect(fs.existsSync(keep)).toBe(true); // only memory cards, nothing else
  });

  it("surfaces an incomplete wipe to the caller instead of a bare ok:true", async () => {
    const kept = seedKnowledge(tmp, "learning", "stuck.md");
    const realUnlink = fs.unlinkSync.bind(fs);
    vi.spyOn(fs, "unlinkSync").mockImplementation((p) => {
      if (String(p).endsWith("stuck.md")) {
        const err = new Error("resource busy");
        err.code = "EBUSY";
        throw err;
      }
      return realUnlink(p);
    });
    const mem = makeMemory(tmp);

    const r = await mem.resetMemory();

    expect(r.ok).toBe(true);
    expect(r.incomplete).toBe(true);
    expect(r.failures.some((f) => f.code === "EBUSY")).toBe(true);
    expect(fs.existsSync(kept)).toBe(true);
  });

  it("still returns ok:false when the wipe throws outright", async () => {
    const mem = makeMemory(tmp, {
      store: {
        wipe: async () => {
          throw new Error("store offline");
        },
      },
    });
    // wipe() catches store errors internally; force a hard throw from the
    // delegation seam so the outer contract is still pinned.
    mem.wipe = async () => {
      throw new Error("wipe exploded");
    };

    const r = await mem.resetMemory();

    expect(r.ok).toBe(false);
    expect(r.error).toBe("wipe exploded");
  });
});
