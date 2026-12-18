// [backlog :303+G / T13-G] app:rescue-render-cross-topic-delivery — delete-topic zombie guard teeth.
// Alive defect (David live 2026-11-28 16:04:41 AEDT, build 4eb3359ca-era main): deleting a topic
// mid-retry left meta.json clean BUT topics/<id>/ resurrected on disk with full history — the
// in-flight rescue render persisted the deleted topic's turn through topic:append-turn, and
// TopicManager.loadTopicHistory/saveTopicHistory happily recreate the folder (mkdirp) + history.
//
// TWO teeth, one file:
//   G1 (renderer guard, mirrors chunk path index-inline-stream-chunk.js:259-266): _sdRescueNoBubble
//       must NOT persist a turn into a topic the sidebar no longer knows (deleted mid-retry).
//       Contract: before invoking topic:append-turn, ask TopicSidebar._topics for the topic id —
//       if absent, skip the append (the pipeline already owns persistence on the normal path; a
//       deleted topic must stay deleted).
//   G2 (main-side tombstone): topic:append-turn handler must refuse to recreate a deleted topic.
//       Contract: relay.topicManager.topicExists(topicId) false -> { success:false, error,
//       reason:"topic-deleted" } — saveTopicHistory's mkdirp must never resurrect a folder meta
//       no longer lists. The renderer-side guard is the first line of defence; this is the
//       second — either one alone leaves a resurrection path open.
//
// RED-first: G1 asserts guard lines that do not exist on pristine main; G2 drives the REAL
// registerTopicHandlers + REAL TopicManager on a real temp dataDir — create -> delete ->
// append-turn -> the folder must NOT resurrect.
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fs from "fs";
import path from "path";

const REPO = path.join(import.meta.dirname, "..", "..", "..");
const DONE_SRC = path.join(REPO, "src", "renderer", "js", "index-inline-stream-done.js");

describe(":303+G delete-topic-mid-retry zombie (renderer guard teeth)", () => {
  const SRC = fs.readFileSync(DONE_SRC, "utf8");

  it("G1a: _sdRescueNoBubble declares a topic-alive check before topic:append-turn", () => {
    // Mirror of chunk-path guard family (index-inline-stream-chunk.js:259-266 asks TopicSidebar).
    // The rescue path must do the same BEFORE any persistence, or a deleted topic resurrects.
    const start = SRC.indexOf("function _sdRescueNoBubble(");
    const end = SRC.indexOf("function _sdRememberLastModel(");
    expect(start).toBeGreaterThan(-1);
    const body = SRC.slice(start, end);
    expect(body).toContain("_topicStillAlive");
    expect(body).toContain("TopicSidebar._topics");
  });

  it("G1b: the alive check gates the append-turn invoke (order proof)", () => {
    const start = SRC.indexOf("function _sdRescueNoBubble(");
    const end = SRC.indexOf("function _sdRememberLastModel(");
    const body = SRC.slice(start, end);
    const aliveAt = body.indexOf("_topicStillAlive");
    const invokeAt = body.indexOf('.invoke("topic:append-turn"');
    expect(aliveAt).toBeGreaterThan(-1);
    expect(invokeAt).toBeGreaterThan(aliveAt);
  });

  it("G1c: dead topic is skipped with a bounded once-per-key warn, not a silent drop", () => {
    const start = SRC.indexOf("function _sdRescueNoBubble(");
    const end = SRC.indexOf("function _sdRememberLastModel(");
    const body = SRC.slice(start, end);
    // The skip must be observable (David's post-delete savedAt evidence was invisible).
    expect(body).toContain('"p303g-deleted-topic"');
  });
});

describe(":303+G delete-topic-mid-retry zombie (main-side tombstone, real modules)", () => {
  function fakeIpcMain() {
    const handlers = new Map();
    return {
      handle: (ch, fn) => handlers.set(ch, fn),
      _fire: async (ch, ...args) => {
        const fn = handlers.get(ch);
        if (!fn) throw new Error(`no handler for ${ch}`);
        return fn({}, ...args);
      },
    };
  }

  it("G2: append-turn to a deleted topic returns failure and does NOT resurrect the folder", async () => {
    const { TopicManager } = await import(join(REPO, "src", "main", "topics", "topic-manager.js"));
    const { registerTopicHandlers } = await import(join(REPO, "src", "ipc", "topic-handlers.js"));

    const dir = mkdtempSync(join(tmpdir(), "p303g-"));
    const tm = new TopicManager(dir);
    await tm.init();
    const relay = { topicManager: tm, _relayReady: Promise.resolve() };

    const ipcMain = fakeIpcMain();
    registerTopicHandlers(ipcMain, { getChatroomRelay: () => relay });

    // create -> delete a real topic on a real (temp) dataDir
    const t = await tm.createTopic("p303g victim");
    const victimDir = join(dir, "topics", t.id);
    expect(existsSync(victimDir)).toBe(true);
    await tm.deleteTopic(t.id);
    expect(existsSync(victimDir)).toBe(false);
    expect(tm.meta.topics.some((x) => x.id === t.id)).toBe(false);

    // THE ZOMBIE: append-turn after delete (in-flight retry/rescue path shape)
    const res = await ipcMain._fire("topic:append-turn", t.id, {
      role: "assistant",
      channel: "ai",
      text: "zombie probe — deleted topic must not resurrect",
      timestamp: Date.now(),
    });

    // Guard verdict: refused (not success:true), and the folder is still gone
    expect(res.success).toBe(false);
    expect(String(res.reason || res.error || "")).toMatch(/deleted|not found|topic.*gone/i);
    expect(existsSync(victimDir)).toBe(false);
  });

  it("G2-control: append-turn to a LIVE topic still persists (guard is not a blanket refusal)", async () => {
    const { TopicManager } = await import(join(REPO, "src", "main", "topics", "topic-manager.js"));
    const { registerTopicHandlers } = await import(join(REPO, "src", "ipc", "topic-handlers.js"));

    const dir = mkdtempSync(join(tmpdir(), "p303g-ctl-"));
    const tm = new TopicManager(dir);
    await tm.init();
    const t = await tm.createTopic("p303g live control");
    const relay = { topicManager: tm, _relayReady: Promise.resolve() };

    const ipcMain = fakeIpcMain();
    registerTopicHandlers(ipcMain, { getChatroomRelay: () => relay });

    const res = await ipcMain._fire("topic:append-turn", t.id, {
      role: "assistant",
      channel: "ai",
      text: "control probe — live topic must persist",
      timestamp: Date.now(),
    });
    expect(res.success).toBe(true);
    const hist = tm.loadTopicHistory(t.id);
    expect(JSON.stringify(hist)).toContain("control probe — live topic must persist");
  });
});
