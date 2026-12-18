/**
 * [W1110-A45] Pin: unreadable archive must warn ONCE (observability), never throw,
 * and the append still succeeds (dedup rebuilt from this batch only).
 * Guards the fix in src/runtime/sdk/history-projection.js appendToArchive().
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { appendToArchive } = require("../../../src/runtime/sdk/history-projection");

test("unreadable archive: warn-once + append still succeeds", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a45-"));
  const topicsRoot = path.join(dir, "topics");
  const topicId = "t1";
  const file = path.join(topicsRoot, topicId, "archive.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Seed a real archive so the read path is taken (file exists, size known).
  fs.writeFileSync(
    file,
    JSON.stringify({ ts: 1000, role: "user", text: "old record", hash: "seedhash0" }) + "\n",
    "utf8",
  );

  const warns = [];
  const origWarn = console.warn;
  const realRead = fs.readFileSync;
  // Simulate unreadable archive: ONLY readFileSync fails (EACCES) for this file.
  fs.readFileSync = (p, ...rest) => {
    if (typeof p === "string" && p === file) {
      const e = new Error("EACCES: permission denied, read");
      e.code = "EACCES";
      throw e;
    }
    return realRead.call(fs, p, ...rest);
  };
  console.warn = (...a) => warns.push(a.map(String).join(" "));
  try {
    const r1 = appendToArchive(topicsRoot, topicId, [{ role: "user", text: "after unreadable archive" }]);
    // Fail-open append contract unchanged
    expect(r1.ok).toBe(true);
    expect(r1.appended).toBe(1);
    // Exactly ONE warn, naming the module and the affected file
    expect(warns.length).toBe(1);
    // [DRIFT 2026-11-29 PR #4788] emitter moved: appendToArchive dedup warn now
    // owned by archive-dedup-index.js sidecar (moved owner, same contract:
    // warn-ONCE + real file path + fail-open append). Re-anchored tag only.
    expect(warns[0]).toContain("archive-dedup-index");
    expect(warns[0]).toContain("archive unreadable");
    expect(warns[0]).toContain(file);

    // Grow the file externally so call 2 misses the size-match cache fast path
    // and re-reads: the warn-once guard must keep warnings at exactly 1.
    fs.appendFileSync(file, JSON.stringify({ ts: 2000, role: "user", text: "external", hash: "x2" }) + "\n", "utf8");
    const r2 = appendToArchive(topicsRoot, topicId, [{ role: "user", text: "second append same condition" }]);
    expect(r2.ok).toBe(true);
    expect(r2.appended).toBe(1);
    expect(warns.length).toBe(1); // warn-once guard held across re-reads
  } finally {
    fs.readFileSync = realRead;
    console.warn = origWarn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
