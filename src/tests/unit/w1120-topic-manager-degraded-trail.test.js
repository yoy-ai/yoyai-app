/**
 * w1120 — topic-manager degraded trail (TopicManager)
 *
 * Before: 6 best-effort catch blocks in src/main/topics/topic-manager.js were
 * EMPTY/SILENT per scripts/audit-silent-catch.cjs. Two of them guarded real
 * user-visible invariants:
 *   - clearTopicHistory() unlink of derived `.backup.N` copies (D23-F001: a
 *     surviving backup resurrects "cleared" messages on reload)
 *   - _sweepOrphanedTmp() unlink of orphaned atomic tmp files (a permanent
 *     EACCES leak grows on every crash)
 * Both looked identical to success.
 *
 * Contract pinned here (anti-neutering — no assertion may be relaxed):
 *   1. no empty catch body remains at those sites
 *   2. the trail never reads err.message (message carries absolute paths /
 *      file fragments) — only err.code / err.name
 *   3. dedupe by site:code + hard cap of 5 lines per process
 *   4. behaviour is unchanged: corrupt history still removed, sweep still
 *      returns its count, a stuck backup is reported but never throws
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const logger = require("../../runtime/logger");
const { TopicManager } = require("../../main/topics/topic-manager.js");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "main", "topics", "topic-manager.js"), "utf8");

function mkTmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1120-"));
  const tm = new TopicManager(dir);
  // Isolate BOTH roots: _topicsDir() feeds the sweep, _topicDir() feeds
  // _historyFile() (which clearTopicHistory resolves through).
  tm._topicsDir = () => dir;
  tm._topicDir = () => dir;
  return { dir, tm };
}

function captureWarn(fn) {
  const lines = [];
  const orig = logger.warn;
  logger.warn = (...args) => lines.push(args.join(" "));
  try {
    return { result: fn(), lines };
  } finally {
    logger.warn = orig;
  }
}

const errWith = (code) => Object.assign(new Error("SECRET-/abs/path/leak"), { code });

describe("w1120 topic-manager degraded trail", () => {
  it("SOURCE: no empty catch body remains at the 6 swept sites", () => {
    expect(/\/\* non-critical \*\//.test(SRC)).toBe(false);
    expect(/\/\* corrupt file — count 0, still remove \*\//.test(SRC)).toBe(false);
    // every former `catch (_) {` in this file is now a bound `catch (e)`
    expect(/catch\s*\(\s*_\s*\)\s*\{\s*\}/.test(SRC)).toBe(false);
  });

  it("SOURCE: trail reads code/name only — never err.message", () => {
    const fn = SRC.match(/function trailCode\(err\) \{[\s\S]*?\n\}/);
    expect(fn).not.toBe(null);
    expect(fn[0].includes("message")).toBe(false);
    expect(fn[0]).toMatch(/err\.code|err\.name/);
  });

  it("TRAIL: dedupe by site:code — repeated identical failures emit ONE line", () => {
    const { tm } = mkTmp();
    const first = tm._trail("site.a", errWith("EACCES"));
    const second = tm._trail("site.a", errWith("EACCES"));
    expect(typeof first).toBe("string");
    expect(second).toBe(null);
    expect(first).not.toContain("SECRET"); // redaction
    expect(first).toContain("EACCES");
  });

  it("TRAIL: hard cap 5 distinct sites per process", () => {
    const { tm } = mkTmp();
    let emitted = 0;
    for (let i = 0; i < 12; i++) if (tm._trail("site." + i, errWith("E" + i))) emitted++;
    expect(emitted).toBe(5);
  });

  it("BEHAVIOUR: clearTopicHistory still removes a CORRUPT history file (reports, does not throw)", () => {
    const { dir, tm } = mkTmp();
    const hist = path.join(dir, "history.json");
    fs.writeFileSync(hist, "{ this is not json");
    const { result, lines } = captureWarn(() => tm.clearTopicHistory("home"));
    expect(result).toEqual({ cleared: 0 });
    expect(fs.existsSync(hist)).toBe(false);
    expect(lines.join("\n")).toContain("clearTopicHistory.readHistory");
  });

  it("BEHAVIOUR: a stuck .backup copy is REPORTED, removal still completes, never throws", () => {
    const { dir, tm } = mkTmp();
    const hist = path.join(dir, "history.json");
    fs.writeFileSync(hist, JSON.stringify({ messages: [{ text: "a" }, { text: "b" }] }));
    // A directory named like the backup makes unlinkSync fail (EISDIR/EPERM):
    // models a backup that cannot be removed, the D23-F001 resurrection path.
    fs.mkdirSync(hist + ".backup.1");
    const { result, lines } = captureWarn(() => tm.clearTopicHistory("home"));
    expect(result).toEqual({ cleared: 2 });
    expect(fs.existsSync(hist)).toBe(false);
    const out = lines.join("\n");
    expect(out).toContain("clearTopicHistory.backupUnlink");
    expect(out).toContain("may resurrect messages");
    expect(out).not.toContain("SECRET");
  });

  it("BEHAVIOUR: sweep still returns a number when unlink is denied (EACCES)", () => {
    const { dir, tm } = mkTmp();
    fs.writeFileSync(path.join(dir, "dead.tmp.999.abc123"), "x");
    fs.chmodSync(dir, 0o500); // read+exec, no write -> unlink fails EACCES
    try {
      const { result, lines } = captureWarn(() => tm._sweepOrphanedTmp());
      expect(typeof result).toBe("number");
      expect(result).toBe(0);
      expect(lines.join("\n")).toContain("sweepOrphanedTmp.unlink");
    } finally {
      fs.chmodSync(dir, 0o700);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("PUBLIC API: module surface unchanged", () => {
    const mod = require("../../main/topics/topic-manager.js");
    expect(typeof mod.TopicManager).toBe("function");
    expect(new TopicManager("/tmp").constructor.name).toBe("TopicManager");
  });
});
