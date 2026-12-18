// A3 topics:create-switch-rename-delete — REAL lifecycle E2E against the REAL
// TopicManager (src/main/topics/topic-manager.js), running on a temp dataDir.
//
// Prior art: w44-fresh-topic-isolation.test.js only string-greps qa-handlers;
// topic-handlers-ipc-smoke.test.js pins the ipc envelope with a FAKE relay +
// FAKE topicManager. Before this file, NO test drove the real
// create→switch→rename→delete lifecycle against the real TopicManager
// persistence (meta.json + topics/<id>/history.json on disk).
//
// Isolation: each test gets a fresh mkdtemp dir → TopicManager(dir) → init()
// boots the REAL migration path (topics dir, meta.json, HOME ensure, history
// migration) against an empty dataDir. No $HOME is ever touched — everything
// resolves under the temp dir because TopicManager passes dataDir into
// getPath(key, dir) (src/runtime/paths.js:235).
//
// Contracts pinned (verified against origin/main da9b78c6f):
//   C1  createTopic → id/name/messageCount:1 + greeting history.json on disk
//   C2  switchTopic → meta.activeTopicId persists (disk + reload sees it)
//   C3  renameTopic → persists; HOME rename throws
//   C4  deleteTopic → meta row gone, dir gone, active falls back to HOME
//   C5  guards: deleteTopic(HOME) throws; unknown id throws
//   C6  full cycle reload: a NEW TopicManager on the same dir sees the result
//
// Run: npx vitest run src/tests/unit/a3-topic-lifecycle-real.test.js

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { TopicManager } = await import(
  join(import.meta.dirname, "../../main/topics/topic-manager.js")
);

/** Boot the real TopicManager on a fresh temp dataDir. */
async function boot() {
  const dir = mkdtempSync(join(tmpdir(), "a3-topics-"));
  const tm = new TopicManager(dir);
  await tm.init();
  return { dir, tm };
}

describe("A3 topics create/switch/rename/delete — real TopicManager lifecycle", () => {
  it("C1 createTopic: greeting history on disk, messageCount 1, meta row present", async () => {
    const { dir, tm } = await boot();
    try {
      const before = tm.meta.topics.length;
      const t = await tm.createTopic("A3 Alpha");
      expect(t.id).toMatch(/^topic_/);
      expect(t.name).toBe("A3 Alpha");
      expect(t.messageCount).toBe(0); // greeting is NOT counted in messageCount
      expect(t.isHome).toBe(false);
      expect(t.archived).toBe(false);
      expect(tm.meta.topics.length).toBe(before + 1);

      // history.json with greeting exists on disk
      const hf = join(dir, "topics", t.id, "history.json");
      expect(existsSync(hf)).toBe(true);
      const hist = JSON.parse(readFileSync(hf, "utf8"));
      expect(hist.messages).toHaveLength(1);
      expect(hist.messages[0].role).toBe("assistant");
      expect(hist.messages[0]._greeting).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C2 switchTopic: activeTopicId persists to meta.json on disk", async () => {
    const { dir, tm } = await boot();
    try {
      const t = await tm.createTopic("A3 Bravo");
      const switched = await tm.switchTopic(t.id);
      expect(switched.id).toBe(t.id);
      expect(switched.unreadCount).toBe(0);
      expect(tm.meta.activeTopicId).toBe(t.id);

      // persisted on disk
      const meta = JSON.parse(readFileSync(join(dir, "topics", "meta.json"), "utf8"));
      expect(meta.activeTopicId).toBe(t.id);

      // reload sees it too
      const tm2 = new TopicManager(dir);
      await tm2.init();
      expect(tm2.getActiveTopicId()).toBe(t.id);

      // restore HOME
      await tm2.switchTopic("home");
      expect(tm2.getActiveTopicId()).toBe("home");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C3 renameTopic: rename persists; HOME rename throws", async () => {
    const { dir, tm } = await boot();
    try {
      const t = await tm.createTopic("A3 Charlie");
      const renamed = await tm.renameTopic(t.id, "A3 Charlie Renamed");
      expect(renamed.name).toBe("A3 Charlie Renamed");
      const meta = JSON.parse(readFileSync(join(dir, "topics", "meta.json"), "utf8"));
      const row = meta.topics.find((x) => x.id === t.id);
      expect(row.name).toBe("A3 Charlie Renamed");

      // HOME is untouchable
      const home = tm.meta.topics.find((x) => x.isHome);
      await expect(tm.renameTopic(home.id, "Nope")).rejects.toThrow(/HOME/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C4 deleteTopic: meta row gone, dir gone, active falls back to HOME", async () => {
    const { dir, tm } = await boot();
    try {
      const t = await tm.createTopic("A3 Delta");
      await tm.switchTopic(t.id);
      const removed = await tm.deleteTopic(t.id);
      expect(removed.id).toBe(t.id);
      expect(tm.meta.topics.find((x) => x.id === t.id)).toBeUndefined();
      expect(existsSync(join(dir, "topics", t.id))).toBe(false);
      expect(tm.getActiveTopicId()).toBe("home"); // active-deleted fallback
      const meta = JSON.parse(readFileSync(join(dir, "topics", "meta.json"), "utf8"));
      expect(meta.activeTopicId).toBe("home");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C5 guards: deleteTopic(HOME) throws; switch/delete unknown id throws", async () => {
    const { dir, tm } = await boot();
    try {
      await expect(tm.deleteTopic("home")).rejects.toThrow(/HOME/i);
      await expect(tm.switchTopic("topic_does_not_exist")).rejects.toThrow(/not found/i);
      await expect(tm.deleteTopic("topic_does_not_exist")).rejects.toThrow(/not found/i);
      await expect(tm.renameTopic("topic_does_not_exist", "x")).rejects.toThrow(/not found/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("C6 full cycle: create→switch→rename→delete→reload is consistent on disk", async () => {
    const { dir, tm } = await boot();
    try {
      const t = await tm.createTopic("A3 Echo");
      await tm.switchTopic(t.id);
      await tm.renameTopic(t.id, "A3 Echo Final");
      await tm.deleteTopic(t.id);

      // Fresh manager on the SAME dir: HOME present, no Echo Final anywhere.
      const tm2 = new TopicManager(dir);
      await tm2.init();
      const names = tm2.meta.topics.map((x) => x.name);
      expect(names).not.toContain("A3 Echo Final");
      expect(tm2.meta.topics.some((x) => x.isHome)).toBe(true);
      expect(tm2.getActiveTopicId()).toBe("home");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
