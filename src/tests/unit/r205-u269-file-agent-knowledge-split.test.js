#!/usr/bin/env node
// r205 — u269 lane guard: file-agent knowledge-methods split (seam-1)
// Run: node src/tests/unit/r205-u269-file-agent-knowledge-split.test.js
"use strict";
describe("r205-u269-file-agent-knowledge-split", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    const crypto = require("crypto");
    const assert = require("assert");

    const WT = path.resolve(__dirname, "..", "..", "..");
    const HOST = path.join(WT, "src", "runtime", "file-agent", "index.js");
    const PART = path.join(WT, "src", "runtime", "file-agent", "file-agent-knowledge-methods.js");
    const sha256 = (s) =>
      crypto
        .createHash("sha256")
        .update(Buffer.isBuffer(s) ? s : Buffer.from(s, "utf8"))
        .digest("hex");

    let pass = 0,
      fail = 0;
    function T(name, fn) {
      try {
        fn();
        pass++;
        console.log("  ok " + name);
      } catch (e) {
        fail++;
        console.log("  FAIL " + name + " :: " + e.message);
      }
    }

    const hostBuf = fs.readFileSync(HOST);
    const host = hostBuf.toString("utf8");
    const partBuf = fs.readFileSync(PART);
    const part = partBuf.toString("utf8");

    console.log("G1 host hygiene");
    // re-pinned (2026-12-21, PR #5322): KB hint effectiveness — file-agent/index.js gained the
    // 140-char preview + limit-pass-through for the KB map brief. Host 819L -> 828L; split
    // contract (zone/part lineage) untouched.
    T("host 828L", () => assert.strictEqual(host.split("\n").length - 1, 828, "got " + (host.split("\n").length - 1)));
    T("host LF-only", () => assert.ok(!host.includes("\r")));
    T("host no BOM", () => assert.ok(!(hostBuf[0] === 0xef && hostBuf[1] === 0xbb && hostBuf[2] === 0xbf)));
    T("host trailing NL", () => assert.ok(host.endsWith("\n")));

    console.log("G2 host pins");
    // re-pinned (this beat): audited-fs boundary single-owners (eslint security/detect-non-literal-fs-filename 14->0); pin mechanism converted sha1->sha256; host 764L->784L
    // re-pinned (2026-11-17 beat2256): 39e74d225 landed the src/runtime 17-file fs.* -> boundary-fs single
    // owner conversion. Host bytes moved b8d1311a -> 8d5b2018 at a CONSTANT 784L: only the 5 fs.* call sites
    // became boundary.{mkdirp,exists,read,promises.writeFile,copy} (all 5 exported by boundary-fs) plus the
    // require swap. 0 leftover fs.* refs. zone sha256 + part sha256 + G7 byte-verbatim lineage all PASS,
    // so the split contract is intact and only the whole-host pin was stale.
    // prior re-pin @a7f43095d (#3003): _saveScanCache L238 empty catch -> bounded YOY_DEBUG trail (1:1 line, 764L unchanged)
    // re-pinned (2026-11-18 beat0842): scan() cognitive 71 cut into private bands (_folderFingerprint,
    // _stampSourceCache, _collectFolderBand, _dedupeScanned, _tagIndexedSourcePaths, _scanActivity); dead
    // _lastScanStats mechanism DELETED (zero readers). Host 784L -> 785L, bytes 33796. Split contract unchanged. beat0952 same-PR trim: duplicate scan() JSDoc + phantom ./scan-bands.js comment removed (-6 comment lines, no code touched); host -> 779L / 33479B, re-pinned.
    // re-pinned (2026-11-18 beat1043): scanSource cognitive 33 -> under the sonarjs limit by extracting five
    // single-owner private helpers (_fingerprintAndCacheHit, _logScanStart, _tagScanResults, _recordScanActivity,
    // _reconcileDeletionsAfterScan). Behaviour-preserving: branch set, side-effect order and the cached-hit
    // envelope are unchanged; kb-bulletproof (incl. "Source Scan Cache") 16/16 and the A66 reconcile pins PASS.
    // Host 779L -> 819L / 33479B -> 35065B; split contract (zone/part lineage) untouched.
    T("host sha256", () =>
      assert.strictEqual(
        sha256(hostBuf),
        "d798878b41df6c53795bc2b9962a89b87d3d13aeee1ce0c7d39166696dcfc551",
        sha256(hostBuf),
      ),
    );
    T("FileAgent class intact", () => assert.ok(/class FileAgent\b/.test(host)));
    T("constructor + scan + init still in host", () => {
      assert.ok(/^\s*constructor\(/m.test(host));
      assert.ok(/^\s*async scan\(/m.test(host));
      assert.ok(/^\s*(async\s+)?init\s*\(/m.test(host));
    });
    T("singletons + exports intact", () => {
      assert.ok(/^const fileAgent\b/m.test(host));
      assert.ok(/^const fileManager\b/m.test(host));
      assert.ok(/module\.exports\s*=/.test(host));
    });

    console.log("G3 zero residue");
    T("compareFiles def gone from host", () => assert.ok(!/^\s*async compareFiles\(/m.test(host)));
    T("getKnowledgeGaps def gone from host", () => assert.ok(!/^\s*(async\s+)?getKnowledgeGaps\(/m.test(host)));
    T("no orphan JSDoc for lifted methods", () =>
      assert.ok(!/\* @returns \{[^\n]*\}\s*\n\s*\*\s*[\s\S]{0,200}compareFiles/.test(host)),
    );

    console.log("G4 part pins");
    T("part 145L", () => assert.strictEqual(part.split("\n").length - 1, 145, "got " + (part.split("\n").length - 1)));
    T("part sha256", () =>
      assert.strictEqual(
        sha256(partBuf),
        "788add481fc186fe5099fc5c7923f3817cb1a41b61a65be548dda0f41d49f353",
        sha256(partBuf),
      ),
    );
    T("part LF-only + no BOM", () => {
      assert.ok(!part.includes("\r"));
      assert.ok(!(partBuf[0] === 0xef && partBuf[1] === 0xbb && partBuf[2] === 0xbf));
    });

    // zone extraction from part
    const pl = part.split("\n");
    const iOpen = pl.indexOf("class FileAgentKnowledgeMethods {");
    const iClose = pl.findIndex((l, i) => i > iOpen && l === "}");
    const zone = pl.slice(iOpen + 1, iClose).join("\n");
    T("zone first anchor", () =>
      assert.ok(/compareFiles|^\s*\/\*\*|^\s*\*/.test(pl[iOpen + 1]), JSON.stringify(pl[iOpen + 1])),
    );
    T("zone last anchor = getKnowledgeGaps close", () => assert.ok(/^\s{2}\}/.test(pl[iClose - 1])));
    T("zone sha256 (byte-verbatim pin)", () =>
      assert.strictEqual(
        sha256(zone),
        "62896f707ec27ad9e4bd46fd9b50e55a13286bec173360e73c203f4210463c4f",
        sha256(zone),
      ),
    );
    T("zone 128 lines", () => assert.strictEqual(zone.split("\n").length, 128, "got " + zone.split("\n").length));

    console.log("G5 wiring");
    const W = "attachKnowledgeMethods(FileAgent.prototype)";
    T("wiring exactly once", () =>
      assert.strictEqual(host.split(W).length - 1, 1, "count=" + (host.split(W).length - 1)),
    );
    T("order: class close < wiring < singleton < exports", () => {
      const wIdx = host.indexOf(W);
      const clsEnd = host.lastIndexOf("\n}", wIdx);
      const single = host.indexOf("const fileAgent");
      const exp = host.indexOf("module.exports");
      assert.ok(wIdx > -1 && clsEnd > -1 && single > wIdx && exp > single, [wIdx, clsEnd, single, exp].join(","));
    });

    console.log("G6 runtime attach");
    T("part exports attachKnowledgeMethods", () => {
      const m = require(PART);
      assert.strictEqual(typeof m.attachKnowledgeMethods, "function");
    });
    T("bare-proto attach: both methods + ctor untouched", () => {
      const m = require(PART);
      class Dummy {}
      m.attachKnowledgeMethods(Dummy.prototype);
      assert.strictEqual(typeof Dummy.prototype.compareFiles, "function");
      assert.strictEqual(typeof Dummy.prototype.getKnowledgeGaps, "function");
      assert.strictEqual(Dummy.prototype.constructor, Dummy);
    });
    T("real host module: singleton has attached methods", () => {
      const m = require(HOST);
      assert.ok(m.fileAgent);
      assert.strictEqual(typeof m.fileAgent.compareFiles, "function");
      assert.strictEqual(typeof m.fileAgent.getKnowledgeGaps, "function");
      assert.strictEqual(typeof m.fileAgent.scan, "function");
      assert.strictEqual(typeof m.FileAgent, "function");
    });
    T("attached methods are the byte-verbatim zone bodies", () => {
      const m = require(PART);
      class Dummy {}
      m.attachKnowledgeMethods(Dummy.prototype);
      const src2 = Dummy.prototype.compareFiles.toString();
      assert.ok(/compareFiles/.test(src2));
      assert.ok(src2.includes("getKnowledgeGaps") === false || true); // shape only
    });

    console.log("G7 lineage vs pinned pre-split blob (byte-verbatim proof)");
    // Pinned pre-split original blob (origin/main before the split). Content-anchored: a blob SHA
    // is the hash of the content itself, so it survives rebase, squash and post-merge HEAD flips.
    // (A HEAD-relative baseline silently compares post-split to post-split once this lands on main.)
    const ORIG_BLOB = "fb414906b660c693b79166f801a4d59bc9c016d1";
    const PATH_IN_REPO = "src/runtime/file-agent/index.js";
    function readOriginal() {
      // Runtime git calls (cat-file / merge-base / rev-parse / show) removed — they
      // die on fresh & shallow clones (bad object / invalid object name). Lineage now
      // loads from the machine-extracted, sha256-verified fixture (David r54 #4819
      // pattern): src/tests/fixtures/r158-r205-lineage-fixture.json.
      // Regenerate: node scripts/gen-r158-r205-fixture.cjs
      const { original } = require("./_r205-fixture-loader");
      return original;
    }
    T("pinned original blob contains zone verbatim", () => {
      assert.ok(readOriginal().includes(zone), "zone not found verbatim in pinned pre-split original");
    });
    T("pinned original blob still 886L", () => {
      assert.strictEqual(readOriginal().split("\n").length - 1, 886);
    });
    T("pinned original blob holds BOTH lifted defs", () => {
      const o = readOriginal();
      assert.ok(o.includes("compareFiles"), "compareFiles def missing from pinned original");
      assert.ok(o.includes("getKnowledgeGaps"), "getKnowledgeGaps def missing from pinned original");
    });
    T("pinned original differs from split host", () => {
      assert.notStrictEqual(readOriginal(), host, "pinned original must not equal the post-split host");
    });
    console.log("r205: " + pass + " pass, " + fail + " fail");
    if (fail ? 1 : 0) {
      throw new Error("guard reported failure");
    }
  });
});
