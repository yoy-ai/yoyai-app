// [AME C88] r90 G4 runtime probe — first ASYNC factory wireCoreWiring (C83 .cjs doctrine)
// Mock `this` carrier; YOY_NO_HISTORY_RESTORE=1 exercises the W50 gate path.
const { wireCoreWiring } = require("../../chatroom/relay-core-wiring");
const fs = require("fs");
const os = require("os");
const path = require("path");

const seq = [];
const mark = (t) => seq.push(t);

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "r90-core-"));
const carrier = {
  dataDir: tmpDataDir,
  config: {},
  history: [{ role: "user", text: "orphan-test" }],
  _initTopics: async () => mark("TOPICS"),
  _saveContextSnapshot: async () => mark("CRASH_RECOVERY"),
  _notifyDesktop: () => {},
  _emitTransparency: () => {},
  _loadSecurityConfig: () => ({}),
};

(async () => {
  await wireCoreWiring.call(carrier, carrier.config, carrier.dataDir, () => ({}));
  mark("DONE");
  const out = seq.join(",");
  // ── assert net (node:assert — C87 lesson) ──
  const assert = require("assert");
  assert(carrier.aiEngine !== undefined, "aiEngine assigned");
  assert(carrier.tokenBudgetManager !== undefined, "tokenBudgetManager assigned");
  assert(out.includes("TOPICS"), "topics awaited");
  assert(out.includes("CRASH_RECOVERY"), "continuity crash path awaited");
  assert(carrier.history.length === 0, "orphan user message truncated");
  assert(out.indexOf("TOPICS") < out.indexOf("DONE"), "async order sane");
  console.log("PROBE_SEQ=" + out);
  console.log("PROBE_OK aiEngine=" + (carrier.aiEngine ? "set" : "null") + " budget=" + typeof carrier.tokenBudgetManager.load);
  // The hard exit below is LOAD-BEARING, not style: wireCoreWiring leaves 2
  // live Sockets so the loop never drains (verified: exit 124 at 20s without
  // it). Do NOT convert it to throw/return — that hangs r90 G4 (status===0).
  process.exit(0);
})().catch((e) => {
  console.error("PROBE_FAIL", e && e.message);
  throw e; // uncaught -> exit 1, identical to the hard exit it replaced
});
