/**
 * Topic IPC Handlers — bridges topic:* channels to the ChatroomRelay topic methods.
 *
 * FIX: Previously the renderer invoked "topic:create" etc. (whitelisted in preload)
 * but NO ipcMain.handle was registered, so topic creation silently failed.
 * This wires the channels to the relay's applyTopicsMixin methods.
 */
function registerTopicHandlers(ipcMain, deps) {
  const { getChatroomRelay } = deps;

  // Guard: only register if relay is available
  const _relay = () => {
    try {
      const r = typeof getChatroomRelay === "function" ? getChatroomRelay() : null;
      return r;
    } catch (e) {
      console.error("[Topics] relay unavailable:", e.message);
      return null;
    }
  };

  // Single owner for the boot-race envelope (8 hand-copied guard returns) and
  // for the catch arms, op-tagged so the log stays "[Topics] <op> failed: <msg>".
  // `extra` carries a channel's degraded keys and is spread BETWEEN `success`
  // and `error`, so every envelope keeps its original key order.
  const _UNAVAILABLE = "Topics system not available";
  const _topicFail = (op, e, extra) => {
    console.error(`[Topics] ${op} failed:`, e.message);
    return { success: false, ...extra, error: e.message };
  };

  // ── BOOT RACE FIX (2026-09-04) ─────────────────────────────────────────────
  // main.js fires relay.init() WITHOUT awaiting it, so relay.topicManager is
  // undefined during the first few hundred ms of app life. The renderer's boot
  // sync (TopicSidebar.init -> topic:list -> topic:history) lost that race and
  // got "Topics system not available" -> chatroom rendered EMPTY even though the
  // history sat intact on disk (root cause of "no chat history after restart").
  // Every handler below now WAITS for relay readiness + topicManager first.
  async function _awaitRelayReady(timeoutMs = 8000) {
    const deadline = Date.now() + timeoutMs;
    let r = null;
    // Phase 1: poll for the relay instance (it is assigned synchronously right
    // after IPC registration in main.js, so this normally resolves on tick 1)
    while (!r && Date.now() < deadline) {
      r = _relay();
      if (!r) await new Promise((res) => setTimeout(res, 25));
    }
    // Phase 2: wait for the relay's async init (resolves after _initTopics)
    if (r && typeof r._relayReady?.then === "function") {
      await Promise.race([r._relayReady, new Promise((res) => setTimeout(res, timeoutMs))]);
    }
    // Phase 3: topics are ready only if topicManager exists
    return r && r.topicManager ? r : null;
  }

  // Registers a handler whose only per-channel parts are its body and whether it
  // must await readiness: ready-guard, degraded envelope and catch arm all come
  // from the single owners above.
  function _handle(channel, body, { wait = false } = {}) {
    ipcMain.handle(channel, async (_e, ...args) => {
      const relay = wait ? await _awaitRelayReady() : _relay();
      if (!relay?.topicManager) return { success: false, error: _UNAVAILABLE };
      try {
        return await body(relay, ...args);
      } catch (e) {
        return _topicFail(channel.slice("topic:".length), e);
      }
    });
  }

  ipcMain.handle("topic:list", async () => {
    const relay = await _awaitRelayReady();
    if (!relay?.topicManager) return { success: false, topics: [], activeTopicId: null, error: _UNAVAILABLE };
    try {
      const topics = relay.getTopicsList();
      const activeId = relay._activeTopicId || relay.topicManager.getActiveTopicId();
      return { success: true, topics, activeTopicId: activeId };
    } catch (e) {
      return _topicFail("list", e, { topics: [] });
    }
  });

  ipcMain.handle("topic:history", async (_e, topicId) => {
    const relay = await _awaitRelayReady();
    if (!relay?.topicManager) return { success: false, history: [], error: _UNAVAILABLE };
    try {
      const history = relay.topicManager.loadTopicHistory(topicId);
      return { success: true, history: Array.isArray(history) ? history : [] };
    } catch (e) {
      // loadTopicHistory is sync disk IO — a transient EBUSY/EMFILE can occur
      // right after boot (antivirus / spotlight indexing). One retry before
      // giving up, so a momentary file lock can never blank the chatroom.
      for (let attempt = 1; attempt <= 2; attempt++) {
        await new Promise((res) => setTimeout(res, 150));
        try {
          const history = relay.topicManager.loadTopicHistory(topicId);
          if (Array.isArray(history) && history.length > 0) {
            return { success: true, history };
          }
        } catch (_) {
          /* fall through */
        }
      }
      return _topicFail("history", e, { history: [] });
    }
  });

  // [ROW54 2026-11-21] Rescue-path persistence channel: when a turn renders via
  // _sdRescueNoBubble (no bubble ever existed — first-msg cold path), the normal
  // pipeline (relay-pm-pipeline.js) never persisted it, so the answer vanished on
  // reload. The renderer now invokes THIS channel with the final turn; it is the
  // only writer added, and it delegates to the single history-writer core
  // (loadTopicHistory -> push -> saveTopicHistory) — no normalization/dedup/cap
  // logic is re-implemented here.
  // Body-only via the _handle single owner: ready-guard, unavailable envelope,
  // catch arm and the "[Topics] append-turn failed" log all come from there.
  _handle(
    "topic:append-turn",
    async (relay, topicId, turn) => {
      const _id = typeof topicId === "string" && topicId.trim() ? topicId.trim() : "home";
      if (!turn || typeof turn !== "object" || typeof turn.text !== "string" || !turn.text.trim()) {
        return { success: false, error: "append-turn: empty or invalid turn" };
      }
      // [backlog :303+G 2026-11-29] MAIN-SIDE TOMBSTONE (second line of defence behind the
      // renderer _sdRescueNoBubble guard): loadTopicHistory -> saveTopicHistory mkdirps
      // the topic folder, so an append to a DELETED topic resurrects topics/<id>/ on disk
      // while meta.json no longer lists it. Refuse: if the id is not in meta.topics (and
      // is not HOME), the topic is gone — a deleted topic must stay deleted.
      const _tm = relay.topicManager;
      if (_id !== "home" && (!Array.isArray(_tm.meta.topics) || !_tm.meta.topics.some((t) => t && t.id === _id))) {
        console.warn("[Topics] append-turn refused: topic was deleted (tombstone) — not resurrecting:", _id);
        return { success: false, error: "append-turn: topic no longer exists (deleted)", reason: "topic-deleted" };
      }
      const msgs = relay.topicManager.loadTopicHistory(_id);
      const arr = Array.isArray(msgs) ? msgs : [];
      arr.push({
        role: turn.role || "assistant",
        channel: turn.channel || "ai",
        text: turn.text,
        timestamp: turn.timestamp || Date.now(),
      });
      relay.topicManager.saveTopicHistory(_id, arr);
      return { success: true, count: arr.length };
    },
    { wait: true },
  );

  _handle(
    "topic:create",
    async (relay, name) => {
      const cleaned = typeof name === "string" ? name.trim() : "";
      if (!cleaned) return { success: false, error: "Topic name cannot be empty" };
      const { topic } = await relay.createNewTopic(cleaned);
      return { success: true, topic };
    },
    { wait: true },
  );

  _handle(
    "topic:switch",
    async (relay, topicId) => {
      const result = await relay.switchToTopic(topicId);
      if (result?.error) return { success: false, error: result.error };
      return { success: true, ...result };
    },
    { wait: true },
  );

  _handle("topic:delete", async (relay, topicId) => {
    const result = await relay.deleteTopicById(topicId);
    // A relay that lost its topicManager answers {error} with no `deleted` field.
    // Reporting success:true there turned a failed delete into a silent no-op:
    // the row reappeared on the next render and no caller ever saw the failure (#321).
    if (!result || result.error || !result.deleted) {
      return { success: false, error: (result && result.error) || "Topic was not deleted" };
    }
    return { success: true, deleted: result.deleted };
  });

  _handle("topic:rename", async (relay, topicId, newName) => {
    const cleaned = typeof newName === "string" ? newName.trim() : "";
    if (!cleaned) return { success: false, error: "Topic name cannot be empty" };
    const { topic } = await relay.renameTopicById(topicId, cleaned);
    return { success: true, topic };
  });

  _handle("topic:archive", async (relay, topicId, archived) => {
    const { topic } = await relay.archiveTopicById(topicId, !!archived);
    return { success: true, topic };
  });

  _handle("topic:pin", async (relay, topicId, pinned) => {
    const { topic } = await relay.pinTopicById(topicId, !!pinned);
    return { success: true, topic };
  });
}

module.exports = { registerTopicHandlers };
