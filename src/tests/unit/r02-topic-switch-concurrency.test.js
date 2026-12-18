/**
 * R02 pass-2 regression: topic-switch late arrivals + concurrent writers.
 * Contract (R02 acceptance):
 *   1. LATE ARRIVAL ROUTING — an assistant response bound to topic A at
 *      receive-time must land in topic A's history file even if the user
 *      switched to topic B before the response arrived. Cross-topic
 *      contamination is the failure mode (the "9/24 AI-Provider black-hole").
 *   2. CONCURRENT WRITERS — two parallel saveTopicHistory() calls with
 *      partial in-memory arrays must MERGE, not overwrite each other.
 *      Empty-write guard: [] must never wipe a non-empty disk history.
 */
const { describe, test, expect, beforeEach, afterEach } = globalThis;

const os = require("os");
const fs = require("fs");
const path = require("path");

const vm = require("vm");

function loadModule(rel) {
  const modPath = path.join(__dirname, rel);
  const source = fs.readFileSync(modPath, "utf8");
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (request) => {
      if (request === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
      if (request.startsWith(".")) return require(path.join(path.dirname(modPath), request));
      return require(request);
    },
    __dirname: path.dirname(modPath),
    __filename: modPath,
    console,
    process,
    Buffer,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortSignal,
  };
  vm.runInNewContext(source, sandbox, { filename: modPath });
  return sandbox.module.exports;
}

const { applyChannelMethods } = loadModule("../../chatroom/relay-channel-methods.js");
const { applyTopicsMixin } = loadModule("../../chatroom/relay-topics.js");
// TopicManager is a plain class — load it directly (it only needs fs + logger).
const { TopicManager } = require("../../main/topics/topic-manager.js");

function makeHarness(dataDir) {
  function H() {
    this.dataDir = dataDir;
    this.topicManager = null;
    this._activeTopicId = "home";
    this.history = [];
    this.config = { personality: { aiName: "TestAI" } };
    // _sendRuntimeResponse broadcasts to the desktop window — stub it.
    this.broadcastToDesktop = async () => {};
  }
  applyChannelMethods(H.prototype);
  applyTopicsMixin(H); // mixin takes the CLASS (it sets cls.prototype itself)
  return new H();
}

describe("R02 pass-2: topic-switch late arrivals + concurrent writers", () => {
  let dir;
  let h;
  let tm;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "r02-p2-"));
    h = makeHarness(dir);
    tm = new TopicManager(dir);
    await tm.init();
    h.topicManager = tm;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const readTopicFile = (id) => JSON.parse(fs.readFileSync(tm._historyFile(id), "utf8"));

  test("LATE-ARRIVAL: response bound to topic A lands in A, not in switched-to topic B", async () => {
    // Create topic B (a real topic with createdAt — matches production shape)
    const topicB = await tm.createTopic("Project B");
    const tidB = topicB.id;

    // ── Simulate the receive-time binding exactly as relay.js does ──
    // 1. User message arrives while topic A (home) is active
    const _requestTopicId = "home";
    const _requestHistoryRef = tm.loadTopicHistory(_requestTopicId);
    _requestHistoryRef.push({
      role: "user",
      channel: "telegram",
      text: "fix the login bug",
      timestamp: Date.now(),
      _eventId: "telegram:9001",
    });

    // 2. User switches to topic B WHILE the AI is still generating.
    //    switchToTopic saves A, loads B into this.history.
    h.history = _requestHistoryRef;
    await h.switchToTopic(tidB);
    expect(h._activeTopicId).toBe(tidB);

    // 3. The late AI response arrives. Correct call sites pass the
    //    receive-time-bound ref + topicId — this is the contract.
    await h._sendRuntimeResponse("Login bug fixed in commit abc123.", {
      historyRef: _requestHistoryRef,
      topicId: _requestTopicId,
    });

    // 4. Verify routing: response + user msg live in topic A (home),
    //    topic B stays clean of the exchange.
    const homeSaved = readTopicFile("home");
    const homeTexts = homeSaved.messages.map((m) => m.text);
    expect(homeTexts).toContain("fix the login bug");
    expect(homeTexts).toContain("Login bug fixed in commit abc123.");

    const bSaved = readTopicFile(tidB);
    const bTexts = bSaved.messages.map((m) => m.text);
    expect(bTexts).not.toContain("Login bug fixed in commit abc123.");
    expect(bTexts).not.toContain("fix the login bug");
  });

  test("CONCURRENT: two parallel partial saves MERGE — neither side loses messages", () => {
    // Seed topic with a base message (writer 0 already flushed it)
    tm.saveTopicHistory("home", [{ role: "user", text: "base question", timestamp: Date.now() - 60000 }]);

    // Writer 1 snapshot BEFORE writer 2's message existed, and vice versa —
    // the classic parallel-request stale-ref race.
    const t = Date.now();
    const writer1 = [
      { role: "user", text: "base question", timestamp: t - 60000 },
      { role: "assistant", text: "writer-1 answer", timestamp: t - 1000 },
    ];
    const writer2 = [
      { role: "user", text: "base question", timestamp: t - 60000 },
      { role: "assistant", text: "writer-2 answer", timestamp: t - 500 },
    ];

    // Both flush "simultaneously" (sync calls back-to-back — same tick)
    tm.saveTopicHistory("home", writer1);
    tm.saveTopicHistory("home", writer2);

    const saved = readTopicFile("home");
    const texts = saved.messages.map((m) => m.text);
    expect(texts).toContain("base question");
    expect(texts).toContain("writer-1 answer"); // writer 1 not overwritten
    expect(texts).toContain("writer-2 answer"); // writer 2 not lost
  });

  test("EMPTY-GUARD: parallel [] save never wipes a non-empty topic", () => {
    // Real content on disk
    tm.saveTopicHistory("home", [{ role: "user", text: "precious history", timestamp: Date.now() }]);

    // A stale/empty ref tries to flush (empty-boot race)
    tm.saveTopicHistory("home", []);

    const saved = readTopicFile("home");
    expect(saved.messages.length).toBeGreaterThan(0);
    expect(saved.messages.map((m) => m.text)).toContain("precious history");
  });

  test("DEDUP-ACROSS-WRITERS: same message written by both writers collapses to one", () => {
    const t = Date.now();
    // Both writers flushed the SAME assistant message (parallel paths
    // completing one request) — identical role+ts+text.
    const writer1 = [
      { role: "user", text: "q", timestamp: t - 1000 },
      { role: "assistant", text: "shared answer", timestamp: t },
    ];
    const writer2 = [
      { role: "user", text: "q", timestamp: t - 1000 },
      { role: "assistant", text: "shared answer", timestamp: t },
    ];
    tm.saveTopicHistory("home", writer1);
    tm.saveTopicHistory("home", writer2);

    const saved = readTopicFile("home");
    const sharedCount = saved.messages.filter((m) => m.text === "shared answer").length;
    expect(sharedCount).toBe(1); // merged, not duplicated
  });
});
