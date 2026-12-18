/**
 * grace-history-legacy-clobber.test.js — REGRESSION PIN (2026-11-08)
 *
 * Boss blocker: "every restart my chat history is gone, other agents keep theirs."
 *
 * ROOT CAUSE (proved by data forensics on GraceRoy):
 *   topics/home/history.json held exactly the contents of the stale legacy
 *   profile/chat_history.json (messages 1..182 = Jul 27 → Aug 1 09:13) plus
 *   today's turns — i.e. everything from Aug 2 to Nov 7 had been deleted.
 *   _migrateHistory() compared message COUNTS only and, when the live topic
 *   file was momentarily missing/short/unreadable, wrote the stale snapshot
 *   straight over it ("taking legacy content"). The legacy file was never
 *   retired ("old file kept as backup"), so the trap re-armed on every boot.
 *
 * FIX pinned here:
 *   1. stale snapshot (legacy maxTs < home maxTs) never contributes content
 *   2. live home messages are NEVER replaced or removed — union only
 *   3. the legacy file is retired after a migration so it cannot re-fire
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { applyTopicMigrationFamily } = require("../../main/topics/topic-migration-family.js");

const HOME = "home";
const MS = (role, iso, text) => ({ role, timestamp: Date.parse(iso), text });

function makeManager(dir) {
  const T = function TopicManager() {};
  applyTopicMigrationFamily(T, { HOME_TOPIC_ID: HOME, HOME_TOPIC_NAME: "HOME" });
  const mgr = new T();
  mgr.meta = { topics: [{ id: HOME, name: "HOME", messageCount: 0, lastActivity: null }], activeTopicId: HOME };
  mgr._topicDir = (id) => path.join(dir, "topics", id);
  mgr._historyFile = (id) => path.join(dir, "topics", id, "history.json");
  mgr._oldHistoryFile = () => path.join(dir, "profile", "chat_history.json");
  mgr._atomicWriteRaw = (file, data) => {
    const tmp = file + ".tmp.test";
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  };
  mgr._saveMeta = async () => {};
  return mgr;
}

function seed(dir, homeMsgs, legacyMsgs) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "topics", HOME), { recursive: true });
  fs.mkdirSync(path.join(dir, "profile"), { recursive: true });
  if (homeMsgs) {
    fs.writeFileSync(
      path.join(dir, "topics", HOME, "history.json"),
      JSON.stringify({ messages: homeMsgs, savedAt: new Date().toISOString() }, null, 2),
    );
  }
  if (legacyMsgs) {
    fs.writeFileSync(
      path.join(dir, "profile", "chat_history.json"),
      JSON.stringify({ messages: legacyMsgs }, null, 2),
    );
  }
}

const readHome = (dir) =>
  JSON.parse(fs.readFileSync(path.join(dir, "topics", HOME, "history.json"), "utf8")).messages;

describe("legacy chat_history.json must never clobber live topic history", () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-clobber-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("STALE snapshot is refused and retired — live history intact", async () => {
    const live = [
      MS("user", "2026-10-01T00:00:00Z", "SEO mission start"),
      MS("assistant", "2026-10-01T00:01:00Z", "on it"),
      MS("user", "2026-11-07T10:00:00Z", "latest live turn"),
    ];
    const stale = [
      MS("user", "2026-07-27T01:11:40Z", "old turn"),
      MS("assistant", "2026-08-01T09:13:56Z", "old reply"),
    ];
    seed(dir, live, stale);

    await makeManager(dir)._migrateHistory();

    const after = readHome(dir);
    // ① live content survives — the exact bug was these 3 being replaced by 2
    expect(after.map((m) => m.text)).toEqual(live.map((m) => m.text));
    // ② legacy was retired so the trap cannot re-arm on the next boot
    expect(fs.existsSync(path.join(dir, "profile", "chat_history.json"))).toBe(false);
    expect(
      fs.readdirSync(path.join(dir, "profile")).some((f) => f.startsWith("chat_history.json.migrated-")),
    ).toBe(true);
  });

  test("missing live file → legacy is used (recovery still works), union not loss", async () => {
    const stale = [
      MS("user", "2026-07-27T01:11:40Z", "old turn"),
      MS("assistant", "2026-08-01T09:13:56Z", "old reply"),
    ];
    seed(dir, null, stale);

    await makeManager(dir)._migrateHistory();

    expect(readHome(dir)).toHaveLength(2);
  });

  test("NEWER legacy is merged by union — nothing on disk is dropped", async () => {
    const live = [MS("user", "2026-08-01T00:00:00Z", "shared turn")];
    const legacy = [
      MS("user", "2026-08-01T00:00:00Z", "shared turn"), // duplicate — must not double
      MS("user", "2026-08-02T00:00:00Z", "turn only legacy has"),
    ];
    seed(dir, live, legacy);

    await makeManager(dir)._migrateHistory();

    const after = readHome(dir);
    expect(after).toHaveLength(2);
    expect(after.map((m) => m.text)).toContain("turn only legacy has");
    expect(after.map((m) => m.text).filter((t) => t === "shared turn")).toHaveLength(1);
  });

  test("no legacy file → no-op, no crash, live history untouched", async () => {
    const live = [MS("user", "2026-11-08T00:00:00Z", "hello")];
    seed(dir, live, null);
    await makeManager(dir)._migrateHistory();
    expect(readHome(dir)).toHaveLength(1);
  });
});
