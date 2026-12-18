/**
 * AME 2026-11-09 — topic-history safety guards must FAIL SAFE, and their
 * degradation must be VISIBLE.
 *
 * Before: src/main/topics/topic-history-family.js had 4 empty catch blocks.
 * Two of them sat on the ONLY protection against history destruction:
 *   L217 EMPTY-WRITE GUARD  — unreadable disk → "fall through, write as-is"
 *                             → the incoming [] wiped the topic. The guard
 *                             disabled itself exactly when it was needed.
 *   L333 MERGE-ON-SAVE      — unreadable disk → "save incoming as-is"
 *                             → a partial in-memory array replaced a larger
 *                             on-disk history (the bug merge exists to stop).
 * The other two (backup-recovery, temp-file cleanup) lost all signal.
 *
 * Contract pinned here:
 *   G1 empty write over an EXISTING but unreadable file is BLOCKED (fail-closed)
 *   G2 a genuinely empty (0-byte) file is still writable (no over-blocking)
 *   G3 merge path preserves the unreadable bytes as `.unreadable.<ts>` before
 *      overwriting — bounded to ONE copy per file per process (no disk leak)
 *   G4 warn-once is BOUNDED (cap 8) even under a 12x auto-save-style loop
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;

const os = require("os");
const fs = require("fs");
const path = require("path");
const logger = require("../../runtime/logger");

const FAMILY = path.join(__dirname, "../../main/topics/topic-history-family.js");
const MANAGER = path.join(__dirname, "../../main/topics/topic-manager.js");

/** Fresh TopicManager class per test → module-level warn-once state resets. */
function freshTopicManager() {
  delete require.cache[require.resolve(MANAGER)];
  delete require.cache[require.resolve(FAMILY)];
  return require("../../main/topics/topic-manager").TopicManager;
}

describe("AME pin: topic-history guards fail safe + stay observable", () => {
  let dir, tm, TopicManager, warns, realRead, realWarn;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-histguard-"));
    TopicManager = freshTopicManager();
    tm = new TopicManager(dir);
    await tm.init();
    warns = [];
    realWarn = logger.warn;
    logger.warn = (...a) => warns.push(a.join(" "));
    realRead = fs.readFileSync;
  });

  afterEach(() => {
    fs.readFileSync = realRead;
    logger.warn = realWarn;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Make reads of exactly `target` throw, everything else stays real. */
  function poisonRead(target, code = "EACCES") {
    fs.readFileSync = function (p, ...rest) {
      if (String(p) === String(target)) {
        const e = new Error(`${code}: simulated unreadable history`);
        e.code = code;
        throw e;
      }
      return realRead.call(fs, p, ...rest);
    };
  }

  const readRaw = (file) => realRead.call(fs, file, "utf8");
  const t = () => Date.now();

  test("G1: empty save over an EXISTING unreadable file is BLOCKED (fail-closed)", () => {
    tm.saveTopicHistory("home", [{ role: "user", text: "precious history", timestamp: t() }]);
    const file = tm._historyFile("home");
    const before = readRaw(file);
    expect(before).toContain("precious history");

    poisonRead(file);
    tm.saveTopicHistory("home", []); // the "empty-boot race" write

    fs.readFileSync = realRead;
    const after = readRaw(file);
    // Byte-identical: nothing was written at all.
    expect(after).toBe(before);
    expect(after).toContain("precious history");
    expect(warns.some((w) => /history guard degraded \(empty-guard-read:EACCES\)/.test(w))).toBe(true);
  });

  test("G2: a genuinely empty (0-byte) file is still writable — no over-blocking", () => {
    const file = tm._historyFile("home");
    fmkdir(path.dirname(file));
    fs.writeFileSync(file, "", "utf8");

    expect(() => tm.saveTopicHistory("home", [])).not.toThrow();
    const parsed = JSON.parse(readRaw(file));
    expect(Array.isArray(parsed.messages)).toBe(true);
    expect(parsed.messages.length).toBe(0);
  });

  test("G3: merge path preserves unreadable bytes aside before overwriting (once per file)", () => {
    tm.saveTopicHistory("home", [
      { role: "user", text: "old-one", timestamp: t() - 5000 },
      { role: "assistant", text: "old-two", timestamp: t() - 4000 },
    ]);
    const file = tm._historyFile("home");
    const before = readRaw(file);

    // Non-empty incoming → the merge-on-save read is the one that throws.
    poisonRead(file);
    tm.saveTopicHistory("home", [{ role: "user", text: "new-msg", timestamp: t() }]);
    // Live chat must keep persisting while the file is unreadable (fail-SAFE:
    // we cannot merge what cannot be read, so each save converges on its own
    // incoming set — that is the documented pre-existing semantic. The rescue
    // copy is what makes it recoverable instead of silent.)
    const afterFirst = JSON.parse(readRaw(file));
    expect(afterFirst.messages.map((m) => m.text)).toContain("new-msg");
    // Second and third saves: no throw, and the rescue copy stays BOUNDED.
    expect(() => {
      tm.saveTopicHistory("home", [{ role: "user", text: "new-msg-2", timestamp: t() + 1 }]);
      tm.saveTopicHistory("home", [{ role: "user", text: "new-msg-3", timestamp: t() + 2 }]);
    }).not.toThrow();
    fs.readFileSync = realRead;

    // The session's later message is on disk …
    const after = JSON.parse(readRaw(file));
    expect(after.messages.map((m) => m.text)).toContain("new-msg-3");
    // … and the unreadable bytes were NOT destroyed silently.
    const rescues = fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".unreadable."));
    expect(rescues.length).toBe(1); // bounded: one copy per file per process
    expect(readRaw(path.join(path.dirname(file), rescues[0]))).toBe(before);
    expect(warns.some((w) => /history guard degraded \(merge-read:EACCES\)/.test(w))).toBe(true);
  });

  test("G4: warn-once is bounded under a 12x auto-save-style loop (cap 8)", () => {
    tm.saveTopicHistory("home", [{ role: "user", text: "seed", timestamp: t() }]);
    const file = tm._historyFile("home");
    poisonRead(file, "EBUSY");
    for (let i = 0; i < 12; i++) {
      tm.saveTopicHistory("home", [{ role: "user", text: `loop-${i}`, timestamp: t() + i }]);
    }
    fs.readFileSync = realRead;

    const guardWarns = warns.filter((w) => /history guard degraded/.test(w));
    expect(guardWarns.length).toBeGreaterThan(0); // real signal exists
    expect(guardWarns.length).toBeLessThanOrEqual(8); // bounded, no log flood
    const rescues = fs.readdirSync(path.dirname(file)).filter((f) => f.includes(".unreadable."));
    expect(rescues.length).toBe(1); // no disk leak from the loop
  });

  test("G5: source pin — the two destructive fall-throughs are gone", () => {
    const src = realRead.call(fs, FAMILY, "utf8");
    // The exact regressions must not come back.
    expect(src).not.toContain("/* disk unreadable — fall through, write as-is */");
    expect(src).not.toContain("/* disk file unreadable — save incoming as-is */");
    // Bounded observability primitives present.
    expect(src).toMatch(/const _HIST_WARN_CAP = 8;/);
    expect(src).toMatch(/const _histRescueSeen = new Set\(\);/);
    // Fail-closed ordering: the stat-based escape only allows a 0-byte file.
    expect(src).toMatch(/if \(_sz !== 0\) return;/);
  });
});

function fmkdir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}
