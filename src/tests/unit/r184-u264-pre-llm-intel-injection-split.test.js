// r184 - AME u264 seam-3 guard: pre-LLM intel injection lifted into pre-llm-intel-injection.js
// Zone host L416-L464 (49L: `plan` const + Stage-1 debug log + recordP2UserMessage +
// runEmotionalTick + buildDnaInjection + buildResearchModeDirective + wrapInlineThinkModel)
// lifted BYTE-VERBATIM; host 1722 -> 1689 via a 4-VALUE-RETURN contract
// (plan / _dnaInjection / _isSimpleMsg / effectiveModel) with `.call(this, ctx)` receiver.
// Node-style guard (no vitest dependency): run with `node <this file>`.
describe("r184-u264-pre-llm-intel-injection-split", () => {
  it("pins its invariants", async () => {
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert");

const SDK = path.join(__dirname, "..", "..", "runtime", "sdk") + path.sep;
const HOST = SDK + "agent-run-inner.js";
const PART = SDK + "pre-llm-intel-injection.js";

const ZONE_SHA1 = "9dc4cb0d70d1094ad94dacab4eeb0f600f9bbe0e";
const ZONE_LINES = 50;
const HOST_CEIL = 1500; // u264 lane ceiling (f0145 re-base: content-anchored, no exact-size pin)
const ZONE_START = 'const plan = { complexity: "complex" };';
const ZONE_END = "  return { plan, _dnaInjection, _isSimpleMsg, effectiveModel };";
const FN_OPEN = "async function runPreLlmIntelInjection(ctx) {";
const WIRE = "const _intelOut = await runPreLlmIntelInjection.call(this, {";

const occ = function (s, sub) { return s.split(sub).length - 1; };
const host = fs.readFileSync(HOST, "utf8");
const part = fs.readFileSync(PART, "utf8");
const hostLines = host.split("\n");

const tests = [];
const t = function (name, fn) { tests.push([name, fn]); };

function zoneLines() {
  const lines = part.split("\n");
  const s = lines.findIndex(function (l) { return l.indexOf(ZONE_START) >= 0; });
  const e = lines.indexOf(ZONE_END);
  assert(s > 0, "zone start anchor not found in part");
  assert(e > s, "zone end anchor not found in part");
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
  assert(part.indexOf("AME u264 f0115 seam-3") >= 0, "missing seam id");
  assert(part.indexOf("L416") >= 0 && part.indexOf("L464") >= 0, "missing zone range");
  assert(part.indexOf("Byte-verbatim lift") >= 0, "missing byte-verbatim note");
  assert(part.indexOf("Zone sha1: ") >= 0, "missing sha pin");
  assert(part.indexOf(".call(this, ctx)") >= 0, "missing `this` contract note");
  assert(part.indexOf("Returns the 4 values") >= 0, "missing value-return contract note");
  assert(part.indexOf(FN_OPEN) >= 0, "function opener missing from part");
  assert(typeof require(PART).runPreLlmIntelInjection === "function", "export missing");
});

// ---------------------------------------------------------------- G3
t("G3 zone sha1 recomputed from part matches pin", function () {
  const zone = zoneLines();
  assert.strictEqual(zone.length, ZONE_LINES, "zone lines = " + zone.length + ", expected " + ZONE_LINES);
  const sha = crypto.createHash("sha1").update(zone.join("\n"), "utf8").digest("hex");
  assert.strictEqual(sha, ZONE_SHA1, "zone sha1 = " + sha + " != " + ZONE_SHA1);
});

// ---------------------------------------------------------------- G4
t("G4 host ratcheted to 1689L, zero residual intel body", function () {
  const content = hostLines[hostLines.length - 1] === "" ? hostLines.length - 1 : hostLines.length;
  assert(content <= HOST_CEIL, "host " + content + "L > ceiling " + HOST_CEIL);
  assert(content < HOST_CEIL, "host " + content + "L not strictly below lane ceiling " + HOST_CEIL + "L (content-anchored ratchet)");
  [
    "const plan = { complexity",
    'require("./p2-record-user")',
    "recordP2UserMessage",
    "runEmotionalTick",
    "buildDnaInjection",
    "buildResearchModeDirective",
    "wrapInlineThinkModel",
  ].forEach(function (marker) {
    assert.strictEqual(occ(host, marker), 0, "residual in host: " + marker + " x" + occ(host, marker));
  });
  assert.strictEqual(occ(part, 'require("./p2-record-user")'), 1, "p2-record-user require missing from part");
  assert.strictEqual(occ(part, 'require("./emotional-tick")'), 1, "emotional-tick require missing from part");
  assert.strictEqual(occ(part, 'require("./dna-injection")'), 1, "dna-injection require missing from part");
  assert.strictEqual(occ(part, 'require("./research-mode-directive")'), 1, "research-mode-directive require missing from part");
  assert.strictEqual(occ(part, 'require("./inline-think-wrap")'), 1, "inline-think-wrap require missing from part");
});

// ---------------------------------------------------------------- G5
t("G5 host wiring: 1 require + 1 .call(this) + 4 writebacks in order", function () {
  assert.strictEqual(occ(host, 'const { runPreLlmIntelInjection } = require("./pre-llm-intel-injection");'), 1, "require wiring missing");
  assert.strictEqual(occ(host, WIRE), 1, "wiring call count = " + occ(host, WIRE));
  assert.strictEqual(occ(host, "runPreLlmIntelInjection"), 2, "function refs = " + occ(host, "runPreLlmIntelInjection") + " (require + call)");
  const iWire = host.indexOf(WIRE);
  assert(iWire > 0, "wiring call missing");
  const writes = [
    "const plan = _intelOut.plan;",
    "let _dnaInjection = _intelOut._dnaInjection;",
    "const _isSimpleMsg = _intelOut._isSimpleMsg;",
    "const effectiveModel = _intelOut.effectiveModel;",
  ];
  let prev = iWire;
  writes.forEach(function (w) {
    const i = host.indexOf(w);
    assert(i > 0, "writeback missing: " + w);
    assert(i > prev, "writeback out of order: " + w);
    prev = i;
  });
  const iFn = host.indexOf("async function runInner");
  assert(iFn > 0, "runInner opener not found in host");
  assert(iWire > iFn, "wiring must live inside runInner");
});

// ---------------------------------------------------------------- G6
t("G6 zone internals: 5 requires + 5 this-refs + C300 composition intact", function () {
  const zone = zoneLines().join("\n");
  assert.strictEqual(occ(zone, "require("), 5, "zone require count = " + occ(zone, "require("));
  assert.strictEqual(occ(zone, "this._p2"), 1, "this._p2 receiver lost");
  assert.strictEqual(occ(zone, "this.userDataPath"), 1, "this.userDataPath receiver lost");
  assert.strictEqual(occ(zone, "this.config"), 3, "this.config reads = " + occ(zone, "this.config") + " (expect 3)");
  assert.strictEqual(occ(zone, "let _dnaInjection ="), 1, "C300 composition assign must stay `let`");
  assert.strictEqual(occ(part, "const _dnaInjection ="), 0, "`const _dnaInjection` would re-break research mode (C300 P0)");
  // order: plan -> p2 record -> emotional tick -> dna -> research directive -> inline wrap
  const order = [
    'const plan = { complexity',
    'require("./p2-record-user")',
    'require("./emotional-tick")',
    'require("./dna-injection")',
    'require("./research-mode-directive")',
    'require("./inline-think-wrap")',
  ];
  let prev = -1;
  order.forEach(function (m) {
    const i = zone.indexOf(m);
    assert(i > prev, "zone order broken at: " + m);
    prev = i;
  });
});

// ---------------------------------------------------------------- stub harness (G7+)
const stubState = {
  p2: null, emo: null, dnaArg: null, rmArg: null, itArg: null,
  dnaBase: "DNA", isSimple: false, rmSuffix: "+SUF", itResult: "WRAPPED", debugs: [],
};
function stubModule(file, exp) {
  const p = require.resolve(SDK + file);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: exp };
  return p;
}
stubModule("p2-record-user.js", { recordP2UserMessage: function (arg) { stubState.p2 = arg; } });
stubModule("emotional-tick.js", { runEmotionalTick: function (arg) { stubState.emo = arg; } });
stubModule("dna-injection.js", {
  buildDnaInjection: function (arg) {
    stubState.dnaArg = arg;
    return { dnaInjection: stubState.dnaBase, isSimpleMsg: stubState.isSimple };
  },
});
stubModule("research-mode-directive.js", {
  buildResearchModeDirective: function (arg) { stubState.rmArg = arg; return stubState.rmSuffix; },
});
stubModule("inline-think-wrap.js", {
  wrapInlineThinkModel: function (arg) { stubState.itArg = arg; return stubState.itResult; },
});
const mod = require(PART);

function reset() {
  stubState.p2 = null; stubState.emo = null; stubState.dnaArg = null;
  stubState.rmArg = null; stubState.itArg = null; stubState.debugs = [];
  stubState.dnaBase = "DNA"; stubState.isSimple = false; stubState.rmSuffix = "+SUF"; stubState.itResult = "WRAPPED";
}
function mkHost(over) {
  const h = { _p2: "P2MARK", userDataPath: "/ud", config: { research: { mode: "deep" } } };
  Object.assign(h, over || {});
  return h;
}
function mkCtx(over) {
  const ctx = {
    text: "hi-txt", thinkDepth: 2, model: "M1", provider: "prov", modelName: "mn",
    logger: { debug: function (m) { stubState.debugs.push(m); }, warn: function () {} },
  };
  Object.assign(ctx, over || {});
  return ctx;
}

// ---------------------------------------------------------------- G7
t("G7 happy path returns the 4-value contract, log emitted once", async function () {
  reset();
  const out = await mod.runPreLlmIntelInjection.call(mkHost(), mkCtx());
  assert.deepStrictEqual(out.plan, { complexity: "complex" }, "plan contract drifted");
  assert.strictEqual(out._dnaInjection, "DNA+SUF", "_dnaInjection composition broken: " + out._dnaInjection);
  assert.strictEqual(out._isSimpleMsg, false, "_isSimpleMsg not passed through");
  assert.strictEqual(out.effectiveModel, "WRAPPED", "effectiveModel not returned");
  assert.strictEqual(stubState.debugs.length, 1, "Stage-1 debug log count = " + stubState.debugs.length);
  assert.ok(/Stage 1/.test(stubState.debugs[0]), "Stage-1 log text lost: " + stubState.debugs[0]);
  assert.ok(/complex/.test(stubState.debugs[0]), "Stage-1 log must name the depth tier");
});

// ---------------------------------------------------------------- G8
t("G8 this-receiver contract: _p2 / userDataPath / config reach the helpers", async function () {
  reset();
  await mod.runPreLlmIntelInjection.call(mkHost({ _p2: "P2-X", userDataPath: "/UD-X" }), mkCtx());
  assert.strictEqual(stubState.p2.p2, "P2-X", "recordP2UserMessage receiver lost");
  assert.strictEqual(stubState.p2.text, "hi-txt", "recordP2UserMessage text arg lost");
  assert.strictEqual(stubState.emo.userDataPath, "/UD-X", "runEmotionalTick userDataPath lost");
  assert.strictEqual(stubState.emo.text, "hi-txt", "runEmotionalTick text arg lost");
  assert.strictEqual(stubState.rmArg.mode, "deep", "research mode must be read from this.config.research.mode");
});

// ---------------------------------------------------------------- G9
t("G9 arg plumbing: dna/thinkDepth, research isSimpleMsg, wrap provider set", async function () {
  reset();
  stubState.isSimple = true;
  await mod.runPreLlmIntelInjection.call(mkHost(), mkCtx({ text: "zz", thinkDepth: 0 }));
  assert.deepStrictEqual(stubState.dnaArg, { text: "zz", thinkDepth: 0 }, "buildDnaInjection args drifted");
  assert.strictEqual(stubState.rmArg.text, "zz", "research directive text arg lost");
  assert.strictEqual(stubState.rmArg.isSimpleMsg, true, "research directive isSimpleMsg not passed through");
  assert.strictEqual(stubState.itArg.model, "M1", "wrapInlineThinkModel model arg lost");
  assert.strictEqual(stubState.itArg.provider, "prov", "wrapInlineThinkModel provider arg lost");
  assert.strictEqual(stubState.itArg.modelName, "mn", "wrapInlineThinkModel modelName arg lost");
  assert.strictEqual(stubState.itArg.thinkDepth, 0, "wrapInlineThinkModel thinkDepth arg lost");
  assert.ok(stubState.itArg.logger && typeof stubState.itArg.logger.debug === "function", "wrapInlineThinkModel logger arg lost");
});

// ---------------------------------------------------------------- G10
t("G10 research mode composition never throws (C300 P0 regression)", async function () {
  reset();
  stubState.isSimple = false;
  let out = await mod.runPreLlmIntelInjection.call(mkHost(), mkCtx());
  assert.strictEqual(out._dnaInjection, "DNA+SUF", "suffix not appended");
  stubState.rmSuffix = "";
  out = await mod.runPreLlmIntelInjection.call(mkHost(), mkCtx());
  assert.strictEqual(out._dnaInjection, "DNA", "empty suffix must leave the base prompt bytes");
});

// ---------------------------------------------------------------- G11
t("G11 missing this.config is non-fatal (mode undefined, no crash)", async function () {
  reset();
  const hostObj = { _p2: "P2MARK", userDataPath: "/ud" };
  const out = await mod.runPreLlmIntelInjection.call(hostObj, mkCtx());
  assert.strictEqual(stubState.rmArg.mode, undefined, "missing config must yield undefined mode");
  assert.strictEqual(out._dnaInjection, "DNA+SUF", "composition must survive missing config");
  assert.ok(out.effectiveModel === "WRAPPED", "effectiveModel must be returned");
});

// ---------------------------------------------------------------- runner
(async function () {
  let pass = 0;
  const failed = [];
  for (const [name, fn] of tests) {
    try {
      await fn();
      pass++;
      console.log("  ok   " + name);
    } catch (e) {
      failed.push([name, e]);
      console.log("  FAIL " + name + " :: " + e.message);
    }
  }
  console.log("\nr184: " + pass + "/" + tests.length + " passed");
  if (failed.length) {
    failed.forEach(function (f) { console.log("\nFAILED: " + f[0] + "\n  " + f[1].message); });
    if (1) { throw new Error("guard reported failure"); }
  }
})();

  });
});
