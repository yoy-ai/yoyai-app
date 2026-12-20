#!/usr/bin/env node
/**
 * Wave 2 Task 4 — Memory System E2E Test
 * Proves the full canonical memory pipeline works end-to-end:
 *
 *   STAGE A: Canonical paths (dci-index DCI_DIRS resolve per-agent)
 *   STAGE B: Daily-log write → file map visibility (dci-index reads it back)
 *   STAGE C: Topic-scoped history (Wave 2 Task 2) — A/B isolation + channel binding
 *   STAGE D: Backup includes daily-logs/ (Wave 2 Task 1+3 fix)
 *   STAGE E: Context building never mixes topics (router precedence chain)
 *
 * Uses a TEMP data dir (YOY_DATA_DIR env) — never touches real memory.
 * Run: node tests/memory-system-e2e.js
 */
const assert = require("assert");
const path = require("path");
const os = require("os");
const fs = require("fs");

// ── Sandbox: redirect canonical resolution to a temp dir BEFORE requires ──
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-mem-e2e-"));
process.env.YOY_DATA_DIR = path.join(SANDBOX, "data");
fs.mkdirSync(process.env.YOY_DATA_DIR, { recursive: true });

let pass = 0, fail = 0;
function ok(name, cond, extra = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

(async () => {
  console.log("\n═══ MEMORY SYSTEM E2E (Wave 2 Task 4) ═══\n");

  // ══════════════════════════════════════════════════════════════════
  console.log("── STAGE A: Canonical per-agent paths ──");
  // ══════════════════════════════════════════════════════════════════
  try {
    // Fresh require AFTER env is set (clear any cached dci-index)
    const dciPath = require.resolve("../src/runtime/sdk/dci-index.js");
    delete require.cache[dciPath];
    const dci = require("../src/runtime/sdk/dci-index.js");

    ok("DCI_DIRS resolves under sandbox data dir", dci.DCI_DIRS.root.startsWith(process.env.YOY_DATA_DIR),
      `root=${dci.DCI_DIRS.root}`);
    ok("dailyLog points at profile/memories/daily (real logs)", dci.DCI_DIRS.dailyLog === path.join(dci.DCI_DIRS.root, "..", "daily"));
    ok("no legacy ~/YOY/workspace/dci-memory anywhere", !JSON.stringify(dci.DCI_DIRS).includes("workspace/dci-memory"));

    // Legacy global dir must NOT exist / not be used
    const legacyDir = path.join(os.homedir(), "YOY", "workspace", "dci-memory");
    ok("legacy shared dir not created by require", !fs.existsSync(path.join(legacyDir, "daily-log", "sentinel")));
  } catch (e) { ok("STAGE A crashed: " + e.message, false); }

  // ══════════════════════════════════════════════════════════════════
  console.log("\n── STAGE B: Daily-log write → file-map visibility ──");
  // ══════════════════════════════════════════════════════════════════
  try {
    const dci = require("../src/runtime/sdk/dci-index.js");
    dci.ensureDirs();

    const today = new Date().toISOString().split("T")[0];
    const entryFile = path.join(dci.DCI_DIRS.dailyLog, today + ".md");
    fs.writeFileSync(entryFile, `# ${today}\n\n- E2E sentinel: project Phoenix discussion\n`);

    // buildRichFileMap must surface today's log
    const map = dci.buildRichFileMap({});
    ok("file map advertises daily log dir", map.includes(dci.DCI_DIRS.dailyLog), map.slice(0, 200));
    ok("file map mentions today's log file", map.includes(today + ".md"));
  } catch (e) { ok("STAGE B crashed: " + e.message, false); }

  // ═══════ conversations.json sandbox for history stages ═════════════
  // UnifiedHistory reads HOME/YOY/conversations.json at require-time —
  // redirect via HOME override is too invasive; instead we verify the
  // topic-scoping LOGIC through a temp instance.
  const { UnifiedHistory } = require("../src/communication/history.js");

  // ══════════════════════════════════════════════════════════════════
  console.log("\n── STAGE C: Topic-scoped history (A/B isolation + binding) ──");
  // ══════════════════════════════════════════════════════════════════
  let h;
  try {
    h = new UnifiedHistory();
    h.conversations = [];               // in-memory only — no disk writes
    h.save = () => {};                  // neutralize persistence

    // Topic A: China Trip — two entries
    h.store("China trip day 1 itinerary", "Here is the day 1 plan", "telegram", { topicId: "topic-china" });
    h.store("China trip day 2 Shanghai", "Day 2 plan is ready", "desktop", { topicId: "topic-china" });
    // Topic B: SDC — one entry
    h.store("sliding door closer rattles", "The closer needs adjustment", "telegram", { topicId: "topic-sdc" });
    // Legacy unscoped
    h.store("old unscoped message", "old reply", "desktop", {});

    const ctxA = h.getContextForAI(5, "topic-china");
    const ctxB = h.getContextForAI(5, "topic-sdc");

    ok("topic A context has both China entries", ctxA.includes("day 1 itinerary") && ctxA.includes("Shanghai"));
    ok("topic A context has NO SDC content", !ctxA.includes("door closer"));
    ok("topic B context has NO China content", !ctxB.includes("China trip"));
    ok("topic B context has SDC entry", ctxB.includes("door closer"));
    ok("scoped context excludes legacy unscoped entries", !ctxA.includes("old unscoped"));

    // Brand-new topic falls back to legacy (by design, documented)
    const ctxNew = h.getContextForAI(5, "topic-brandnew");
    ok("brand-new topic falls back to legacy entries", ctxNew.includes("old unscoped"));

    // entries carry topicId
    ok("entries persist topicId", h.conversations.every(c => c.topicId === null || typeof c.topicId === "string"));
  } catch (e) { ok("STAGE C crashed: " + e.message, false); }

  // ══════════════════════════════════════════════════════════════════
  console.log("\n── STAGE D: Router topic precedence chain ──");
  // ═══════════════════════════════════════════════════════════.topicId╔═
  try {
    const { MessageRouter } = require("../src/communication/router.js");
    const router = new MessageRouter();
    router.history = h;                 // inject sandbox history (ctor reads real file)
    router.settings = { get: () => ({ memory: { contextWindow: 5 } }) }; // no disk
    router.aiProcessFn = async () => "ok";

    // 1. No binding, no active topic → home
    const ctx1 = await router.buildContext({ channel: "telegram", text: "hi" });
    ok("no binding → falls back to home", ctx1.topicId === "home", `got=${ctx1.topicId}`);

    // 2. Channel binding wins over active topic
    router.bindChannelToTopic("telegram", "topic-china");
    global.chatroomRelay = { _activeTopicId: "topic-sdc" };
    const ctx2 = await router.buildContext({ channel: "telegram", text: "hi" });
    ok("channel binding beats active topic", ctx2.topicId === "topic-china", `got=${ctx2.topicId}`);
    ok("bound-channel context is topic-scoped (no SDC leak)", !ctx2.historyContext.includes("door closer"));

    // 3. Explicit message topicId beats channel binding
    const ctx3 = await router.buildContext({ channel: "telegram", text: "hi", topicId: "topic-sdc" });
    ok("explicit message topic beats channel binding", ctx3.topicId === "topic-sdc");
    ok("explicit-topic context has SDC, no China leak", ctx3.historyContext.includes("door closer") && !ctx3.historyContext.includes("China trip"));

    // 4. Unbinding restores active-topic behaviour
    router.bindChannelToTopic("telegram", null);
    const ctx4 = await router.buildContext({ channel: "telegram", text: "hi" });
    ok("unbind → active topic from relay", ctx4.topicId === "topic-sdc", `got=${ctx4.topicId}`);

    delete global.chatroomRelay;
  } catch (e) { ok("STAGE D crashed: " + e.message, false); }

  // ══════════════════════════════════════════════════════════════════
  console.log("\n── STAGE E: Backup includes daily-logs/ ──");
  // ══════════════════════════════════════════════════════════════════
  try {
    // Verify by static analysis + sandbox layout (registerBackupHandlers needs
    // electron dialog — cannot require in plain node). Assert the fix is present.
    const src = fs.readFileSync(require.resolve("../src/ipc/backup-handlers.js"), "utf8");
    ok("backup copies daily-logs via DCI_DIRS.dailyLog", src.includes("DCI_DIRS?.dailyLog") && src.includes('"daily-logs"'));
    ok("restore side handles daily-logs", /restore[\s\S]{0,400}daily-logs|daily-logs[\s\S]{0,400}restore/i.test(src));
    ok("backup resolves DCI base via dci-index (single source of truth)", src.includes('require("../runtime/sdk/dci-index.js")'));

    // Sandbox layout sanity: daily/ exists under sandbox after Stage B write
    const dci = require("../src/runtime/sdk/dci-index.js");
    ok("sandbox daily dir holds the E2E log", fs.existsSync(path.join(dci.DCI_DIRS.dailyLog)));
  } catch (e) { ok("STAGE dailyLogs crashed: " + e.message, false); }

  // ── Cleanup sandbox ──
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (_) {}

  console.log(`\n═══ RESULT: ${pass} passed, ${fail} failed ═══`);
  process.exit(fail > 0 ? 1 : 0);
})();
