import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// [W46 2026-10-18 NUDGE-SAME-TOPIC] Contract tests: a deadline nudge MUST
// re-enter the SAME topic that holds the agent's research trail. The W45-verify
// run proved the bug: freshTopic:true on the nudge spawned a blank topic, the
// agent said "I haven't done any research in this conversation", and all three
// nudged tasks junked out with the placeholder answer "1".

const root = resolve(__dirname, "../../..");
const runner = readFileSync(resolve(root, "evals/gaia-runner.js"), "utf8");
const handlers = readFileSync(resolve(root, "src/ipc/qa-handlers.js"), "utf8");

describe("W46 nudge same-topic contract", () => {
  test("W46a: sendTask accepts opts with topicId", () => {
    expect(runner).toContain("sendTask(ws, message, timeoutMs, opts = {})");
  });

  test("W46b: qaSelfChatRun call honours opts.topicId (reuse beats fresh)", () => {
    expect(runner).toMatch(/freshTopic: \$\{opts\.topicId \? "false" : "true"\}/);
    expect(runner).toMatch(/\.\.\.\(\(\$\{tid\}\) \? \{ topicId: \$\{tid\} \} : \{\}\)/);
  });

  test("W46c: nudge re-enters the phase-1 topic instead of a blank fresh topic", () => {
    expect(runner).toMatch(/sendTask\(ws, \w+, nudgeMs, \{ topicId: qaTopicId \}\)/);
  });

  test("W46d: runner hoists qaTopicId from the renderer response", () => {
    expect(runner).toContain("globalThis.__lastQaTopicId");
  });

  test("W46e: qa-handlers accepts explicit topicId (reuse path)", () => {
    expect(handlers).toContain("payload.topicId");
    expect(handlers).toContain("!payload.topicId"); // freshTopic suppressed on reuse
  });

  test("W46f: qa-handlers tags qaTopicId onto the response for callers", () => {
    expect(handlers).toContain("response.qaTopicId = freshTopicId");
  });
});
