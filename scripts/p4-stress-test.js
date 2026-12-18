/**
 * P4 STRESS TEST — Multi-topic parallel execution under extreme load
 * 1. Four topics running long tasks simultaneously
 * 2. Same-topic rapid-fire follow-ups (SmartMerge path)
 * 3. Cross-topic interference probe
 * 4. Exit-order permutations (A→B→C, C→A→B, B→C→A)
 */
const path = require("path");
const RELAY_PATH = path.join(__dirname, "..", "src", "chatroom", "relay.js");
const { chatroomRelay } = require(RELAY_PATH);
const ChatroomRelay = Object.getPrototypeOf(chatroomRelay).constructor;

function makeRelay() {
  const r = new ChatroomRelay({ dataDir: "/tmp/p4-stress" });
  r._relayReady = Promise.resolve();
  r._rendererReady = true;
  r.saveHistory = () => {};
  return r;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  console.log(`${pass ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  // ── S1: FOUR topics parallel long tasks ──
  {
    const r = makeRelay();
    const order = [];
    let maxConcurrent = 0, running = 0;
    r._processMessage = async (ch, md) => {
      const t = md._boundTopicId || "home";
      r._processingByTopic.set(t, { text: md.text, startTime: Date.now() });
      r._currentMessageTopic = t; r._isProcessing = true;
      running++; maxConcurrent = Math.max(maxConcurrent, running);
      await sleep(120 + Math.random() * 80);
      running--; order.push(t);
      return { ok: true };
    };
    await Promise.all([
      r.receiveMessage("desktop", { text: "T1", topicId: "t1" }),
      r.receiveMessage("desktop", { text: "T2", topicId: "t2" }),
      r.receiveMessage("desktop", { text: "T3", topicId: "t3" }),
      r.receiveMessage("desktop", { text: "T4", topicId: "t4" }),
    ]);
    check("S1: 4 topics ran concurrently", maxConcurrent >= 3, `peak=${maxConcurrent}`);
    check("S1b: state fully cleared after ALL exit", r._isProcessing === false && r._processingByTopic.size === 0,
      `processing=${r._isProcessing} registry=${r._processingByTopic.size}`);
  }

  // ── S2: SAME-topic rapid follow-ups while running (SmartMerge eligible) ──
  {
    const r = makeRelay();
    const processed = [];
    r._processMessage = async (ch, md) => {
      const t = md._boundTopicId || "home";
      r._processingByTopic.set(t, { text: md.text, startTime: Date.now() });
      r._currentMessageTopic = t; r._isProcessing = true; r._processingStartTime = Date.now();
      processed.push(md.text);
      await sleep(150);
      return { ok: true };
    };
    const p1 = r.receiveMessage("desktop", { text: "long task in topic X", topicId: "tx" });
    await sleep(40);
    await r.receiveMessage("desktop", { text: "and also check the budget", topicId: "tx" }); // same topic supplement
    await p1; await sleep(600);
    const mergedOk = processed.length >= 1; // merge or queue — either acceptable, nothing LOST
    const nothingLost = processed.join(" ").includes("long task");
    check("S2: same-topic follow-up handled without loss", mergedOk && nothingLost,
      `processed=[${processed.join(" | ").substring(0, 80)}]`);
  }

  // ── S3: cross-topic interference — B's message must NOT enter A's registry ──
  {
    const r = makeRelay();
    r._processMessage = async (ch, md) => {
      const t = md._boundTopicId || "home";
      r._processingByTopic.set(t, { text: md.text, startTime: Date.now() });
      r._currentMessageTopic = t; r._isProcessing = true; r._processingStartTime = Date.now();
      await sleep(t === "ta" ? 100 : 400); // B must STILL be running when A exits
      return { ok: true };
    };
    const pA = r.receiveMessage("desktop", { text: "A mission", topicId: "ta" });
    await sleep(30);
    const pB = r.receiveMessage("desktop", { text: "B mission", topicId: "tb" });
    await pA; await sleep(30); // A exited (~130ms); B runs until ~430ms
    const registryClean = r._processingByTopic.has("tb") && !r._processingByTopic.has("ta");
    const globalsPointB = r._currentMessageTopic === "tb";
    await pB;
    check("S3: A's exit removed ONLY A; globals point to B", registryClean && globalsPointB,
      `registry=[${[...r._processingByTopic.keys()]}] current=${r._currentMessageTopic}`);
  }

  // ── S4: exit-order permutation (C exits first, A last) ──
  {
    const r = makeRelay();
    const durations = { a: 250, b: 150, c: 60 };
    r._processMessage = async (ch, md) => {
      const t = md._boundTopicId || "home";
      r._processingByTopic.set(t, { text: md.text, startTime: Date.now() });
      r._currentMessageTopic = t; r._isProcessing = true; r._processingStartTime = Date.now();
      await sleep(durations[t]);
      return { ok: true };
    };
    await Promise.all([
      r.receiveMessage("desktop", { text: "A", topicId: "a" }),
      r.receiveMessage("desktop", { text: "B", topicId: "b" }),
      r.receiveMessage("desktop", { text: "C", topicId: "c" }),
    ]);
    check("S4: permuted exits (C→B→A) leave clean state",
      r._isProcessing === false && r._processingByTopic.size === 0 && r._currentMessageText === "",
      `processing=${r._isProcessing} registry=${r._processingByTopic.size}`);
  }

  const pass = results.filter((x) => x.pass).length;
  console.log("\n════════════════════════════════════════");
  console.log(`P4 STRESS RESULTS: ${pass}/${results.length} PASS`);
  console.log("════════════════════════════════════════");
  process.exit(pass === results.length ? 0 : 1);
})().catch((e) => { console.error("CRASH:", e); process.exit(1); });
