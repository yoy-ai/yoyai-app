// [W44 2026-10-17 FRESH-TOPIC ISOLATION] regression tests
// Root cause: qa-self-chat-run sends every task into the SAME relay session,
// so eval answers were contaminated by earlier tasks/runs ("verified earlier
// this session", "solved twice today" — see gaia-2026-10-17T09-24-51.json notes).
// W44: payload.freshTopic=true → each task gets its own topic; relay binds via
// messageData.topicId passthrough (relay.js line 2073).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const here = resolve(import.meta.dirname);
const qaSrc = readFileSync(resolve(here, "../../ipc/qa-handlers.js"), "utf8");
const runnerSrc = readFileSync(resolve(here, "../../../evals/gaia-runner.js"), "utf8");

describe("W44 fresh-topic isolation (cross-run memory contamination)", () => {
  it("W1109: qa handler retains bounded error trail after observability fix", () => {
    expect(qaSrc).toContain("function logError(code, err)");
    expect(qaSrc).toContain("qa_fresh_topic_create");
  });

  it("C1: runQaSelfChat reads payload.freshTopic flag", () => {
    // W46 supersedes: explicit payload.topicId (nudge re-entry) suppresses fresh.
    expect(qaSrc).toContain("const wantFreshTopic = !!payload.freshTopic && !payload.topicId;");
  });

  it("C2: creates a fresh topic via relay topicManager.createTopic", () => {
    expect(qaSrc).toContain("tm.createTopic(\`qa-eval-\${Date.now()}\`)");
  });

  it("C3: every receiveMessage branch passes topicId + _boundTopicId when fresh", () => {
    const n =
      qaSrc.match(/\.\.\.\(freshTopicId \? \{ topicId: freshTopicId, _boundTopicId: freshTopicId \} : \{\}\)/g) || [];
    expect(n.length).toBeGreaterThanOrEqual(3);
  });

  it("C4: cleanup deletes the fresh topic after the task (best-effort)", () => {
    expect(qaSrc).toContain("deleteTopic(freshTopicId)");
  });

  it("C5: gaia-runner sends freshTopic:true so eval tasks are isolated", () => {
    // W46: runner threads opts.topicId — freshTopic only when NOT re-entering.
    expect(runnerSrc).toMatch(/freshTopic: \$\{opts\.topicId \? "false" : "true"\}/); // W48: fresh unless re-entering a topic
  });

  it("C6: fresh-topic telemetry event for observability", () => {
    expect(qaSrc).toContain("qa_self_chat_fresh_topic");
  });

  it("C7: relay topicId passthrough contract still present (relay-pm family, C58 migration)", () => {
    // [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
    const relaySrc = readFileSync(resolve(here, "../../chatroom/relay.js"), "utf8");
    const pmRoutingSrc = readFileSync(resolve(here, "../../chatroom/relay-pm-routing.js"), "utf8"); // C58: topic-binding zone migrated byte-verbatim
    expect(relaySrc + "\n" + pmRoutingSrc).toContain("messageData._boundTopicId || messageData.topicId");
    expect(pmRoutingSrc).toContain("messageData._boundTopicId || messageData.topicId"); // binding now lives in the part
  });
});
