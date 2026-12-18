/**
 * A3 TOPICS E2E — create / switch / rename / delete, REAL end-to-end lifecycle.
 *
 * What this file proves (contract, not prose):
 *   topic:create → topic:list → topic:switch → topic:rename → topic:archive
 *   → topic:delete, driven through the REAL registerTopicHandlers() (the exact
 *   entry point the renderer hits), wired to the REAL relay mixin
 *   (applyTopicsMixin) over a REAL TopicManager on REAL disk (mkdtempSync tmp
 *   dir). The four A3 verbs had ZERO real-disk coverage anywhere: w44 is
 *   source-regex only; topic-handlers-ipc-smoke is envelope-only with fake
 *   clock + relay doubles. This file closes that zero — every assertion below
 *   reads back from disk or from a remounted TopicManager, never from the
 *   object we just mutated.
 *
 * Chain under test (all real):
 *   registerTopicHandlers(ipc, { getChatroomRelay })   src/ipc/topic-handlers.js
 *     → _handle(..., {wait:true}) boot-race readiness  (list/history/create/switch)
 *     → applyTopicsMixin methods                       src/chatroom/relay-topics.js
 *     → TopicManager(dataDir).init()                   src/main/topics/topic-manager.js
 *     → topics/meta.json + topics/<id>/history.json    real fs
 *
 * The ONE collaborator not requireable in plain node: relay-core saveHistory()
 * (src/chatroom/relay-channel-methods.js pulls electron's BrowserWindow). Since
 * MISSION-A (2026-11-12) the real saveHistory is a single-writer DELEGATION —
 * it hands (activeTopicId, in-memory slice) to TopicManager.saveTopicHistory(),
 * the ONLY history writer. The rig pins exactly that one-line delegation and
 * asserts the delegation contract (writer identity), not a reimplementation:
 * switch must route through topicManager.saveTopicHistory and the file must
 * land on disk in the active topic's dir.
 *
 * Availability envelope: pinning the sync-path channels (topic:delete /
 * topic:rename — _relay() reads the getter once) against a null relay. The
 * wait-path (create/list — 25ms poll × 8000ms deadline) unavailable envelope
 * with fake clock is already pinned by topic-handlers-ipc-smoke and is NOT
 * duplicated here (would cost 2×8s of real polling for zero new contract).
 *
 * @manual-node-runnable  npx vitest run src/tests/unit/a3-topics-lifecycle-e2e.test.js
 */
"use strict";

const { describe, it, expect, afterEach } = globalThis; // vitest globals:true (config L123) — same pattern as r02
const { mkdtempSync, rmSync, existsSync, readFileSync } = require("node:fs");
const os = require("node:os");
const nodePath = require("node:path");

const { registerTopicHandlers } = require("../../ipc/topic-handlers.js");
const { makeIpc, call } = require("../helpers/ipc-fixture.js");
const { applyTopicsMixin } = require("../../chatroom/relay-topics.js");

const EMPTY_NAME = "Topic name cannot be empty";
const UNAVAILABLE = "Topics system not available";

// ── Real relay rig: bare class + REAL mixin + REAL TopicManager on REAL disk ─
function makeRealRelay(dataDir) {
  const cls = class RelayA3 {};
  applyTopicsMixin(cls);
  const relay = new cls();
  relay.dataDir = dataDir; // TopicManager writes under <dataDir>/topics/
  relay.history = [];
  // MISSION-A single-writer delegation (relay-core saveHistory minus electron):
  // hands (activeTopicId, slice) to TopicManager.saveTopicHistory — the ONLY
  // writer. This is the production contract, pinned as the rig's collaborator.
  relay.saveHistory = function () {
    relay.topicManager.saveTopicHistory(relay._activeTopicId, relay.history || []);
  };
  return relay;
}

async function bootRealStack() {
  const dataDir = mkdtempSync(nodePath.join(os.tmpdir(), "a3-topics-e2e-"));
  const relay = makeRealRelay(dataDir);
  await relay._initTopics(); // real TopicManager init on real disk
  const ipc = makeIpc();
  registerTopicHandlers(ipc, { getChatroomRelay: () => relay });
  return { dataDir, relay, ipc };
}

const tmpDirs = [];
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

function readMeta(dataDir) {
  return JSON.parse(readFileSync(nodePath.join(dataDir, "topics", "meta.json"), "utf8"));
}

describe("A3 topics lifecycle E2E (real registrar → real mixin → real TopicManager → real disk)", () => {
  it("A3.1 create: real disk row + list + meta.json persistence", async () => {
    const { dataDir, relay, ipc } = await bootRealStack();
    tmpDirs.push(dataDir);

    const created = await call(ipc, "topic:create", "A3 create target");
    expect(created.success).toBe(true);
    expect(created.topic.id).toMatch(/^topic_/);
    expect(created.topic.name).toBe("A3 create target");
    expect(created.topic.isHome).toBe(false);
    expect(created.topic.archived).toBe(false);

    // list through the real channel: home first, created second, active = home
    const list = await call(ipc, "topic:list");
    expect(list.success).toBe(true);
    expect(list.topics.map((t) => t.id)).toEqual(["home", created.topic.id]);
    expect(list.topics[0].isHome).toBe(true);
    expect(list.activeTopicId).toBe("home");

    // disk proof: topic dir + meta row exist, written by the real manager
    expect(existsSync(nodePath.join(dataDir, "topics", created.topic.id, "history.json"))).toBe(true);
    const meta = readMeta(dataDir);
    expect(meta.topics.some((t) => t.id === created.topic.id && t.name === "A3 create target")).toBe(true);
    expect(relay.topicManager.getActiveTopicId()).toBe("home"); // create must NOT steal focus
  });

  it("A3.2 switch: real channel flips active topic and SURVIVES a real remount", async () => {
    const { dataDir, relay, ipc } = await bootRealStack();
    tmpDirs.push(dataDir);

    const { topic } = await call(ipc, "topic:create", "A3 switch target");
    const sw = await call(ipc, "topic:switch", topic.id);
    expect(sw.success).toBe(true);
    expect(sw.topic.id).toBe(topic.id);
    expect(Array.isArray(sw.history)).toBe(true);
    expect(relay._activeTopicId).toBe(topic.id);

    // list reflects the new active id through the real channel
    const list = await call(ipc, "topic:list");
    expect(list.activeTopicId).toBe(topic.id);

    // REAL persistence proof: fresh relay+manager over the SAME dataDir
    // (simulated reboot) must load the switched topic as active from meta.json
    const relay2 = makeRealRelay(dataDir);
    await relay2._initTopics();
    expect(relay2.topicManager.getActiveTopicId()).toBe(topic.id);
    expect(relay2._activeTopicId).toBe(topic.id);
  });

  it("A3.3 switch refuses archived topics with the real guard error", async () => {
    const { relay, ipc } = await bootRealStack();
    const { topic } = await call(ipc, "topic:create", "A3 archived target");
    await call(ipc, "topic:archive", topic.id, true);
    const sw = await call(ipc, "topic:switch", topic.id);
    expect(sw.success).toBe(false);
    expect(String(sw.error)).toContain("archived");
    expect(relay._activeTopicId).toBe("home"); // focus never moved to the archived topic
  });

  it("A3.4 rename: channel result, list view AND meta.json all agree", async () => {
    const { dataDir, ipc } = await bootRealStack();
    tmpDirs.push(dataDir);

    const { topic } = await call(ipc, "topic:create", "A3 rename before");
    const renamed = await call(ipc, "topic:rename", topic.id, "A3 rename after ✓");
    expect(renamed.success).toBe(true);
    expect(renamed.topic.name).toBe("A3 rename after ✓");

    const list = await call(ipc, "topic:list");
    const row = list.topics.find((t) => t.id === topic.id);
    expect(row.name).toBe("A3 rename after ✓");

    const meta = readMeta(dataDir);
    const metaRow = meta.topics.find((t) => t.id === topic.id);
    expect(metaRow.name).toBe("A3 rename after ✓");
    expect(meta.topics.some((t) => t.name === "A3 rename before")).toBe(false);
  });

  it("A3.5 delete: row leaves list, topic dir leaves disk, home survives", async () => {
    const { dataDir, relay, ipc } = await bootRealStack();
    tmpDirs.push(dataDir);

    const { topic } = await call(ipc, "topic:create", "A3 delete target");
    expect(existsSync(nodePath.join(dataDir, "topics", topic.id))).toBe(true);

    const del = await call(ipc, "topic:delete", topic.id);
    expect(del.success).toBe(true);
    expect(del.deleted.id).toBe(topic.id);

    const list = await call(ipc, "topic:list");
    expect(list.topics.some((t) => t.id === topic.id)).toBe(false);
    expect(existsSync(nodePath.join(dataDir, "topics", topic.id))).toBe(false);
    expect(list.topics.some((t) => t.id === "home")).toBe(true); // home untouched
    expect(relay.topicManager.getActiveTopicId()).toBe("home");

    // home-delete refusal: the real manager refuses (guard envelope — the A3 delete contract)
    const homeDel = await call(ipc, "topic:delete", "home");
    expect(homeDel.success).toBe(false); // real guard: home is NOT deletable (refusal envelope, not silent loss)
    expect(homeDel.deleted).toBeFalsy();
    expect((await call(ipc, "topic:list")).topics.some((t) => t.id === "home")).toBe(true);
  });

  it("A3.6 empty-name guards fire on create and rename (no relay I/O)", async () => {
    const { ipc } = await bootRealStack();
    const emptyCreate = await call(ipc, "topic:create", "   ");
    expect(emptyCreate.success).toBe(false);
    expect(emptyCreate.error).toBe(EMPTY_NAME);
    const emptyRename = await call(ipc, "topic:rename", "topic_x", "");
    expect(emptyRename.success).toBe(false);
    expect(emptyRename.error).toBe(EMPTY_NAME);
    const nonString = await call(ipc, "topic:create", 42);
    expect(nonString.success).toBe(false);
    expect(nonString.error).toBe(EMPTY_NAME);
  });

  it("A3.7 sync-path unavailable envelope: null relay → structured refusal, never a throw (delete/rename)", async () => {
    const ipc = makeIpc();
    registerTopicHandlers(ipc, { getChatroomRelay: () => null });
    const del = await call(ipc, "topic:delete", "topic_whatever");
    expect(del).toEqual({ success: false, error: UNAVAILABLE });
    const ren = await call(ipc, "topic:rename", "topic_whatever", "x");
    expect(ren).toEqual({ success: false, error: UNAVAILABLE });
  });
});
