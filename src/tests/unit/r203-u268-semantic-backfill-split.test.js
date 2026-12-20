// r203 - AME u268 seam-1 guard: semantic backfill-methods split (post-state pin)
// Re-based at seam-2 (f0715): host/part pins updated to post-seam-2 state; zone sha unchanged.
// Re-pinned 2026-11-07: post-PR #446 (158a4a94d) semantic split re-land — host 667->670L,
// part 138->277L, zone 119->187L (W3a backfillLessons body carried legit fixes into the part).
// Re-pinned 2026-11-14: host 670->742L via 7e0e5e702 (W1110-A19 RAM-governor timer fix, +75/-2;
// exports 4 -> 7 names, multi-line). Pins moved sha1 -> sha256. Split contract unchanged (G3-G7 green).
// Run: node src/tests/unit/r203-u268-semantic-backfill-split.test.js
"use strict";
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

// [2026-11-04] was a hardcoded author worktree (wt-ame-u268); resolve from the repo.
const WT = path.resolve(__dirname, "../../..");
const HOST = path.join(WT, "src/memory-dci-pure/semantic.js");
const PART = path.join(WT, "src/memory-dci-pure/semantic-backfill-methods.js");
const HOST_SHA = "23aa9ec2aa485695a9e3d8a1bb7bacbc0b8b44b428cc4f3a78c6d3562d6ab214"; // re-pinned 2026-11-18 (scm-init-split PR): absorbed PRE-EXISTING main drift — prior pin 51ba07d373eb (2026-11-15, #2857 trail note) was already stale on pristine origin/main before this PR touched anything; same value as r204 HOST pin (cross-checked)
const PART_SHA = "1424f4541a83fb9b19d00c5e14266ddd35949bb18b683e346899eaf86934fed2"; // re-pinned 2026-12-19 (mac-noderunner-1219): #5204 (2026-12-18, port of window #1153) changed _waitForEmbedder (ONE kick through ensureRunning(), initialize() kept as the fallback) without re-pinning - the prior pin 56706777e419 (2026-11-18) went stale on main, and this file sat red for a day with no runner executing it (scripts/run-node-tests.js, first run: 28/29). Same value as the r204 PART1 pin (cross-checked). Pin proves "no drift", not "unmodified lift" - behaviour is pinned by dci-backfill-fail-abort. Prior trail: re-pinned 2026-11-18 (scm-init-split PR):absorbed PRE-EXISTING main drift — prior pin a5454d5a3cbf (2026-11-16 phase-split) was already stale on pristine origin/main; same value as r204 PART1 pin (cross-checked). Pin proves "no drift", not "unmodified lift" - behaviour is pinned by dci-backfill-fail-abort.
const ZONE_SHA = "7a0925235c7a298e31d545bbdafbe59b483e8bc371b92796eb18717687f1afe3"; // 72L phase-split orchestration (was 187L byte-verbatim) — zone sha re-pinned 2026-11-18 (scm-init-split PR): absorbed PRE-EXISTING main drift INSIDE the zone; ZONE_LINES/anchors unchanged (72L held)
const ZONE_LINES = 72;
const ZONE_ANCHOR = "[W3a 2026-10-22] Backfill lessons into the vector index";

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

const hBuf = fs.readFileSync(HOST);
const hTxt = hBuf.toString("utf8");
const hLines = hTxt.split("\n");
const pBuf = fs.readFileSync(PART);
const pTxt = pBuf.toString("utf8");
const pLines = pTxt.split("\n");

console.log("G1 host shape");
ok(!/\r/.test(hTxt), "host LF-only");
ok(!(hBuf[0] === 0xef && hBuf[1] === 0xbb && hBuf[2] === 0xbf), "host no BOM");
ok(hTxt.endsWith("\n"), "host trailing newline");

console.log("G2 host pin");
ok(sha(hTxt) === HOST_SHA, "host sha256 == pin");
ok(/^class DCISemantic \{/m.test(hTxt), "class decl intact");
const expBlock = (hTxt.match(/module\.exports\s*=\s*\{([\s\S]*?)\n\};/) || [, ""])[1];
const LOCKED_EXPORTS = ["DCISemantic", "computeHeapPct", "governorAction", "_heapUsedPct"];
const missingExports = LOCKED_EXPORTS.filter((n) => !new RegExp(`(^|[\\s,{])${n}\\s*(,|$)`, "m").test(expBlock));
ok(
  missingExports.length === 0,
  "exports intact (4 locked names; missing: " + (missingExports.join(",") || "none") + ")",
);

console.log("G3 zone removed from host");
ok((hTxt.match(/^ {2}async backfillLessons\(/m) || []).length === 0, "backfillLessons def absent from host body");

console.log("G4 part shape + verbatim proof");
ok(!/\r/.test(pTxt), "part LF-only");
ok(sha(pTxt) === PART_SHA, "part sha256 == pin");
const iCls = pLines.indexOf("class SemanticBackfillMethods {");
ok(iCls > 0, "dummy class header present at L" + (iCls + 1));
const ai = pLines.findIndex((l) => l.includes(ZONE_ANCHOR));
let ds = -1;
for (let i = ai; i >= 0; i--) {
  if (pLines[i].trim() === "/**") {
    ds = i;
    break;
  }
}
const mi = pLines.findIndex((l) => l.includes("async backfillLessons("));
let depth = 0,
  seen = false,
  me = -1;
for (let i = mi; i < pLines.length; i++) {
  for (const ch of pLines[i]) {
    if (ch === "{") {
      depth++;
      seen = true;
    }
    if (ch === "}") depth--;
  }
  if (seen && depth === 0) {
    me = i;
    break;
  }
}
ok(ds >= 0 && me > ds, "zone anchors resolved in part (doc L" + (ds + 1) + " .. close L" + (me + 1) + ")");
const zone = pLines.slice(ds, me + 1).join("\n");
ok(me - ds + 1 === ZONE_LINES, "zone exactly " + ZONE_LINES + "L (got " + (me - ds + 1) + ")");
ok(sha(zone) === ZONE_SHA, ZONE_LINES + "L zone == zone sha256 pin (drift detector, NOT byte-verbatim)");
ok(zone.startsWith("  /**"), "zone starts at doc open");
ok(zone.endsWith("  }"), "zone ends with method close");

console.log("G5 wiring");
const REQ = 'const { attachSemanticBackfill } = require("./semantic-backfill-methods.js");';
const WIRE = "attachSemanticBackfill(DCISemantic.prototype);";
ok(hTxt.split(REQ).length - 1 === 1, "require destructure exactly once");
ok(hTxt.split(WIRE).length - 1 === 1, "attach call exactly once");
const iW = hLines.indexOf(WIRE);
const iX = hLines.findIndex((l) => l.startsWith("module.exports"));
ok(iW > 0 && iX > iW, "order: attach < exports");
const iClsH = hLines.findIndex((l) => /^class DCISemantic \{/.test(l));
ok(iClsH > 0 && iW > iClsH, "order: class decl < attach (post-class wiring)");

console.log("G6 runtime attach");
const mdl = require(PART);
ok(typeof mdl.attachSemanticBackfill === "function", "part exports attachSemanticBackfill function");
const proto = {};
mdl.attachSemanticBackfill(proto);
ok(typeof proto.backfillLessons === "function", "prototype gains backfillLessons after attach");
ok(
  pTxt.includes("async backfillLessons(lessonsDir, limit = 500)"),
  "signature pinned: backfillLessons(lessonsDir, limit = 500)",
);
const hostMod = require(HOST);
ok(typeof hostMod.DCISemantic === "function", "host module loads; DCISemantic exported");
ok(
  typeof hostMod.DCISemantic.prototype.backfillLessons === "function",
  "real DCISemantic.prototype has backfillLessons via attach",
);

console.log("G7 behaviour pins (resumable backfill contract)");
ok(pTxt.includes("Array.isArray(lessonsDir)"), "accepts string|string[] (WRONG SET fix)");
ok(pTxt.includes("_writeReady()"), "write gate on _writeReady (WRITE GATE fix)");
ok(/existing keys/i.test(pTxt), "resumable existing-keys worklist (NOT RESUMABLE fix)");
ok(pTxt.includes("stillMissing"), "returns missing count in result");
ok(pTxt.includes('require("./semantic-consts.js")'), "ABORT_STREAK bound via shared consts (seam-2 fix)");

console.log("r203: " + pass + " PASS, " + fail + " FAIL");
process.exitCode = fail === 0 ? 0 : 1;
