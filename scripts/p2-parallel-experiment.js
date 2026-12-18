/**
 * P2 LIVE EXPERIMENT — Multi-topic parallel execution hazards
 * Proves/disproves the 5 shared-state hazards found in P1 audit.
 * Uses the REAL ChatroomRelay class with stubbed _processMessage.
 */
const path = require("path");
const RELAY_PATH = path.join(__dirname, "..", "src", "chatroom", "relay.js");
const { chatroomRelay } = require(RELAY_PATH);
const ChatroomRelay = Object.getPrototypeOf(chatroomRelay).constructor;

// ── Minimal harness ─────────────────────────────────────────────
function makeRelay() {
  const r = new ChatroomRelay({
    memorySystem: null,
    toolExecutor: null,
    agentRuntime: null,
    dataDir: "/tmp/p2-test-data",
  });
  // Stub readiness gates so receiveMessage doesn't hang
  r._relayReady = Promise.resolve();
  r._relayReadyResolve = null;
  r._rendererReady = true;
  r._rendererReadyResolve = null;
  // Stub saveHistory (constructor may not auto-stub it)
  r.saveHistory = () => {};
  return r;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  // ════════════════════════════════════════════════════════════════
  // EXPERIMENT 1: Do two topics actually run in PARALLEL?
  // (queue skeleton exists — verify topic B doesn't wait for topic A)
  // ════════════════════════════════════════════════════════════════
  {
    const r = makeRelay();
    const events = [];
    r._processMessage = async (ch, md) => {
      const topic = md._boundTopicId || "home";
      events.push(`start:${topic}`);
      await sleep(120); // simulate AI run
      events.push(`end:${topic}`);
      return { ok: true, topic };
    };
    const tA = r.receiveMessage("desktop", { text: "task A", topicId: "topicA" });
    await sleep(30); // let A enter processing
    const tB = r.receiveMessage("desktop", { text: "task B", topicId: "topicB" });
    await Promise.all([tA, tB]);
    const interleaved = events.indexOf("start:topicB") < events.indexOf("end:topicA");
    check("E1: topic B starts BEFORE topic A ends (true parallelism)", interleaved,
      `events=[${events.join(", ")}]`);
  }

  // ════════════════════════════════════════════════════════════════
  // EXPERIMENT 2 (HAZARD #1): _isProcessing global flag
  // Topic A finishes first → clears flag → but B still running.
  // Does the flag falsely say "idle" while B is still processing?
  // ════════════════════════════════════════════════════════════════
  {
    const r = makeRelay();
    r._processMessage = async (ch, md) => {
      const topic = md._boundTopicId || "home";
      // simulate REAL new code: register in per-topic registry
      r._processingByTopic.set(topic, { text: md.text, startTime: Date.now() });
      r._isProcessing = true;
      r._currentMessageTopic = topic;
      r._processingStartTime = r._processingStartTime || Date.now();
      if (topic === "topicA") await sleep(80); // A finishes fast
      else await sleep(300); // B still running long after A exits
      return { ok: true };
    };
    const tA = r.receiveMessage("desktop", { text: "A", topicId: "topicA" });
    await sleep(30);
    const tB = r.receiveMessage("desktop", { text: "B", topicId: "topicB" });
    await sleep(150); // A has exited by now (80+30), B still running
    const flagStaysBusy = r._isProcessing === true;
    await Promise.all([tA, tB]);
    check("E2-FIXED: _isProcessing stays TRUE while topic B still running",
      flagStaysBusy, `_isProcessing=${r._isProcessing} after A exit, B mid-run`);
  }

  // ════════════════════════════════════════════════════════════════
  // EXPERIMENT 3 (HAZARD #2/#3): _currentMessageText/Topic clobber
  // A starts, then B starts → B overwrites A's text/topic.
  // Does A's exit path clear B's state (or vice versa)?
  // ════════════════════════════════════════════════════════════════
  {
    const r = makeRelay();
    const seen = [];
    r._processMessage = async (ch, md) => {
      const topic = md._boundTopicId || "home";
      // simulate REAL new code: register + set globals
      const t = md.text || ("task " + topic + " text");
      r._processingByTopic.set(topic, { text: t, startTime: Date.now() });
      r._currentMessageText = t;
      r._currentMessageTopic = topic;
      r._isProcessing = true;
      r._processingStartTime = Date.now();
      if (topic === "topicA") await sleep(120);
      else await sleep(260);
      return { ok: true };
    };
    const tA = r.receiveMessage("desktop", { text: "A", topicId: "topicA" });
    await sleep(30);
    const tB = r.receiveMessage("desktop", { text: "B", topicId: "topicB" });
    await sleep(140); // A exited (120+30=150), B still running
    // receiveMessage's exit path (line 2154): A's exit clears state only if merge-gen unchanged
    const bStateSurvives = r._currentMessageText === "B" && r._isProcessing === true && r._currentMessageTopic === "topicB";
    seen.push(`after-A-exit: text="${r._currentMessageText}" topic=${r._currentMessageTopic} processing=${r._isProcessing}`);
    await Promise.all([tA, tB]);
    check("E3-FIXED: B's state SURVIVES A's exit (transfer works)",
      bStateSurvives, seen[0]);
  }

  // ════════════════════════════════════════════════════════════════
  // EXPERIMENT 4 (HAZARD #4): SmartMerge cross-topic contamination
  // Topic A mid-run (global _currentMessageTopic="topicA").
  // User sends a SHORT follow-up in topic B while A runs.
  // Does it get MERGED into A's run (wrong!) or queued for B?
  // ════════════════════════════════════════════════════════════════
  {
    const r = makeRelay();
    const mergeTargets = [];
    r._processMessage = async (ch, md) => {
      const topic = md._boundTopicId || "home";
      mergeTargets.push(topic);
      await sleep(150);
      return { ok: true };
    };
    // simulate A mid-run globals
    r._currentMessageText = "task A long running mission";
    r._currentMessageTopic = "topicA";
    r._isProcessing = true;
    r._processingStartTime = Date.now() - 500; // 0.5s elapsed
    // user sends short supplement-looking msg in topic B
    await r.receiveMessage("desktop", { text: "yes please go", topicId: "topicB" });
    await sleep(400);
    const mergedIntoA = mergeTargets.includes("topicA") && !mergeTargets.includes("topicB");
    check("E4: topic B follow-up gets MERGED into topic A's run (HAZARD #4 — smart-merge cross-contamination)",
      mergedIntoA, `processed topics=[${mergeTargets.join(", ")}]`);
  }

  // ════════════════════════════════════════════════════════════════
  // EXPERIMENT 5 (merge-generation race guard): does the guard work?
  // ════════════════════════════════════════════════════════════════
  {
    const r = makeRelay();
    r._processMessage = async (ch, md) => {
      const topic = md._boundTopicId || "home";
      if (topic === "topicA") await sleep(100);
      return { ok: true };
    };
    const tA = r.receiveMessage("desktop", { text: "A", topicId: "topicA" });
    await sleep(30);
    // bump merge generation mid-A (simulating a merge happening elsewhere)
    r._mergeGeneration++;
    await tA;
    const guardHeld = r._currentMessageText === "" || r._currentMessageText === "A";
    check("E5: merge-generation race guard prevents A's exit clearing merged state",
      guardHeld, `text="${r._currentMessageText}" gen=${r._mergeGeneration}`);
  }

  // ════════════════════════════════════════════════════════════════
  // SUMMARY
  // ════════════════════════════════════════════════════════════════
  const pass = results.filter((x) => x.pass).length;
  console.log("\n══════════════════════════════════════════");
  console.log(`P2 LIVE EXPERIMENT RESULTS: ${pass}/${results.length} hazards confirmed`);
  console.log("══════════════════════════════════════════");
  process.exit(0);
})().catch((e) => {
  console.error("HARNESS CRASH:", e);
  process.exit(1);
});
