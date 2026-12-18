/**
 * A3 #321 — failing-on-parent regression pin: topic:delete must propagate a
 * backend refusal instead of reporting a phantom success.
 *
 * Root cause: src/ipc/topic-handlers.js registered "topic:delete" with a blind
 * spread of the backend envelope:
 *
 *     const result = await relay.deleteTopicById(topicId);
 *     return { success: true, deleted: result.deleted };
 *
 * When the relay lost its topicManager, deleteTopicById answers {error} with no
 * `deleted` field. That still produced {success:true, deleted:undefined}, so the
 * renderer's catch arm never ran: the row reappeared on the next render and the
 * delete was a silent no-op that no caller could ever detect (#321).
 *
 * Fix (src/ipc/topic-handlers.js): refuse the envelope unless the backend
 * actually reports a deletion.
 *
 *     if (!result || result.error || !result.deleted) {
 *       return { success: false, error: (result && result.error) || "Topic was not deleted" };
 *     }
 *
 * RED on parent da9b78c6f (blind spread => test 1 and 2 fail).
 * GREEN after the fix (both refusals surface, success path unchanged).
 *
 * The relay below must carry a truthy `topicManager`: the handler's boot-race
 * guard short-circuits to "Topics system not available" when it is missing, and
 * that guard would otherwise mask the very body under test.
 */
const path = require("path");
const MODULE_PATH = path.resolve(__dirname, "../../ipc/topic-handlers.js");
const { registerTopicHandlers } = require(MODULE_PATH);
const { makeIpc, call } = require("../helpers/ipc-fixture.js");

function makeRelay(overrides) {
  const relay = {
    // Handler guard requires a live topicManager, otherwise it answers the
    // "unavailable" envelope before reaching the delete body.
    topicManager: {},
    calls: { deleteTopicById: [] },
    async deleteTopicById(id) {
      this.calls.deleteTopicById.push(id);
      return { deleted: 3 };
    },
  };
  return Object.assign(relay, overrides);
}

describe("A3 #321: topic:delete error propagation (red on parent, green on fix)", () => {
  test("refused delete (backend {error}) must NOT answer success:true", async () => {
    const ipc = makeIpc();
    const relay = makeRelay({
      async deleteTopicById(id) {
        this.calls.deleteTopicById.push(id);
        return { error: "Topic not found: gone-1" };
      },
    });
    registerTopicHandlers(ipc, { getChatroomRelay: () => relay });

    const res = await call(ipc, "topic:delete", "gone-1");
    expect(relay.calls.deleteTopicById).toEqual(["gone-1"]);
    expect(res.success).toBe(false);
    expect(res.error).toBe("Topic not found: gone-1");
  });

  test("refused delete (topicManager lost) must NOT answer success:true", async () => {
    const ipc = makeIpc();
    const relay = makeRelay({
      async deleteTopicById(id) {
        this.calls.deleteTopicById.push(id);
        return { error: "topicManager unavailable" };
      },
    });
    registerTopicHandlers(ipc, { getChatroomRelay: () => relay });

    const res = await call(ipc, "topic:delete", "any-1");
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/topicManager/i);
  });

  test("successful delete keeps answering {success:true, deleted}", async () => {
    const ipc = makeIpc();
    const relay = makeRelay();
    registerTopicHandlers(ipc, { getChatroomRelay: () => relay });

    const res = await call(ipc, "topic:delete", "ok-1");
    expect(res).toEqual({ success: true, deleted: 3 });
  });
});
