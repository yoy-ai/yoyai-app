// [backlog :303 / T13-F] app:rescue-render-cross-topic-delivery — guard teeth.
// Alive defect (live 2026-11-29 00:41, build 4eb3359ca): a reply to a HOME question was
// written INTO topic A's bubble and persisted into topic A's history because the stream-done
// callback rendered into whatever view was on screen. These assertions fail on the pristine
// tree and pass only with the origin-topic handoff in place.
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "../../renderer/js/index-inline-stream-done.js"), "utf8");

describe("stream-done origin-topic handoff (backlog :303)", () => {
  it("declares the handoff owner", () => {
    expect(SRC).toContain("function _sdHandoffForeignTopicDone(data, _originTopic, _activeTopic) {");
  });

  it("guards on the stream's ORIGIN topic from the payload, not a re-derived active topic", () => {
    // data.topicId is the receive-time bound origin (relay-receivemessage-methods.js:279-280
    // -> relay-pm-routing.js:47). The guard must read the payload field.
    expect(SRC).toContain("const _sdOriginTopic = data.topicId || null;");
    expect(SRC).toContain(
      'const _sdActiveTopic = (window.TopicSidebar && window.TopicSidebar._activeTopicId) || "home";',
    );
    expect(SRC).toContain("if (_sdOriginTopic && _sdOriginTopic !== _sdActiveTopic) {");
    expect(SRC).toContain("_sdHandoffForeignTopicDone(data, _sdOriginTopic, _sdActiveTopic);");
  });

  it("the early return happens BEFORE any DOM finalize / rescue render", () => {
    const guardAt = SRC.indexOf("_sdHandoffForeignTopicDone(data, _sdOriginTopic, _sdActiveTopic);");
    const finalizeAt = SRC.indexOf("_sdFinalizeStreamBubble(data);");
    const rescueAt = SRC.indexOf("_sdRescueNoBubble(_activeBubble, _finalText, data);");
    expect(guardAt).toBeGreaterThan(-1);
    expect(finalizeAt).toBeGreaterThan(guardAt);
    expect(rescueAt).toBeGreaterThan(guardAt);
  });

  it("the early return happens AFTER the double-fire / responseId dedup registration", () => {
    const dedupAt = SRC.indexOf("if (_sdSuppressDuplicateDone(data)) return;");
    const guardAt = SRC.indexOf("_sdHandoffForeignTopicDone(data, _sdOriginTopic, _sdActiveTopic);");
    expect(dedupAt).toBeGreaterThan(-1);
    expect(guardAt).toBeGreaterThan(dedupAt);
  });

  it("does NOT persist in the handoff — the pipeline owns origin persistence", () => {
    // relay-pm-pipeline.js:292-302 writes saveTopicHistory(_requestTopicId) whenever the
    // user switched mid-flight. A second append here would double-write the same turn.
    const start = SRC.indexOf("function _sdHandoffForeignTopicDone(");
    const end = SRC.indexOf("function _sdRescueNoBubble(");
    const body = SRC.slice(start, end);
    expect(body).not.toContain("topic:append-turn");
  });

  it("buffers into the same per-topic buffer the chunk path flushes", () => {
    const start = SRC.indexOf("function _sdHandoffForeignTopicDone(");
    const end = SRC.indexOf("function _sdRescueNoBubble(");
    const body = SRC.slice(start, end);
    expect(body).toContain("window._topicStreamBuffers[_originTopic]");
    expect(body).toContain("_buf.done = true;");
  });

  it("leaves the ROW54 rescue persistence seam untouched", () => {
    expect(SRC).toContain('.invoke("topic:append-turn", data.topicId || "home", {');
  });
});
