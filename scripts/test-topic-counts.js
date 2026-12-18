#!/usr/bin/env node
// Test: topic messageCount reconciliation.
// Proves that listTopics() reports TRUTHFUL counts from actual history files,
// even when meta.messageCount is stale/zeroed (the reported bug: HOME 334 -> 0).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { TopicManager } = require(path.join(__dirname, "..", "src", "main", "topics", "topic-manager"));

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("  ✅ " + msg); } else { fail++; console.log("  ❌ " + msg); } };

(async () => {
  // Isolated temp data dir — never touches real config.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "topic-count-test-"));
  const tm = await new TopicManager(dir).init();

  // 1) Create a topic; set meta.messageCount to 0 (simulating the stale bug),
  //    but write 5 real messages to its history file.
  const t = await tm.createTopic("Project Alpha");
  const topicObj = t.topic || t;
  const hf = tm._historyFile(topicObj.id);
  fs.writeFileSync(hf, JSON.stringify({
    messages: [1,2,3,4,5].map(n => ({ role: "user", text: "msg"+n, timestamp: n })),
  }), "utf8");
  // Force stale meta count = 0 (simulates saveHistory() path not updating meta).
  const found = tm.meta.topics.find(x => x.id === topicObj.id);
  found.messageCount = 0;
  tm._saveMeta();

  // 2) listTopics() must now report 5, not 0 — and persist it back to meta.
  const list = tm.listTopics();
  const alpha = list.find(x => x.id === topicObj.id);
  assert(alpha.messageCount === 5, `stale 0 count reconciled to real 5 (got ${alpha.messageCount})`);
  assert(tm.meta.topics.find(x => x.id === topicObj.id).messageCount === 5, "reconciled count persisted to meta");

  // 3) Home count reflects real history (HOME exists but may be empty).
  const home = list.find(x => x.isHome);
  assert(typeof home.messageCount === "number", `HOME count is a number (got ${home.messageCount})`);

  // 4) A second topic with real messages reports correctly (no cross-contamination).
  const t2 = await tm.createTopic("Project Beta");
  const topicObj2 = t2.topic || t2;
  const hf2 = tm._historyFile(topicObj2.id);
  fs.writeFileSync(hf2, JSON.stringify({
    messages: [1,2,3].map(n => ({ role: "assistant", text: "resp"+n, timestamp: n })),
  }), "utf8");
  const list2 = tm.listTopics();
  const beta = list2.find(x => x.id === topicObj2.id);
  assert(beta.messageCount === 3, `second topic count correct (got ${beta.messageCount})`);

  // 5) Idempotent — calling twice doesn't change already-correct counts.
  const before = tm.meta.topics.find(x => x.id === topicObj.id).messageCount;
  tm.listTopics();
  const after = tm.meta.topics.find(x => x.id === topicObj.id).messageCount;
  assert(before === after, "reconciliation is idempotent (no drift)");

  // 6) Sorting still puts HOME first.
  const ordered = tm.listTopics();
  assert(ordered[0].isHome === true, "HOME still sorted first");

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("TEST CRASH:", e); process.exit(1); });
