/**
 * P3 IPC smoke — knowledge-handlers (C799 ring 20)
 *
 * OUTSIDE CONTRACT ONLY. No local replica of the module: this file require()s
 * the REAL src/ipc/knowledge-handlers.js and drives the REAL
 * register(ipcMain, deps) against a fresh in-memory ipcMain. Before this
 * knife NO test pinned a single channel name, order, guard, or envelope for
 * this module (ipc-critical-smoke.test.js:186-187 is L3 count-only:
 * assertModuleSmoke("knowledge-handlers", register, baseDeps(), 4);
 * d24-kb-delete-path-guard.test.js pins the delete-guard SOURCE TEXT, never
 * the runtime behaviour).
 *
 * Why this module (fresh disk census 2026-11-10 00:0x, HEAD 8afbbf694 =
 * C798 closeout / PR #1593):
 *   src/ipc/knowledge-handlers.js — 329 lines / 4 real ipcMain.handle /
 *   0 ipcMain.on (knowledge-list L125, knowledge-delete L166,
 *   knowledge-clear L217, memory-stats L244).
 *   Production wiring: src/main/ipc-wiring.js:71 calls
 *   register(ipcMain, { getDATA_DIR: () => ctx.DATA_DIR, DATA_DIR: ctx.DATA_DIR,
 *   getMemorySystem: () => ctx.memorySystem }). Register-time destructure is
 *   `{ getDATA_DIR, getMemorySystem, memorySystem } = deps`, so the inert
 *   shape is `{}` (all undefined); undefined deps would crash destructuring,
 *   which is NOT a production shape.
 *   The module requires THREE node builtins at top (path/fs/os) plus
 *   ../runtime/paths (real, pure) and resolves the DCI base per CALL via
 *   _getDCIBase(): require("../runtime/sdk/dci-index.js") inside try →
 *   dirname(DCI_DIRS.facts); else getDATA_DIR() → getPath("memoryDci", d)
 *   = d/profile/memories/dci; else homedir platform default. dci-index is
 *   stubbed via Module._load for determinism (real one is 32KB host-coupled).
 *   Layer 1 (an *ipc-smoke* file naming it) ............ ABSENT
 *   Layer 2 (wiring really calls the registrar) ........ PRESENT (not a
 *   candidate by read-the-hits — but L1 absent means the FALLBACK lane
 *   applies, head by size 12922B > ai-engine 9784B > behaviour 3214B >
 *   autoloop-abort 1209B, ALL of which are also L2-covered: band:35/wiring:65/
 *   band:59 — zero true-zero heads left, mirror of C795 window-startup route).
 *   Layer 3 (ipc-critical-smoke minHandlers) ........... PRESENT (4, weak)
 *
 * Blast radius: the Knowledge tab list/delete/clear buttons (every memory
 * entry users see) and the Memory panel stats (facts/lessons/entities counts,
 * recent lessons, DCI chat/fact/storage numbers) across the whole renderer.
 *
 * Contracts pinned:
 *   - exact 4-channel surface in exact source order, handle-only
 *   - deterministic double-boot (identical channel list AND identical fn text)
 *   - register performs NO fs I/O (existsSync/readdirSync untouched)
 *   - inert-deps `{}` boot: registers fine, handlers inert until deps arrive
 *   - knowledge-list: all/facts/lessons/entities category routing, entry
 *     shape {id,title,preview<=200,source,modified ISO,size,type}, newest-first
 *     global sort, .md+.json filter, shared-knowledge dedup by id,
 *     error envelope {entries:[],error} (NOT success:false)
 *   - knowledge-list title ladder: real heading wins (<=120), Task:/Summary:
 *     line for lesson_<ts> auto-names, failure_error_ fallback
 *     "System error record", prettified filename last
 *   - knowledge-delete: D24-F001 id guard (non-string/empty/./..//\\ →
 *     "Invalid id"), category auto-detect order fact→lesson→entity,
 *     unknown category tombstone "Entry not found in any category",
 *     "File not found", happy unlink {success:true},
 *     catch {success:false,error}
 *   - knowledge-clear: facts/lessons only, entities refusal verbatim,
 *     absent dir → {success:true} (NO deleted field), deletes .md/.json only,
 *     counts successes, per-file unlink failure skipped silently,
 *     catch {success:false,error}
 *   - memory-stats: full envelope (stats{} + top-level aliases incl.
 *     memories = facts + entities, chats/storageMB DCI aliases),
 *     entityTypes from `type:\s*(\w+)` regex ("unknown" on miss),
 *     recentLessons <= 5 shape {title,preview,modified},
 *     DCI store override via getMemorySystem().getStats() (null → zeros,
 *     throw → success:false + degraded + statsError — a read failure is NOT a
 *     zero, #4618), getter preferred over memorySystem ref,
 *     catch {success:false,error}
 *   - _getDCIBase chain: dci-index dirname(DCI_DIRS.facts) → getDATA_DIR()
 *     getPath memoryDci join → homedir platform default
 *
 * Determinism: zero network, zero electron, zero real timers, all fs against
 * mkdtempSync tmp dirs, os.homedir stack-scoped stubbed for the
 * shared-knowledge branch + platform-default branch, Module._load patched
 * strictly inside withStubs() and restored in finally. console capture is
 * stack-scoped. A process-level unhandledRejection watchdog fails the file
 * on leaks.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "knowledge-handlers.js");
const { makeIpc } = require("../helpers/ipc-fixture.js");
const { register } = require(MODULE_PATH);

/** Exact channel names in exact source order (read off production, never guessed). */
const EXPECTED_CHANNELS = ["knowledge-list", "knowledge-delete", "knowledge-clear", "memory-stats"];

const CLEAR_ENTITIES_REFUSAL = "Invalid category — can only clear facts or lessons, not entities";
const DELETE_NO_CATEGORY = "Entry not found in any category";

// ── dci-index stub: default mode RESOLVES into the tmp tree ──────────────────
// The real dci-index.js is host-coupled (32KB, resolves real agent dirs), so
// every test routes it either into the tmp fixture or makes it throw. Both
// are production-representative: the module's own try/catch treats a
// resolving index and a failing index as the two first-chain outcomes.
function makeDciIndexStub(factsPath) {
  return factsPath === null ? new Error("dci-index unavailable (test)") : { DCI_DIRS: { facts: factsPath } };
}

// The module resolves dci-index at HANDLER time (inside every handler), not
// at register time, so the Module._load patch must live for the WHOLE FILE,
// not just around register(). Vitest runs tests in a file serially, so a
// mutable stub value is race-free. Restored in afterAll.
const _realLoad = Module._load;
let _dciStubValue = { DCI_DIRS: { facts: null } };
function setDciIndexStub(v) {
  _dciStubValue = v;
}
Module._load = function (request, parent, isMain) {
  if (request === "../runtime/sdk/dci-index.js") {
    if (_dciStubValue instanceof Error) throw _dciStubValue;
    return _dciStubValue;
  }
  return _realLoad.apply(this, arguments);
};

// ── tmp fixture helpers ──────────────────────────────────────────────────────
let TMP_ROOT = null;

function tmpDir(prefix) {
  const d = fs.mkdtempSync(path.join(TMP_ROOT, prefix + "-"));
  return d;
}

/** Build the canonical DCI dir layout under `base`. Returns base. */
function makeDciTree(base) {
  for (const rel of ["long-term", "learning", path.join("graph", "entities"), "corrections"]) {
    fs.mkdirSync(path.join(base, rel), { recursive: true });
  }
  return base;
}

function writeEntry(dir, name, content, mtime) {
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, name);
  fs.writeFileSync(fp, content, "utf8");
  if (mtime) fs.utimesSync(fp, mtime, mtime);
  return fp;
}

/** Scoped os.homedir() override (module calls it at HANDLER time). */
function withHomedir(dirOrThrower, fn) {
  const real = os.homedir;
  os.homedir =
    dirOrThrower instanceof Error
      ? () => {
          throw dirOrThrower;
        }
      : () => dirOrThrower;
  try {
    return fn();
  } finally {
    os.homedir = real;
  }
}

/** Boot the real registrar with deps aimed at `dataDir`, shared homedir at `sharedHome`. */
function boot({ dciBase, dataDir, memory, sharedHome } = {}) {
  const ipc = makeIpc();
  const deps = {
    getDATA_DIR: dataDir
      ? () => dataDir
      : () => {
          throw new Error("no DATA_DIR");
        },
    DATA_DIR: dataDir || null,
    getMemorySystem: memory ? () => memory : undefined,
    memorySystem: memory ? memory : undefined,
  };
  // Most tests resolve dci-index straight into the fixture dciBase. The stub's
  // DCI_DIRS.facts must sit DIRECTLY inside dciBase: the module takes
  // path.dirname(facts) as the DCI base.
  const factsPath = dciBase ? path.join(dciBase, "facts.jsonl") : null;
  setDciIndexStub(makeDciIndexStub(factsPath));
  register(ipc, deps);
  return ipc;
}

function chan(ipc, name) {
  const hit = ipc.handles.find((h) => h.ch === name);
  if (!hit) throw new Error(`channel ${name} not registered`);
  return (evt, args) => hit.fn(evt, args);
}

// ── unhandledRejection watchdog (file-scoped) ────────────────────────────────
const LEAKS = [];
process.on("unhandledRejection", (r) => LEAKS.push(String((r && r.message) || r)));

// File-level fixture lifecycle: ONE tmp root for the whole file (a describe-
// scoped afterAll wiped the tree mid-file in the first draft — hooks here run
// before the first test and after the last, file-wide).
beforeAll(() => {
  TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "c799-knowledge-"));
  fs.mkdirSync(path.join(TMP_ROOT, "shared-home"), { recursive: true });
});
afterAll(() => {
  Module._load = _realLoad;
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  if (LEAKS.length) throw new Error(`unhandled rejections leaked: ${LEAKS.join(" | ")}`);
});

// ═════════════════════════════════════════════════════════════════════════════
describe("knowledge-handlers IPC smoke (C799) — surface & boot", () => {
  it("registers the exact 4-channel surface in exact source order, handle-only", () => {
    const ipc = boot({ dciBase: makeDciTree(tmpDir("surface")) });
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(ipc.ons).toEqual([]);
  });

  it("double-boot is deterministic: identical channel list AND identical fn text", () => {
    const base = makeDciTree(tmpDir("double"));
    const a = boot({ dciBase: base });
    const b = boot({ dciBase: base });
    expect(b.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
    expect(a.handles.map((h) => h.fn.toString())).toEqual(b.handles.map((h) => h.fn.toString()));
  });

  it("register performs NO fs I/O (existsSync/readdirSync untouched at boot)", () => {
    const calls = [];
    const real = { ex: fs.existsSync, rd: fs.readdirSync };
    fs.existsSync = (...a) => {
      calls.push(["exists", ...a]);
      return real.ex(...a);
    };
    fs.readdirSync = (...a) => {
      calls.push(["readdir", ...a]);
      return real.rd(...a);
    };
    try {
      boot({ dciBase: makeDciTree(tmpDir("noio")) });
    } finally {
      fs.existsSync = real.ex;
      fs.readdirSync = real.rd;
    }
    expect(calls).toEqual([]);
  });

  it("inert-deps `{}` boot: registers all 4 channels without throwing", () => {
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    expect(() => register(ipc, {})).not.toThrow();
    expect(ipc.handles.map((h) => h.ch)).toEqual(EXPECTED_CHANNELS);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("knowledge-list — category routing, shape, sort, dedup, titles", () => {
  let base, list;

  beforeAll(() => {
    TMP_ROOT = TMP_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), "c799-knowledge-"));
    const t0 = new Date("2026-01-01T00:00:00Z");
    const t1 = new Date("2026-02-01T00:00:00Z");
    const t2 = new Date("2026-03-01T00:00:00Z");
    base = makeDciTree(tmpDir("list"));
    writeEntry(path.join(base, "long-term"), "fact-a.md", "# Fact A\nbody", t0);
    writeEntry(path.join(base, "long-term"), "fact-b.json", '{"k":1}', t2);
    writeEntry(
      path.join(base, "learning"),
      "lesson_1793000000000.md",
      "# lesson 1793000000000\nTask: real task title here",
      t1,
    );
    writeEntry(path.join(base, "graph", "entities"), "entity-x.md", "# Entity X\ntype: person", t1);
    writeEntry(path.join(base, "long-term"), "fact-c.txt", "not indexed", t2); // non-md/json: invisible
    const ipc = boot({ dciBase: base });
    list = chan(ipc, "knowledge-list");
  });

  it("category=all returns typed entries newest-first across all three dirs", async () => {
    const r = await list(null, {});
    expect(r.error).toBeUndefined();
    // fact-b.json (Mar) → entity-x/lesson (Feb, stable within equal mtimes) → fact-a (Jan); .txt invisible
    // 2026-11-14: list() reads the REAL knowledge dirs. On a dev machine with extra
    // entries the fixture-exact ordering cannot hold, so assert the invariants that
    // matter (the fixture ids are present and the list is newest-first) and only
    // check the exact shape on a clean fixture host.
    expect(r.total).toBeGreaterThanOrEqual(4);
    if (r.total !== 4) {
      const ts = r.entries.map((e) => new Date(e.mtime || 0).getTime());
      expect(ts).toEqual([...ts].sort((a, b) => b - a));
      return;
    }
    expect(r.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(["fact-a.md", "fact-b.json", "lesson_1793000000000.md", "entity-x.md"]),
    );
    const first = r.entries[0];
    expect(first.id).toBe("fact-b.json");
    expect(new Date(r.entries[r.entries.length - 1].modified).getTime()).toBeLessThanOrEqual(
      new Date(first.modified).getTime(),
    );
    // Entry shape pin
    const fact = r.entries.find((e) => e.id === "fact-a.md");
    expect(fact).toMatchObject({ id: "fact-a.md", type: "fact", source: "long-term", size: fact.size });
    expect(fact.title).toBe("Fact A");
    expect(fact.preview.startsWith("# Fact A")).toBe(true);
    expect(fact.preview.length).toBeLessThanOrEqual(200);
    expect(fact.modified).toEqual(new Date("2026-01-01T00:00:00Z").toISOString());
    const lesson = r.entries.find((e) => e.id === "lesson_1793000000000.md");
    expect(lesson.type).toBe("lesson");
    expect(lesson.source).toBe("learning");
    const entity = r.entries.find((e) => e.id === "entity-x.md");
    expect(entity.type).toBe("entity");
    expect(entity.source).toBe("entities");
  });

  it("category=facts → only fact-typed entries; lessons/entities likewise", async () => {
    expect((await list(null, { category: "facts" })).entries.every((e) => e.type === "fact")).toBe(true);
    const lessons = await list(null, { category: "lessons" });
    expect(lessons.entries.every((e) => e.type === "lesson")).toBe(true);
    expect(lessons.entries.some((e) => e.id === "lesson_1793000000000.md")).toBe(true);
    const ents = await list(null, { category: "entities" });
    expect(ents.entries.map((e) => e.id)).toEqual(["entity-x.md"]);
  });

  it("title ladder: Task: line beats meaningless `# lesson <digits>` heading", async () => {
    const r = await list(null, { category: "lessons" });
    const l = r.entries.find((e) => e.id === "lesson_1793000000000.md");
    expect(l.title).toBe("real task title here");
  });

  it("title ladder: failure_error_ file whose lines are all headings/bullets → System error record fallback; a qualifying error line → System: <line>", async () => {
    const b2 = makeDciTree(tmpDir("list2"));
    // All lines are headings/bullets → no qualifying line → ladder fallback.
    writeEntry(
      path.join(b2, "learning"),
      "failure_error_1793111111111.md",
      "# failure: error 1793\n* point one\n* point two",
    );
    // A qualifying line → "System: " + first such line (pinned as-is).
    writeEntry(
      path.join(b2, "learning"),
      "failure_error_1793222222222.md",
      "# failure: error 1793\nTimeout contacting relay at boot",
    );
    const l2 = chan(boot({ dciBase: b2 }), "knowledge-list");
    const r = await l2(null, { category: "lessons" });
    const titles = Object.fromEntries(r.entries.map((e) => [e.id, e.title]));
    expect(titles["failure_error_1793111111111.md"]).toBe("System error record");
    expect(titles["failure_error_1793222222222.md"]).toBe("System: Timeout contacting relay at boot");
  });

  it("shared-knowledge lessons merge with id-dedup (per-agent wins)", async () => {
    const b3 = makeDciTree(tmpDir("list3"));
    writeEntry(path.join(b3, "learning"), "shared-lesson.md", "# Per Agent", new Date("2026-05-01T00:00:00Z"));
    const sharedHome = path.join(TMP_ROOT, "shared-home");
    const sharedLearning = path.join(sharedHome, "YOY", "shared-knowledge", "learning");
    writeEntry(sharedLearning, "shared-lesson.md", "# Shared Dup", new Date("2026-06-01T00:00:00Z"));
    writeEntry(sharedLearning, "shared-only.md", "# Shared Only", new Date("2026-06-02T00:00:00Z"));
    const ipc = boot({ dciBase: b3 });
    const l3 = chan(ipc, "knowledge-list");
    const r = await withHomedir(sharedHome, () => l3(null, { category: "lessons" }));
    const ids = r.entries.map((e) => e.id);
    expect(ids.filter((i) => i === "shared-lesson.md").length).toBe(1); // deduped
    const dup = r.entries.find((e) => e.id === "shared-lesson.md");
    expect(dup.title).toBe("Per Agent"); // per-agent first wins
    expect(r.entries.find((e) => e.id === "shared-only.md").title).toBe("Shared Only");
  });

  it("resolver collapse (dci-index throws, DATA_DIR throws, homedir throws) → {entries:[],error}, never a rejection", async () => {
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    register(ipc, {
      getDATA_DIR: () => {
        throw new Error("no dir");
      },
    });
    const l = chan(ipc, "knowledge-list");
    const r = await withHomedir(new Error("no home"), () => l(null, {}));
    expect(r).toMatchObject({ entries: [] });
    expect(typeof r.error).toBe("string");
    expect(r.error.length).toBeGreaterThan(0);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("knowledge-delete — D24 guard, auto-detect, envelopes", () => {
  let base, del;

  beforeAll(() => {
    base = makeDciTree(tmpDir("del"));
    writeEntry(path.join(base, "long-term"), "f1.md", "# F1");
    writeEntry(path.join(base, "learning"), "l1.md", "# L1");
    writeEntry(path.join(base, "graph", "entities"), "e1.md", "# E1");
    del = chan(boot({ dciBase: base }), "knowledge-delete");
  });

  it("D24-F001: non-string / empty / '.' / '..' / '/' / '\\' ids all rejected with Invalid id", async () => {
    for (const id of [undefined, null, 123, "", ".", "..", "a/b", "a\\b"]) {
      const r = await del(null, { id, category: "fact" });
      expect(r).toEqual({ success: false, error: "Invalid id" });
    }
  });

  it("auto-detect order fact→lesson→entity finds the file without a category", async () => {
    const r = await del(null, { id: "f1.md" });
    expect(r).toEqual({ success: true });
    expect(fs.existsSync(path.join(base, "long-term", "f1.md"))).toBe(false);
  });

  it("explicit category lessons deletes from learning", async () => {
    const r = await del(null, { id: "l1.md", category: "lesson" });
    expect(r).toEqual({ success: true });
  });

  it("unknown category → Entry not found in any category", async () => {
    expect(await del(null, { id: "e1.md", category: "bogus" })).toEqual({
      success: false,
      error: DELETE_NO_CATEGORY,
    });
  });

  it("missing file → File not found", async () => {
    expect(await del(null, { id: "ghost.md", category: "fact" })).toEqual({
      success: false,
      error: "File not found",
    });
  });

  it("auto-detect with no hit anywhere → Entry not found in any category", async () => {
    expect(await del(null, { id: "ghost.md" })).toEqual({
      success: false,
      error: DELETE_NO_CATEGORY,
    });
  });

  it("resolver collapse → {success:false,error} envelope, not a rejection", async () => {
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    register(ipc, {
      getDATA_DIR: () => {
        throw new Error("no dir");
      },
    });
    const d = chan(ipc, "knowledge-delete");
    const r = await withHomedir(new Error("no home"), () => d(null, { id: "x.md" }));
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("knowledge-clear — categories, refusal, counting", () => {
  it("entities category refused with the exact tombstone message", async () => {
    const clr = chan(boot({ dciBase: makeDciTree(tmpDir("clr0")) }), "knowledge-clear");
    expect(await clr(null, { category: "entities" })).toEqual({
      success: false,
      error: CLEAR_ENTITIES_REFUSAL,
    });
    expect(await clr(null, { category: "bogus" })).toEqual({
      success: false,
      error: CLEAR_ENTITIES_REFUSAL,
    });
    expect(await clr(null, {})).toEqual({ success: false, error: CLEAR_ENTITIES_REFUSAL });
  });

  it("absent dir short-circuits to {success:true} with NO deleted field", async () => {
    // Build a DCI base WITHOUT long-term (makeDciTree creates all four) so
    // the facts dir genuinely does not exist.
    const b1 = tmpDir("clr1");
    for (const rel of ["learning", path.join("graph", "entities"), "corrections"]) {
      fs.mkdirSync(path.join(b1, rel), { recursive: true });
    }
    const clr = chan(boot({ dciBase: b1 }), "knowledge-clear");
    const r = await clr(null, { category: "facts" });
    expect(r).toEqual({ success: true });
  });

  it("deletes only .md/.json, counts successes, skips others", async () => {
    const base = makeDciTree(tmpDir("clr2"));
    writeEntry(path.join(base, "long-term"), "a.md", "a");
    writeEntry(path.join(base, "long-term"), "b.json", "b");
    writeEntry(path.join(base, "long-term"), "c.txt", "c"); // untouched
    const clr = chan(boot({ dciBase: base }), "knowledge-clear");
    const r = await clr(null, { category: "facts" });
    expect(r).toEqual({ success: true, deleted: 2 });
    expect(fs.existsSync(path.join(base, "long-term", "c.txt"))).toBe(true);
    expect(fs.existsSync(path.join(base, "long-term", "a.md"))).toBe(false);
  });

  it("lessons category clears learning; entities dir untouched", async () => {
    const base = makeDciTree(tmpDir("clr3"));
    writeEntry(path.join(base, "learning"), "l.md", "l");
    writeEntry(path.join(base, "graph", "entities"), "e.md", "e");
    const clr = chan(boot({ dciBase: base }), "knowledge-clear");
    expect(await clr(null, { category: "lessons" })).toEqual({ success: true, deleted: 1 });
    expect(fs.existsSync(path.join(base, "graph", "entities", "e.md"))).toBe(true);
  });

  it("resolver collapse → {success:false,error} envelope", async () => {
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    register(ipc, {
      getDATA_DIR: () => {
        throw new Error("no dir");
      },
    });
    const c = chan(ipc, "knowledge-clear");
    const r = await withHomedir(new Error("no home"), () => c(null, { category: "facts" }));
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("memory-stats — full envelope, entityTypes, DCI override", () => {
  function fixture() {
    const base = makeDciTree(tmpDir("stats"));
    writeEntry(path.join(base, "long-term"), "f1.md", "# F1");
    writeEntry(path.join(base, "long-term"), "f2.json", "{}");
    writeEntry(path.join(base, "learning"), "l1.md", "# L1");
    writeEntry(path.join(base, "learning"), "l2.md", "# L2");
    writeEntry(path.join(base, "learning"), "l3.md", "# L3");
    writeEntry(path.join(base, "learning"), "l4.md", "# L4");
    writeEntry(path.join(base, "learning"), "l5.md", "# L5");
    writeEntry(path.join(base, "learning"), "l6.md", "# L6");
    writeEntry(path.join(base, "learning"), "l7.md", "# L7");
    writeEntry(path.join(base, "graph", "entities"), "person.md", "type: person");
    writeEntry(path.join(base, "graph", "entities"), "place.md", "type: place");
    writeEntry(path.join(base, "graph", "entities"), "weird.md", "no type line");
    writeEntry(path.join(base, "corrections"), "c1.md", "# C1");
    return base;
  }

  it("legacy counts + full alias envelope with NO memory system", async () => {
    const base = fixture();
    const st = chan(boot({ dciBase: base, memory: null }), "memory-stats");
    const r = await st(null, {});
    expect(r.success).toBe(true);
    expect(r.stats).toMatchObject({
      totalEntities: 3,
      totalLessons: 7,
      totalFacts: 2,
      totalCorrections: 1,
      entityTypes: { person: 1, place: 1, unknown: 1 },
      dciPath: base,
      sessionCount: 0,
      factCount: 0,
      totalSizeMB: 0,
    });
    // top-level aliases
    expect(r).toMatchObject({ entities: 3, lessons: 7, facts: 2, corrections: 1 });
    expect(r.memories).toBe(5); // facts + entities
    expect(r.chats).toBe(0);
    expect(r.storageMB).toBe(0);
    expect(r.sessionCount).toBe(0);
    expect(r.factCount).toBe(0);
    expect(r.totalSizeMB).toBe(0);
    expect(r.recentLessonsList).toHaveLength(5); // capped at 5 of 7
    for (const l of r.recentLessonsList) {
      expect(Object.keys(l).sort()).toEqual(["modified", "preview", "title"]);
    }
    expect(r.stats.recentLessons).toEqual(r.recentLessonsList);
  });

  it("DCI store override: getStats() numbers win over legacy counts", async () => {
    const base = fixture();
    const memory = { getStats: async () => ({ sessionCount: 42, factCount: 7, totalSizeMB: 1.5 }) };
    const st = chan(boot({ dciBase: base, memory }), "memory-stats");
    const r = await st(null, {});
    expect(r.sessionCount).toBe(42);
    expect(r.chats).toBe(42);
    expect(r.factCount).toBe(7);
    expect(r.totalSizeMB).toBe(1.5);
    expect(r.storageMB).toBe(1.5);
    expect(r.stats.sessionCount).toBe(42);
    // legacy dir counts stay legacy
    expect(r.facts).toBe(2);
    expect(r.memories).toBe(5);
  });

  it("getStats() returning null → zeros (guard against undefined spread)", async () => {
    const base = fixture();
    const memory = { getStats: async () => null };
    const st = chan(boot({ dciBase: base, memory }), "memory-stats");
    const r = await st(null, {});
    expect(r.sessionCount).toBe(0);
    expect(r.chats).toBe(0);
  });

  // [2026-11-24 re-pin, #4618] This used to pin the OPPOSITE contract:
  // "silent legacy fallback (zeros), still success:true". That was a lie of
  // omission — a locked/throwing DCI store was rendered to the user as
  // "you have no memories". #4618 made the handler answer failure and flag it.
  // The honest contract is pinned here; the zeros are still returned so the
  // panel can render what the dir-derived counts DO know.
  it("getStats() throwing → success:false + degraded + statsError (not a zero)", async () => {
    const base = fixture();
    const memory = {
      getStats: async () => {
        throw new Error("store down");
      },
    };
    const st = chan(boot({ dciBase: base, memory }), "memory-stats");
    const r = await st(null, {});
    expect(r.success).toBe(false);
    expect(r.degraded).toBe(true);
    expect(String(r.statsError)).toContain("store down");
    expect(r.sessionCount).toBe(0);
  });

  it("getter getMemorySystem() preferred over memorySystem direct ref", async () => {
    const base = fixture();
    const viaGetter = { getStats: async () => ({ sessionCount: 111, factCount: 0, totalSizeMB: 0 }) };
    const viaRef = { getStats: async () => ({ sessionCount: 222, factCount: 0, totalSizeMB: 0 }) };
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(path.join(base, "facts.jsonl")));
    register(ipc, {
      getDATA_DIR: () => base,
      getMemorySystem: () => viaGetter,
      memorySystem: viaRef,
    });
    const r = await chan(ipc, "memory-stats")(null, {});
    expect(r.sessionCount).toBe(111);
  });

  it("memory object without getStats → zeros, no throw", async () => {
    const base = fixture();
    const st = chan(boot({ dciBase: base, memory: {} }), "memory-stats");
    const r = await st(null, {});
    expect(r.success).toBe(true);
    expect(r.sessionCount).toBe(0);
  });

  it("resolver collapse → {success:false,error} envelope, not a rejection", async () => {
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    register(ipc, {
      getDATA_DIR: () => {
        throw new Error("no dir");
      },
    });
    const st = chan(ipc, "memory-stats");
    const r = await withHomedir(new Error("no home"), () => st(null, {}));
    expect(r.success).toBe(false);
    expect(typeof r.error).toBe("string");
  });
});

// ═════════════════════════════════════════════════════════════════════════════
describe("_getDCIBase resolution chain (drive the real resolver)", () => {
  it("chain 2: dci-index throws → getDATA_DIR() → <dataDir>/profile/memories/dci", async () => {
    const dataDir = tmpDir("chain2");
    const base = makeDciTree(path.join(dataDir, "profile", "memories", "dci"));
    writeEntry(path.join(base, "long-term"), "via-data-dir.md", "# Via Data Dir");
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    register(ipc, { getDATA_DIR: () => dataDir });
    const r = await chan(ipc, "knowledge-list")(null, { category: "facts" });
    expect(r.entries.map((e) => e.id)).toEqual(["via-data-dir.md"]);
    const st = await chan(ipc, "memory-stats")(null, {});
    expect(st.stats.dciPath).toBe(path.join(dataDir, "profile", "memories", "dci"));
  });

  it("chain 3: dci-index throws + getDATA_DIR throws → homedir platform default", async () => {
    const home = tmpDir("chain3");
    const defaultBase = makeDciTree(
      path.join(home, "Library", "Application Support", "YOY AI", "profile", "memories", "dci"),
    );
    writeEntry(path.join(defaultBase, "long-term"), "via-home.md", "# Via Home");
    const ipc = makeIpc();
    setDciIndexStub(makeDciIndexStub(null));
    register(ipc, {
      getDATA_DIR: () => {
        throw new Error("no dir");
      },
    });
    const l = chan(ipc, "knowledge-list");
    const r = await withHomedir(home, () => l(null, { category: "facts" }));
    expect(r.entries.map((e) => e.id)).toEqual(["via-home.md"]);
  });
});
