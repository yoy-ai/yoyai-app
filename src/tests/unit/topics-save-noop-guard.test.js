/**
 * [2026-12-09] Issue #5055 — an autosave with nothing new must not re-merge history.
 *
 * MEASURED BEFORE THE FIX (live agent, 500-message topic):
 *   171 `Compacted-honour` passes per 500 log lines (~1 per 60 s save tick),
 *   each one costing up to 31.3 s of event-loop time, with
 *   `disk=500 + new=500 -> 500 (cutoff …)` — a pass that produced exactly the
 *   file it started from. Every turn froze; five agents stopped working.
 *
 * The guard is a (mtime,size)-keyed cache of the parsed disk history plus an
 * identity-key subset check: when the incoming messages are all already on
 * disk, `_mergeWithDisk` returns `{unchanged:true}` and the caller returns
 * before normalise/dedupe/cap/archive/write.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { TopicHistoryFamily } = require("../../main/topics/topic-history-family");

function mkFamily() {
  // The class is mixed into TopicManager; instantiate the bare family and give it
  // only what these methods touch.
  const f = Object.create(TopicHistoryFamily.prototype);
  f.meta = { topics: [{ id: "home", messageCount: 0 }] };
  f._topicsDir = () => path.join(os.tmpdir(), "topic-hist-test-" + Math.random().toString(36).slice(2));
  f._saveMeta = () => {};
  f._archivePerTurn = () => {};
  f._sortChrono = (msgs) => [...msgs].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  return f;
}

function writeHistory(dir, id, msgs, compactedThroughTs) {
  const p = path.join(dir, id, "history.json");
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const data = { messages: msgs, savedAt: new Date().toISOString() };
  if (compactedThroughTs) {
    data.compacted = true;
    data.compactedThroughTs = compactedThroughTs;
  }
  fs.writeFileSync(p, JSON.stringify(data), "utf8");
  return p;
}

const msg = (i) => ({ role: "user", timestamp: 1700000000000 + i * 1000, text: "m" + i, _tier: "verbatim" });

describe("[#5055] a save with nothing new is a no-op", () => {
  it("returns unchanged:true on the second identical pass", () => {
    const f = mkFamily();
    const dir = f._topicsDir();
    const msgs = Array.from({ length: 120 }, (_, i) => msg(i));
    const file = writeHistory(dir, "home", msgs, 1700000000000 + 119000);

    const first = f._mergeWithDisk(file, "home", msgs.slice(), msgs.slice(), 0);
    expect(first.unchanged).not.toBe(true); // cold cache: real work
    expect(Array.isArray(first.msgs)).toBe(true);

    const second = f._mergeWithDisk(file, "home", msgs.slice(), msgs.slice(), 0);
    expect(second.unchanged).toBe(true);
    expect(second.msgs.length).toBe(first.msgs.length);
  });

  it("does NOT short-circuit when a genuinely new message arrives", () => {
    const f = mkFamily();
    const dir = f._topicsDir();
    const msgs = Array.from({ length: 40 }, (_, i) => msg(i));
    const file = writeHistory(dir, "home", msgs, 1700000000000 + 39000);

    f._mergeWithDisk(file, "home", msgs.slice(), msgs.slice(), 0); // warm the cache
    const withNew = [...msgs, msg(999)];
    const res = f._mergeWithDisk(file, "home", withNew, withNew, 0);
    expect(res.unchanged).toBeFalsy();
    expect(res.msgs.some((m) => String(m.text) === "m999")).toBe(true);
  });

  it("a changed file on disk invalidates the cache", () => {
    const f = mkFamily();
    const dir = f._topicsDir();
    const msgs = Array.from({ length: 10 }, (_, i) => msg(i));
    const file = writeHistory(dir, "home", msgs, 1700000000000 + 9000);

    f._mergeWithDisk(file, "home", msgs.slice(), msgs.slice(), 0);
    // another writer appends to the same file -> mtime/size change
    const more = [...msgs, msg(50)];
    writeHistory(dir, "home", more, 1700000000000 + 50000);

    const res = f._mergeWithDisk(file, "home", more.slice(), more.slice(), 0);
    expect(res.unchanged).not.toBe(true);
    expect(res.msgs.length).toBeGreaterThanOrEqual(msgs.length);
  });

  it("the no-op pass does not rewrite the file", () => {
    const f = mkFamily();
    const dir = f._topicsDir();
    const msgs = Array.from({ length: 30 }, (_, i) => msg(i));
    const file = writeHistory(dir, "home", msgs, 1700000000000 + 29000);
    f._mergeWithDisk(file, "home", msgs.slice(), msgs.slice(), 0);

    const before = fs.statSync(file);
    const res = f._mergeWithDisk(file, "home", msgs.slice(), msgs.slice(), 0);
    const after = fs.statSync(file);

    expect(res.unchanged).toBe(true);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.size).toBe(before.size);
  });
});
