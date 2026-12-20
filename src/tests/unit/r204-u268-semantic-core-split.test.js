// r204 - AME u268 seam-2 guard: semantic core-methods + consts split (post-state pin)
// Run: node src/tests/unit/r204-u268-semantic-core-split.test.js
"use strict";
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const acorn = require("acorn"); // repo dependency — was a hardcoded worktree path (unrunnable elsewhere)

const WT = path.resolve(__dirname, "../../.."); // repo root, wherever it is checked out
const HOST = path.join(WT, "src/memory-dci-pure/semantic.js");
const CONSTS = path.join(WT, "src/memory-dci-pure/semantic-consts.js");
const CORE = path.join(WT, "src/memory-dci-pure/semantic-core-methods.js");
const PART1 = path.join(WT, "src/memory-dci-pure/semantic-backfill-methods.js");
const HOST_SHA = "23aa9ec2aa485695a9e3d8a1bb7bacbc0b8b44b428cc4f3a78c6d3562d6ab214"; // re-pinned 2026-11-18 (scm-init-split PR): absorbed PRE-EXISTING main drift — pin was already stale on pristine origin/main (const HOST_SHA = "efa13f1c787fd82d5fb942b702187749ec4d2e16e1264127750514d382c4c4b8"; // re-pinned 2026-11-15: #3078 T2-AM optimize hook added scheduled-optimize wiring to host (pin went stale on main — caught while re-anchoring for T2-AR PR, not caused by it) untouched by this PR)
const CONSTS_SHA = "e3db77dd2246c8b23a13ef237c27da6675e361719b6dc3c1c8e7c9c991ef309b"; // merged state
const CORE_SHA = "9fd4004088e2581e74769b9127869956bcec68f0f6805d133ce5cbc3a593ec22"; // re-pinned 2026-11-19 (rebuild-cc33 split PR, YOY_PIN_UPDATE sanctioned): rebuild() CC33 131L monolith -> thin 71L orchestrator delegating to 4 module-level single owners (_countCorpusTurns/_readSessionLines/_embedTurnRecord/_flushRecordsBatch, same pattern as the _doInit split); _doInit/search/searchMany zones byte-unchanged (was 0f392ff5 scm-init-split)
const PART1_SHA = "1424f4541a83fb9b19d00c5e14266ddd35949bb18b683e346899eaf86934fed2"; // re-pinned 2026-12-19 (mac-noderunner-1219): #5204 (2026-12-18, port of window #1153) changed _waitForEmbedder (ONE kick through ensureRunning(), initialize() kept as the fallback) without re-pinning - the prior pin 56706777e419 (2026-11-18) went stale on main, and this file sat red for a day with no runner executing it (scripts/run-node-tests.js, first run: 77/78). Same value as the r203 PART pin (cross-checked). Prior trail: re-pinned 2026-11-18 (scm-init-split PR):absorbed PRE-EXISTING main drift — pin was already stale on pristine origin/main (const PART1_SHA = "3a4bdc711ba0da8c2736e489bb38cd8a1726104be9b02a43aeab4f26f2a71da5"; // re-pinned 2026-11-15: host drift via ccb8cf692 PR #2857 getStats warn-once trail (+13L, went stale on main); part drift via L67 embedder-kick empty catch -> bounded debug trail (1:1, zone 187L untouched) untouched by this PR)
// zone shas == git-HEAD original method blocks (byte-verbatim lineage proof)
const ZONE_SHAS = {
  _doInit: "25b3fe3b782973ed3570536ce2c7dccfb6467f5bb8f196d912df92b85a9c1500", // 35L — re-pinned 2026-11-18 (silent-catch-ratchet PR, YOY_PIN_UPDATE): +1 sentinel comment line in catch (was 34L b6c99d32 scm-init-split); logic byte-identical
  searchLessons: "6cebc59680dc250e17f991f3674cd45a5cc82ad21d2d6fa6cd4f28e5d189245d", // 68L
  search: "dc283c3b307a2ec821752c8fcb7cb0bcebcd55c8463b04ae0c9fcd0a19677c0b", // 87L — re-pinned 2026-11-18 (scm-init-split PR): absorbed PRE-EXISTING main drift (stale on pristine origin/main); this PR did not edit the zone
  searchMany: "3ada5066ecb545bc2efc48ff5ea543ef4e6dc8cf9a2f0391389f4192ab2e77a0", // 48L — re-pinned 2026-11-18 (scm-init-split PR): absorbed PRE-EXISTING main drift (stale on pristine origin/main); this PR did not edit the zone
  rebuild: "a15aa1b7a333dcff5d6b0b8fc08188d2862e0620393b9f331c9b603ba20cbeff", // 71L — re-pinned 2026-11-19 (rebuild-cc33 split PR, YOY_PIN_UPDATE sanctioned): CC33 walk body relocated to 4 module-level single owners byte-equivalent in behaviour (skip/fail/record 3-state + ENOENT + Bible §5 warnings preserved); orchestrator keeps writeReady/dir-read/pre-clear head + progress tail
};

let pass = 0,
  fail = 0;
function ok(cond, name) {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name);
  }
}
function sha(s) {
  return crypto.createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
}

const hBuf = fs.readFileSync(HOST),
  hTxt = hBuf.toString("utf8"),
  hLines = hTxt.split("\n");
const cBuf = fs.readFileSync(CONSTS),
  cTxt = cBuf.toString("utf8");
const kBuf = fs.readFileSync(CORE),
  kTxt = kBuf.toString("utf8"),
  kLines = kTxt.split("\n");
const pBuf = fs.readFileSync(PART1),
  pTxt = pBuf.toString("utf8");

console.log("G1 host shape");
ok(!/\r/.test(hTxt), "host LF-only");
ok(!(hBuf[0] === 0xef && hBuf[1] === 0xbb && hBuf[2] === 0xbf), "host no BOM");
ok(hTxt.endsWith("\n"), "host trailing newline");

console.log("G2 host pin");
ok(sha(hTxt) === HOST_SHA, "host sha256 == pin");
ok(/^class DCISemantic \{/m.test(hTxt), "class decl intact");
const expBlock = hTxt.slice(
  hTxt.indexOf("module.exports = {"),
  hTxt.indexOf("};", hTxt.indexOf("module.exports = {")) + 2,
);
const expNames = [
  "DCISemantic",
  "computeHeapPct",
  "governorAction",
  "_heapUsedPct",
  "_startRamGovernor",
  "stopRamGovernor",
  "_ramGovernorState",
];
ok(
  expNames.every((n) => new RegExp("\\b" + n + "\\b").test(expBlock)),
  "exports intact (7 names incl W1110-A19 governor surface)",
);

console.log("G3 zones + moved consts absent from host");
for (const n of ["_doInit", "searchLessons", "search", "rebuild"]) {
  ok((hTxt.match(new RegExp("^ {2}async " + n + "\\(", "m")) || []).length === 0, n + " def absent from host body");
}
ok(!hTxt.includes("EMBED_TIMEOUT_MS"), "dead EMBED_TIMEOUT_MS deleted (was decl-only)");
ok(!hTxt.includes("LESSON_WARN_THROTTLE_MS"), "throttle const moved to core part");
ok(!hTxt.includes("Backfill: embed every .md lesson"), "seam-1 orphan doc removed");
ok(
  !/^const TABLE_NAME = /m.test(hTxt) && !/^const EMBEDDING_DIM = /m.test(hTxt),
  "lifted const decls gone from host scope",
);

console.log("G4 consts module pin");
ok(
  cTxt.split("\n").length === 63,
  "consts exactly 63L incl trailing — merged 40 + quarantine consts (got " + cTxt.split("\n").length + ")",
);
ok(!/\r/.test(cTxt), "consts LF-only");
ok(sha(cTxt) === CONSTS_SHA, "consts sha256 == pin");
const consts = require(CONSTS);
const want = {
  TABLE_NAME: "dci_conversations",
  LESSON_TABLE_NAME: "dci_lessons",
  EMBEDDING_DIM: 1024,
  EMBEDDING_MODEL: "bge-m3-local",
  MAX_CONCURRENT: 1,
  EMBED_DELAY_MS: 500,
  MAX_QUEUE_SIZE: 300,
  CIRCUIT_BREAKER_THRESHOLD: 5,
  CIRCUIT_BREAKER_COOLDOWN_MS: 30000,
  LESSON_BACKFILL_ABORT_STREAK: 3,
};
let vals = 0;
for (const [k, v] of Object.entries(want)) if (consts[k] === v) vals++;
ok(vals === 10, "consts values == original literals (10/10, got " + vals + ")");

console.log("G5 core part shape + verbatim zone proof (AST boundaries)");
ok(!/\r/.test(kTxt), "core LF-only");
ok(sha(kTxt) === CORE_SHA, "core sha256 == pin");
const ast = acorn.parse(kTxt, { ecmaVersion: "latest", sourceType: "script", locations: true });
const klass = ast.body.find((n) => n.type === "ClassDeclaration" && n.id && n.id.name === "SemanticCoreMethods");
ok(!!klass, "dummy class SemanticCoreMethods present");
for (const [n, pin] of Object.entries(ZONE_SHAS)) {
  const md = klass.body.body.find((x) => x.type === "MethodDefinition" && x.key.name === n);
  ok(!!md, n + " MethodDefinition in AST");
  if (md) {
    let s = md.loc.start.line;
    if (kLines[s - 2] && kLines[s - 2].trim() === "*/") {
      let i = s - 2;
      while (i >= 0 && kLines[i].trim() !== "/**") i--;
      s = i + 1;
    }
    const zone = kLines.slice(s - 1, md.loc.end.line).join("\n");
    ok(sha(zone) === pin, n + " zone sha256 == git-HEAD pin (" + (md.loc.end.line - s + 1) + "L verbatim)");
  }
}
ok(kTxt.includes("function attachSemanticCore(proto)"), "attach helper present");
ok(kTxt.includes("LESSON_WARN_THROTTLE_MS = 10 * 60 * 1000"), "throttle const decl verbatim in core");
ok(kTxt.includes("SILENT-FAILURE GUARD"), "searchLessons silent-failure guard comment intact");

console.log("G6 wiring");
ok(hTxt.split('require("./semantic-core-methods.js")').length - 1 === 1, "core require exactly once");
ok(hTxt.split('require("./semantic-consts.js")').length - 1 === 1, "consts require exactly once");
ok(hTxt.split("attachSemanticCore(DCISemantic.prototype);").length - 1 === 1, "core attach exactly once");
ok(hTxt.split("attachSemanticBackfill(DCISemantic.prototype);").length - 1 === 1, "backfill attach still exactly once");
const iCls = hLines.findIndex((l) => /^class DCISemantic \{/.test(l));
const iB = hLines.findIndex((l) => l.includes("attachSemanticBackfill(DCISemantic.prototype);"));
const iC = hLines.findIndex((l) => l.includes("attachSemanticCore(DCISemantic.prototype);"));
const iX = hLines.findIndex((l) => l.startsWith("module.exports"));
ok(iCls > 0 && iCls < iB && iB < iC && iC < iX, "order: class < attach(backfill) < attach(core) < exports");
ok(
  pTxt.includes('require("./semantic-consts.js")') && pTxt.includes("LESSON_BACKFILL_ABORT_STREAK,"),
  "part1 ABORT_STREAK now bound via consts (seam-1 latent fix)",
);
ok(sha(pTxt) === PART1_SHA, "part1 sha256 pin (merged: quarantine ledger + warm-up gate)");

console.log("G7-init init-methods split pin (2026-11-18 scm-init-split PR)");
const INIT = path.join(WT, "src/memory-dci-pure/semantic-init-methods.js");
const iTxt = fs.readFileSync(INIT).toString("utf8"), initLines = iTxt.split("\n");
const INIT_SHA = "34421af086337c4b657597ba69ab3201e4d88ae4e872adf028efd76f0691e8c6";
const INIT_ZONE_SHAS = {
  _initResolvePaths: "7c8bbf4fa5e5ae23b2a4063a99a9110345f0589cf59054a1a97eb8c24573a22e", // 38L verbatim from _doInit head
  _initOpenMainTable: "489947c63088314db3124f44923b54b38c1f8b1853e4636212ce253e3d70ba8d", // 21L open-or-create dispatcher
  _initMigrateDimension: "9c7fbe079f500097dc462745c0f3189b1531caec781cbfd18c105f1a85885327", // 72L single owner of the DCI_DESTRUCTIVE_MIGRATION fail-closed guard
  _initLessonsTable: "4815cdf9d38506e5839b6c4b4b33ef0a11d6e964874b3f7aec51b1a8bcacae6b", // 29L lessons bootstrap
  _initFailClosed: "7e2298dd28dc916252ee923b0e5c952aca1e8c152cdd02466039ed1c56f5c5a0", // 15L teardown
};
ok(!/\r/.test(iTxt), "init LF-only");
ok(sha(iTxt) === INIT_SHA, "init sha256 == pin");
const initAst = acorn.parse(iTxt, { ecmaVersion: "latest", sourceType: "script", locations: true });
const initCls = initAst.body.find((n) => n.type === "ClassDeclaration" && n.id && n.id.name === "InitMethods");
ok(!!initCls, "class InitMethods present");
for (const [n, pin] of Object.entries(INIT_ZONE_SHAS)) {
  const md = initCls.body.body.find((x) => x.type === "MethodDefinition" && x.key.name === n);
  ok(!!md, n + " MethodDefinition in AST");
  if (md) {
    let st = md.loc.start.line;
    if (initLines[st - 2] && initLines[st - 2].trim() === "*/") { let i2 = st - 2; while (i2 >= 0 && initLines[i2].trim() !== "/**") i2--; st = i2 + 1; }
    const zone = initLines.slice(st - 1, md.loc.end.line).join("\n");
    ok(sha(zone) === pin, n + " zone sha256 == pin (" + (md.loc.end.line - st + 1) + "L verbatim)");
  }
}
ok(iTxt.includes("function attachInitCore(proto)"), "attachInitCore helper present");
const initMod = require(INIT);
const initBareProto = {};
ok(typeof initMod.attachInitCore === "function", "init exports attachInitCore");
initMod.attachInitCore(initBareProto);
for (const n of Object.keys(INIT_ZONE_SHAS)) ok(typeof initBareProto[n] === "function", "init bare proto gains " + n);
ok(kTxt.includes('require("./semantic-init-methods.js")'), "core requires init-methods (wired)");
ok(kTxt.includes("attachInitCore(proto);"), "attachSemanticCore also attaches init core");

console.log("G7 runtime attach + behaviour");
const coreMod = require(CORE);
ok(typeof coreMod.attachSemanticCore === "function", "core exports attachSemanticCore");
const bareProto = {};
coreMod.attachSemanticCore(bareProto);
for (const n of Object.keys(ZONE_SHAS)) ok(typeof bareProto[n] === "function", "bare proto gains " + n);
const hostMod = require(HOST);
for (const n of Object.keys(ZONE_SHAS))
  ok(typeof hostMod.DCISemantic.prototype[n] === "function", "real prototype has " + n);
ok(typeof hostMod.DCISemantic.prototype.backfillLessons === "function", "seam-1 backfillLessons still attached");
ok(kTxt.includes("async searchLessons(query, maxResults = 5)"), "searchLessons signature pinned");
ok(kTxt.includes("async search(query, opts = {})"), "search signature pinned");
ok(kTxt.includes("async rebuild(corpusDir, progressCb)"), "rebuild signature pinned");

console.log("r204: " + pass + " PASS, " + fail + " FAIL");
if (fail !== 0) throw new Error("r204: " + fail + " FAIL");
