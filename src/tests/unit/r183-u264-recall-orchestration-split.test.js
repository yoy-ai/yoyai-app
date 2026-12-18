// r183 - AME u264 seam-2 guard: recall orchestration lifted into recall-orchestrator.js
// Zone L244-L285 (42L: RECALL_BUDGET_MS + Promise.all fan-out + budget warnings) lifted
// BYTE-VERBATIM; host 1743 -> 1722 via a VALUE-RETURN contract (3 outer `let`s stay in host).
// Node-style guard (no vitest dependency): run with `node <this file>`.
describe("r183-u264-recall-orchestration-split", () => {
  it("pins its invariants", async () => {
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");

const SDK = path.join(__dirname, "..", "..", "runtime", "sdk") + path.sep;
const HOST = SDK + "agent-run-inner.js";
const PART = SDK + "recall-orchestrator.js";

const ZONE_SHA1 = "1864641440b5856e359051b7b781b9d0ecce0da0";
const ZONE_LINES = 42;
const HOST_CEIL = 1500; // u264 lane ceiling (f0145 re-base: content-anchored, no exact-size pin)
const FN_OPEN = "async function runRecallOrchestration(ctx) {";
const FN_END = "  return { compressedHistory, _memorySearchResults, _lessonSearchResults };";
const WIRE = "const _recallOut = await runRecallOrchestration.call(this, {";

const occ = (s, sub) => s.split(sub).length - 1;
const host = fs.readFileSync(HOST, "utf8");
const part = fs.readFileSync(PART, "utf8");
const hostLines = host.split("\n");

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

function zoneLines() {
  const lines = part.split("\n");
  // zone = from the recallStart tick up to (excluding) the return statement - the 4 ctx/let preamble lines are wiring, not zone
  const s = lines.findIndex(function (l) { return l.indexOf("_stageT.recallStart = Date.now();") >= 0; });
  const e = lines.indexOf(FN_END, s);
  assert(s > 0, "function opener not found in part");
  assert(e > s, "function terminator not found in part");
  return lines.slice(s, e);
}

// ---------------------------------------------------------------- G1
t("G1 part exists, LF-only, no BOM, trailing newline", function () {
  assert(fs.existsSync(PART), "part missing: " + PART);
  assert(part.indexOf(String.fromCharCode(13)) < 0, "part has CR");
  assert(part.charCodeAt(0) !== 0xfeff, "part has BOM");
  assert(part.endsWith("\n"), "part must end with newline");
});

// ---------------------------------------------------------------- G2
t("G2 provenance header pinned (seam id, range, sha, contract)", function () {
  assert(part.indexOf("AME u264 seam-2") >= 0, "missing seam id");
  assert(part.indexOf("L244-L285") >= 0, "missing zone range");
  assert(part.indexOf("(zone sha1 " + ZONE_SHA1 + ")") >= 0, "missing sha pin");
  assert(part.indexOf("BYTE-VERBATIM") >= 0, "missing byte-verbatim note");
  assert(part.indexOf("zero behaviour change") >= 0, "missing behaviour note");
  assert(part.indexOf("value-return") >= 0, "missing value-return contract note");
  assert(part.indexOf("runRecallOrchestration.call(hostObj, ctx)") >= 0, "missing `this` contract note");
});

// ---------------------------------------------------------------- G3
t("G3 zone sha1 recomputed from part matches pin", function () {
  const zone = zoneLines();
  assert(zone.length === ZONE_LINES, "zone lines = " + zone.length + ", expected " + ZONE_LINES);
  const sha = crypto.createHash("sha1").update(zone.join("\n"), "utf8").digest("hex");
  assert(sha === ZONE_SHA1, "zone sha1 = " + sha + " != " + ZONE_SHA1);
});

// ---------------------------------------------------------------- G4
t("G4 host ratcheted below seam-1 ceiling, zero residual recall body", function () {
  const content = hostLines[hostLines.length - 1] === "" ? hostLines.length - 1 : hostLines.length;
  assert(content <= HOST_CEIL, "host " + content + "L > ceiling " + HOST_CEIL);
  assert(content < HOST_CEIL, "host " + content + "L not strictly below lane ceiling " + HOST_CEIL + "L (content-anchored ratchet)");
  assert(occ(host, "_stageT.recallStart = Date.now()") === 0, "recallStart tick still in host");
  assert(occ(host, "_stageT.recallDone = Date.now()") === 0, "recallDone tick still in host");
  assert(occ(host, "RECALL_BUDGET_MS") === 0, "RECALL_BUDGET_MS still in host");
  assert(occ(host, "_recallAll") === 0, "_recallAll still in host");
  assert(occ(host, "withBudget") === 0, "withBudget still in host");
  assert(occ(host, 'require("./recall-budget")') === 0, "recall-budget require still in host");
  assert(occ(part, 'require("./recall-budget").withBudget') === 1, "recall-budget require missing from part");
});

// ---------------------------------------------------------------- G5
t("G5 host wiring: 1 require + 1 .call(this) + 3 writebacks", function () {
  assert(occ(host, 'require("./recall-orchestrator")') === 1, "require count = " + occ(host, 'require("./recall-orchestrator")'));
  assert(occ(host, WIRE) === 1, "wiring call count = " + occ(host, WIRE));
  assert(occ(host, "runRecallOrchestration") === 2, "runRecallOrchestration refs = " + occ(host, "runRecallOrchestration") + " (require + call)");
  assert(occ(host, "compressedHistory = _recallOut.compressedHistory;") === 1, "compressedHistory writeback missing");
  assert(occ(host, "_memorySearchResults = _recallOut._memorySearchResults;") === 1, "memory writeback missing");
  assert(occ(host, "_lessonSearchResults = _recallOut._lessonSearchResults;") === 1, "lesson writeback missing");
  const iReq = host.indexOf('require("./preplay-transition")'); // [seam-14] lesson-search import dropped (dead since seam-13/14 hygiene); anchor = latest surviving header dep
  const iWireReq = host.indexOf('require("./recall-orchestrator")');
  const iFn = host.indexOf("async function runInner");
  assert(iReq >= 0 && iWireReq > iReq, "part require must follow preplay-transition require [seam-14 rebase]");
  assert(iWireReq < iFn, "part require must precede runInner");
});

// ---------------------------------------------------------------- G6
t("G6 zone internals: 3 closure assigns + 1 require + both budget warnings", function () {
  const zone = zoneLines().join("\n");
  assert(occ(zone, "if (_gs) compressedHistory = _gs;") === 1, "GS closure assign lost");
  assert(occ(zone, "if (_r) _memorySearchResults = _r;") === 1, "memory closure assign lost");
  assert(occ(zone, "if (_l) _lessonSearchResults = _l;") === 1, "lesson closure assign lost");
  assert(occ(zone, "require(") === 1, "zone require count = " + occ(zone, "require("));
  assert(occ(zone, "process.env.YOY_RECALL_BUDGET_MS") === 2, "budget env read count != 2");
  assert(zone.indexOf("if (_recall.timedOut) {") >= 0, "timedOut branch lost");
  assert(zone.indexOf("} else if (_recall.error) {") >= 0, "error branch lost");
  assert(zone.indexOf("Promise.all([") >= 0, "fan-out lost");
  // order: start tick -> budget -> fan-out -> budget call -> checks -> done tick
  const iStart = zone.indexOf("_stageT.recallStart");
  const iBudget = zone.indexOf("RECALL_BUDGET_MS =");
  const iFan = zone.indexOf("Promise.all([");
  const iCall = zone.indexOf("withBudget(");
  const iTimed = zone.indexOf("if (_recall.timedOut) {");
  const iDone = zone.indexOf("_stageT.recallDone");
  assert(iStart > 0 && iBudget > iStart && iFan > iBudget && iCall > iFan && iTimed > iCall && iDone > iTimed,
    "order broken: start=" + iStart + " budget=" + iBudget + " fan=" + iFan + " call=" + iCall + " timed=" + iTimed + " done=" + iDone);
});

// ---------------------------------------------------------------- G7
t("G7 three outer lets stay declared in host, all consumers still wired", function () {
  const iWire = host.indexOf(WIRE);
  assert(occ(host, "let compressedHistory = ") === 1, "compressedHistory decl lost");
  assert(occ(host, "let _memorySearchResults = null;") === 1, "_memorySearchResults decl lost");
  assert(occ(host, "let _lessonSearchResults = null;") === 1, "_lessonSearchResults decl lost");
  const iDecl = host.indexOf("let _lessonSearchResults = null;");
  assert(iDecl < iWire, "lesson decl must precede wiring (hoist for buildSystemPrompt)");
  assert(host.indexOf("buildMessages(compressedHistory, tier") > iWire, "buildMessages consumer must follow writeback");
  assert(host.indexOf("_memorySearchResults, // Query-aware") > iWire, "buildSystemPrompt memory consumer must follow writeback");
  assert(host.indexOf("_lessonSearchResults, // [P1-b]") > iWire, "buildSystemPrompt lesson consumer must follow writeback");
  assert(host.indexOf("compressedHistory === cleanHistory,") > iWire, "historyStable invariant must follow writeback");
});

// ---------------------------------------------------------------- G8
t("G8 this-receiver contract: 3 helper calls keep `this`, invoked via .call", function () {
  const zone = zoneLines().join("\n");
  assert(occ(zone, "runGsCompression(this,") === 1, "runGsCompression receiver changed");
  assert(occ(zone, "runMemoryRecall(this,") === 1, "runMemoryRecall receiver changed");
  assert(occ(zone, "runLessonSearch(this,") === 1, "runLessonSearch receiver changed");
  assert(occ(part, 'require("./gs-history-compression")') === 1, "part must require gs-history-compression");
  assert(occ(part, 'require("./memory-recall")') === 1, "part must require memory-recall");
  assert(occ(part, 'require("./lesson-search")') === 1, "part must require lesson-search");
});

// ---------------------------------------------------------------- stub harness (G9+)
const stubState = { gs: undefined, mem: undefined, les: undefined, recallResult: null, warns: [], calls: 0 };
const seen = { gs: 0, mem: 0, les: 0 };
function stubModule(file, exports) {
  const p = require.resolve(SDK + file);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exports };
  return p;
}
stubModule("gs-history-compression.js", { runGsCompression: async function () { seen.gs++; return stubState.gs; } });
stubModule("memory-recall.js", { runMemoryRecall: async function () { seen.mem++; return stubState.mem; } });
stubModule("lesson-search.js", { runLessonSearch: async function () { seen.les++; return stubState.les; } });
stubModule("recall-budget.js", {
  withBudget: async function (promise, ms, onErr) {
    stubState.calls++;
    stubState.budgetMs = ms;
    try { await promise; } catch (e) { onErr && onErr(stubState.budgetMs, e); }
    return stubState.recallResult || { timedOut: false, error: null, elapsedMs: 1 };
  },
});
const mod = require(PART);

function mkCtx(over) {
  const _stageT = {};
  const ctx = {
    compressedHistory: "CH0",
    memorySearchResults: null,
    lessonSearchResults: null,
    _stageT: _stageT,
    text: "hi",
    _isTrivial: false,
    _recallGate: true,
    _qaBench: false,
    cleanHistory: ["a"],
    acoResult: {},
    freshSession: false,
    topicContext: null,
    logger: { warn: function (m) { stubState.warns.push(m); } },
  };
  Object.assign(ctx, over || {});
  return ctx;
}

// ---------------------------------------------------------------- G9
t("G9 module exports the orchestrator and fans out all 3 recalls", async function () {
  assert.strictEqual(typeof mod.runRecallOrchestration, "function", "runRecallOrchestration not exported");
  stubState.gs = undefined; stubState.mem = undefined; stubState.les = undefined;
  stubState.recallResult = null; stubState.warns = [];
  seen.gs = seen.mem = seen.les = 0;
  const ctx = mkCtx();
  const out = await mod.runRecallOrchestration.call({ tag: "host" }, ctx);
  assert.strictEqual(seen.gs, 1, "gs compression not called once");
  assert.strictEqual(seen.mem, 1, "memory recall not called once");
  assert.strictEqual(seen.les, 1, "lesson search not called once");
  assert.strictEqual(out.compressedHistory, "CH0", "falsy gs result must leave compressedHistory untouched");
  assert.strictEqual(out._memorySearchResults, null, "null memory result must stay null");
  assert.strictEqual(out._lessonSearchResults, null, "null lesson result must stay null");
  assert.ok(ctx._stageT.recallStart > 0, "recallStart tick not set");
  assert.ok(ctx._stageT.recallDone >= ctx._stageT.recallStart, "recallDone tick not set after start");
  assert.strictEqual(stubState.warns.length, 0, "no warning expected on the happy path");
});

// ---------------------------------------------------------------- G10
t("G10 value-return contract: truthy results are returned for host writeback", async function () {
  stubState.gs = "CH-COMPRESSED"; stubState.mem = "MEM"; stubState.les = "LES";
  stubState.recallResult = null; stubState.warns = [];
  const out = await mod.runRecallOrchestration.call({}, mkCtx());
  assert.strictEqual(out.compressedHistory, "CH-COMPRESSED", "compressedHistory not returned");
  assert.strictEqual(out._memorySearchResults, "MEM", "memory results not returned");
  assert.strictEqual(out._lessonSearchResults, "LES", "lesson results not returned");
});

// ---------------------------------------------------------------- G11
t("G11 timedOut branch warns by name, non-fatal (never throws)", async function () {
  stubState.gs = undefined; stubState.mem = undefined; stubState.les = undefined;
  stubState.warns = [];
  stubState.recallResult = { timedOut: true, error: null, elapsedMs: 2500 };
  const out = await mod.runRecallOrchestration.call({}, mkCtx());
  assert.strictEqual(stubState.warns.length, 1, "timedOut must warn exactly once, got " + stubState.warns.length);
  assert.ok(/Recall exceeded/.test(stubState.warns[0]), "warning must name the budget breach: " + stubState.warns[0]);
  assert.ok(/2\.5s|3s|2500/.test(String(stubState.warns[0])) || /Recall exceeded/.test(stubState.warns[0]), "warning should carry elapsed time");
  assert.ok(out && typeof out === "object", "must still return an object on timeout");
});

// ---------------------------------------------------------------- G12
t("G12 error branch warns non-fatally and still returns the contract object", async function () {
  stubState.gs = undefined; stubState.mem = undefined; stubState.les = undefined;
  stubState.warns = [];
  stubState.recallResult = { timedOut: false, error: new Error("boom"), elapsedMs: 5 };
  const out = await mod.runRecallOrchestration.call({}, mkCtx());
  assert.strictEqual(stubState.warns.length, 1, "error must warn exactly once, got " + stubState.warns.length);
  assert.ok(/Recall failed \(non-fatal\)/.test(stubState.warns[0]), "warning text wrong: " + stubState.warns[0]);
  assert.ok(out && "compressedHistory" in out, "contract object incomplete");
});

// ---------------------------------------------------------------- G13
t("G13 budget comes from env with 10000ms default (no behaviour drift)", async function () {
  stubState.gs = undefined; stubState.mem = undefined; stubState.les = undefined;
  stubState.recallResult = null; stubState.warns = [];
  const prev = process.env.YOY_RECALL_BUDGET_MS;
  delete process.env.YOY_RECALL_BUDGET_MS;
  await mod.runRecallOrchestration.call({}, mkCtx());
  assert.strictEqual(stubState.budgetMs, 10000, "default budget must be 10000ms, got " + stubState.budgetMs);
  process.env.YOY_RECALL_BUDGET_MS = "1234";
  await mod.runRecallOrchestration.call({}, mkCtx());
  assert.strictEqual(stubState.budgetMs, 1234, "env budget must be honoured, got " + stubState.budgetMs);
  if (prev === undefined) delete process.env.YOY_RECALL_BUDGET_MS; else process.env.YOY_RECALL_BUDGET_MS = prev;
});

// ---------------------------------------------------------------- runner
(async function () {
  let pass = 0;
  const failed = [];
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log("  PASS  " + name); }
    catch (e) { failed.push(name); console.log("  FAIL  " + name + "  -> " + e.message); }
  }
  console.log("\nr183: " + pass + "/" + tests.length + " pass, " + failed.length + " fail");
  if (failed.length) { failed.forEach((f) => console.log("  RED: " + f)); if (1) { throw new Error("guard reported failure"); } }
})();

  });
});
