/**
 * u007-crash-safe-persistence.test.js — crash-safe memory persistence (Phase 1+2)
 *
 * u007 acceptance: "Atomic write + recovery path; tests green; no data loss on
 * simulated crash."
 *
 * Phase 1 (atomic writes): every persistence write goes tmp-file → rename(2),
 *   so a crash mid-write can never leave a truncated/partial file.
 * Phase 2 (recovery): on init, orphaned atomic-temp files
 *   (`<file>.tmp.<pid>.<rand>`) left by a crashed process are swept — real
 *   files are never touched.
 *
 * These tests exercise TopicManager's atomic helpers + the boot sweep directly
 * against a temp dir (no config/global state required).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { TopicManager } = require("../../main/topics/topic-manager.js");

function mkTmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "u007-"));
  const tm = new TopicManager(dir);
  // Isolate: route _topicsDir() at the temp dir (no path config needed).
  tm._topicsDir = () => dir;
  return { dir, tm };
}

const tmpFiles = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(d, e.name);
    if (e.isDirectory()) return tmpFiles(full);
    return /\.tmp\.\d+\.[a-z0-9]+$/.test(e.name) ? [full] : [];
  });

describe("u007 crash-safe persistence", () => {
  afterEach(() => {
    /* each test cleans its own dir */
  });

  it("PHASE 1: _atomicWriteJSON round-trips and leaves NO .tmp behind", () => {
    const { dir, tm } = mkTmp();
    const f = path.join(dir, "x.json");
    tm._atomicWriteJSON(f, { a: 1, s: "a&b<c>", n: [1, 2, 3] });
    const parsed = JSON.parse(fs.readFileSync(f, "utf8"));
    expect(parsed).toEqual({ a: 1, s: "a&b<c>", n: [1, 2, 3] });
    expect(tmpFiles(dir)).toHaveLength(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("PHASE 1: _atomicWriteRaw writes exact bytes and removes .tmp on success", () => {
    const { dir, tm } = mkTmp();
    const f = path.join(dir, "raw.txt");
    tm._atomicWriteRaw(f, "hello-raw");
    expect(fs.readFileSync(f, "utf8")).toBe("hello-raw");
    expect(tmpFiles(dir)).toHaveLength(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("PHASE 1: a torn write never corrupts the target (old file survives rename-fail)", () => {
    const { dir, tm } = mkTmp();
    const f = path.join(dir, "keep.json");
    tm._atomicWriteJSON(f, { v: "old" }); // establish a good file
    // Simulate rename failure by monkeypatching renameSync to throw once.
    const realRename = fs.renameSync;
    fs.renameSync = () => {
      throw new Error("simulated crash between write and rename");
    };
    expect(() => tm._atomicWriteJSON(f, { v: "new" })).toThrow(/simulated crash/);
    fs.renameSync = realRename;
    // Target still holds the OLD, complete file; no stray .tmp left.
    expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual({ v: "old" });
    expect(tmpFiles(dir)).toHaveLength(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("PHASE 2: boot sweep removes orphaned .tmp files (root + nested topic dirs)", () => {
    const { dir, tm } = mkTmp();
    fs.writeFileSync(path.join(dir, "x.json.tmp.123.abc"), "{partial");
    fs.mkdirSync(path.join(dir, "home"), { recursive: true });
    fs.writeFileSync(path.join(dir, "home", "history.json.tmp.9.zz"), "{half");
    fs.writeFileSync(path.join(dir, "home", "history.json"), '{"messages":[]}');
    expect(tmpFiles(dir)).toHaveLength(2);

    const removed = tm._sweepOrphanedTmp();
    expect(removed).toBe(2);
    expect(tmpFiles(dir)).toHaveLength(0);
    // Real files must survive.
    expect(fs.existsSync(path.join(dir, "home", "history.json"))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("PHASE 2: sweep never deletes real files (only the atomic-tmp pattern)", () => {
    const { dir, tm } = mkTmp();
    fs.writeFileSync(path.join(dir, "history.json"), "{}");
    fs.writeFileSync(path.join(dir, "meta.json"), "{}");
    fs.writeFileSync(path.join(dir, "notes.tmp"), "not-atomic-pattern"); // .tmp but no .<pid>.<rand>
    const removed = tm._sweepOrphanedTmp();
    expect(removed).toBe(0);
    expect(fs.existsSync(path.join(dir, "notes.tmp"))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("SOURCE-GUARD: no raw non-atomic writeFileSync remains at the 3 persistence sites", () => {
    const REPO = path.resolve(__dirname, "../../..");
    // [AME C570 re-pin] _atomicWriteRaw(homeHistoryFile) moved verbatim into
    // topic-migration-family.js (_migrateHistory). Guard now reads host OR family.
    const src =
      fs.readFileSync(path.join(REPO, "src/main/topics/topic-manager.js"), "utf8") +
      fs.readFileSync(path.join(REPO, "src/main/topics/topic-migration-family.js"), "utf8");
    // The three sites u007 converted must now use the atomic helpers.
    expect(/fs\.writeFileSync\(metaFile/.test(src)).toBe(false);
    expect(/fs\.writeFileSync\(homeHistoryFile/.test(src)).toBe(false);
    expect(src.includes("_atomicWriteRaw(homeHistoryFile")).toBe(true);
    expect(src.includes("_atomicWriteJSON(metaFile")).toBe(true);
    expect(src.includes("this._sweepOrphanedTmp();")).toBe(true);
  });
});
