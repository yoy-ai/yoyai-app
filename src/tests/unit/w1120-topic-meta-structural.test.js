/**
 * w1120-topic-meta-structural.test.js
 *
 * REGRESSION for the 2026-11-20 launch finding (P0 T1):
 *   "[Topics] Topic system init failed: Cannot read properties of undefined (reading 'find')"
 *   "[Snapshot] canonical topic history unavailable; legacy chat_history.json fallback disabled"
 *   "[History] topicManager unavailable — legacy chatHistory fallback engaged (save): profile/chat_history.json"
 *
 * A meta.json that PARSES but has no `topics` array reached `this.meta.topics.find(...)` in _ensureHomeTopic and
 * threw. Topic init then aborted, and an uninitialised topic manager writes history to the legacy profile file that
 * the next boot does not read — the "restart shows old conversations" bug, caused by a file rather than a user.
 *
 * Valid JSON is not a valid meta. _coerceMetaShape must never throw and must always yield a usable meta.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const SRC_PATH = path.join(REPO, "src/main/topics/topic-manager.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");

// The class requires electron-bound modules at import time, so load only the pure helper it exposes.
const TopicManager = require(SRC_PATH).TopicManager;

function coerce(parsed) {
  const tm = Object.create(TopicManager.prototype);
  return tm._coerceMetaShape(parsed);
}

test("S1: a meta.json missing topics is repaired, not fatal", () => {
  const { meta, changed, reason } = coerce({ activeTopicId: "home" });
  assert.equal(changed, true);
  assert.ok(Array.isArray(meta.topics), "topics must be an array after coercion");
  assert.equal(meta.activeTopicId, "home", "a valid activeTopicId must be preserved");
  assert.match(reason, /topics/);
});

test("S2: every malformed shape from a crash or an older schema yields usable meta", () => {
  const cases = [null, undefined, [], "string", 42, {}, { topics: null }, { topics: "home" }, { topics: {} }];
  for (const c of cases) {
    const { meta } = coerce(c);
    assert.ok(Array.isArray(meta.topics), `topics not an array for ${JSON.stringify(c)}`);
    assert.equal(typeof meta.activeTopicId, "string");
    assert.ok(meta.activeTopicId.length > 0);
    // the property that actually crashed: .find must be callable
    assert.doesNotThrow(() => meta.topics.find((t) => t.id === "home"));
  }
});

test("S3: topics without a string id are dropped, valid ones survive", () => {
  const { meta, changed } = coerce({
    activeTopicId: "home",
    topics: [{ id: "home", name: "Home" }, { name: "no id" }, null, { id: 7 }, { id: "work", name: "Work" }],
  });
  assert.equal(changed, true);
  assert.deepEqual(meta.topics.map((t) => t.id), ["home", "work"]);
});

test("S4: a well-formed meta is left byte-identical", () => {
  const good = {
    activeTopicId: "home",
    topics: [{ id: "home", name: "Home" }],
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const { meta, changed } = coerce(JSON.parse(JSON.stringify(good)));
  assert.equal(changed, false, "a valid meta must not be rewritten");
  assert.deepEqual(meta, good);
});

test("S5: _loadMeta validates structure before returning (static guard on the call site)", () => {
  assert.match(SRC, /_coerceMetaShape\(parsed\)/, "_loadMeta must run the structural coercion");
  // The unsafe shape was `this.meta = JSON.parse(readFileSync(...))` — accepting any parseable value as meta.
  assert.equal(
    /this\.meta\s*=\s*JSON\.parse\(\s*boundary\.read\(/.test(SRC),
    false,
    "meta must not be assigned straight from JSON.parse — it must pass through _coerceMetaShape first",
  );
});
