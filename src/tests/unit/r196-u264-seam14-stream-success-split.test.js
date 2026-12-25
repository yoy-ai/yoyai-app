#!/usr/bin/env node
"use strict";
describe("r196-u264-seam14-stream-success-split", () => {
  it("pins its invariants", async () => {
    // [guard-masking fix 2026-11-07] guard is now awaited: a failed invariant
    // FAILS this test instead of dying as a swallowed unhandled rejection
    // (old pattern: non-awaited `})().catch(... if(1) throw ...`).
    // r196 — [AME u264 seam-14] boundary invariants for the stream-success split.
    // Standalone node guard (family style: PASS/FAIL + N/N). NOT a vitest suite.
    //
    // Invariant: agent-run-inner.js no longer owns the stream-consume +
    // success-finalize island (consumeStreamWithTimers wiring, S1 recovery,
    // truncation hint, ledger/playbook closeout, token accounting, onStream(null),
    // post-response fire, empty-response fallback, quality gate); that zone lives
    // VERBATIM (163L, zone sha1 07f25b14a94d) in
    // src/runtime/sdk/run-inner-stream-success.js. Host keeps a ctx-passing stub
    // with .call(this) and explicit let re-binds; success return reads the handle
    // copy of attachments while the catch path keeps the ORIGINAL input param.
    const fs = require("fs");
    const path = require("path");
    const ROOT = path.resolve(__dirname, "..", "..", "..");
    const HOST = path.join(ROOT, "src", "runtime", "sdk", "agent-run-inner.js");
    const PART = path.join(ROOT, "src", "runtime", "sdk", "run-inner-stream-success.js");
    const sha1 = (s) => require("crypto").createHash("sha1").update(s, "utf8").digest("hex");
    let pass = 0,
      fail = 0;
    const check = (name, fn) => {
      try {
        if (!fn()) throw new Error("check returned false");
        pass++;
        console.log("PASS " + name);
      } catch (e) {
        fail++;
        console.log("FAIL " + name + " :: " + (e && e.message ? e.message : e));
      }
    };
    await (async () => {
      const hostSrc = fs.readFileSync(HOST, "utf8");
      const partSrc = fs.readFileSync(PART, "utf8");
      const hostLines = hostSrc.split(/\r?\n/).length;
      const partLines = partSrc.split(/\r?\n/).length;
      const zm = partSrc.match(/\[seam-14 verbatim zone start\]\n([\s\S]*?)\n\s*\/\/ \[seam-14 verbatim zone end\]/);
      check(
        "G1 part exists, strict, exports exactly {fire}",
        () =>
          // [2026-11-04] quote style widened: the repo pre-commit (biome) normalises
          // 'use strict' to "use strict" — a formatter pass flipped it and red-lined
          // CI while the semantic contract (strict header + exact export) was intact.
          /^['"]use strict['"];/.test(partSrc) && /module\.exports = \{ fire \};/.test(partSrc),
      );
      check(
        "G2 verbatim zone present in part, sha1 f1e5ca2ef6de",
        () =>
          // [2026-11-04] re-pinned: the zone gained the API-health-monitor success
          // bridge (reportSuccess with real latency, ~20L, sandbox#1164). Same
          // treatment as the r96 chatTarget / r204 warm-up re-pins: the guard's job
          // is to catch UNREVIEWED edits — this one is reviewed and documented.
          // [2026-12-21 re-pin root-fix empty-answer recovery] zone gained the bounded
          // re-ask after an empty answer (empty-answer-recovery.js: ai@6 exits the loop
          // before stopWhen when a step has no tool calls). Measured 4x on 2026-12-20.
          // [2026-12-16 re-pin Charles #5188] zone gained the empty-response LIVE-PAINT block
          // (+17L after buildEmptyResponseFallback: _fullTextIsError = true + onStream(fullText)) —
          // Fay 09:06/10:03 "no reply, no error": the fallback text never reached the bubble.
          !!zm && sha1(zm[1]).startsWith("f1e5ca2ef6de"),
      );
      check(
        "G3 zone content anchors intact (S1/truncation/playbook/quality-gate)",
        () =>
          /S1 REVISED/.test(zm[1]) &&
          /buildTruncationHint/.test(zm[1]) &&
          /firePlaybookCapture/.test(zm[1]) &&
          /runQualityGate/.test(zm[1]) &&
          /buildEmptyResponseFallback/.test(zm[1]) &&
          /accountTokens/.test(zm[1]) &&
          /onStream\(null\)/.test(zm[1]),
      );
      check(
        "G4 host no longer owns the island (no consume call site, no S1 block, no banner)",
        () =>
          !/consumeStreamWithTimers\(\{/.test(hostSrc) &&
          !hostSrc.includes("STREAM IDLE TIMEOUT") &&
          !hostSrc.includes("S1 REVISED"),
      );
      check("G5 host stub wiring: require + .fire.call(this", () =>
        hostSrc.includes('require("./run-inner-stream-success").fire.call(this, {'),
      );
      check("G6 host re-binds every let flag from handle", () =>
        [
          "fullText = _scs.fullText;",
          "thinkText = _scs.thinkText;",
          "_streamError = _scs.streamError;",
          "_streamErrRetryable = _scs.streamErrRetryable;",
          "_fullTextIsError = _scs.fullTextIsError;",
          "_streamCompletedCleanly = _scs.streamCompletedCleanly;",
          "_idleTimer = _scs.idleTimer;",
          "_watchdog = _scs.watchdog;",
          "_toolRunning = _scs.toolRunning;",
          "const _usageData = _scs.usageData;",
          "const _attachments = _scs.attachments;",
        ].every((s) => hostSrc.includes(s)),
      );
      check(
        "G7 success return reads handle copy of attachments; catch keeps input param",
        () =>
          hostSrc.includes("attachments: _attachments,") &&
          /return await require\("\.\/run-inner-catch-tail"\)\.fire\.call\(this,/.test(hostSrc),
      );
      check("G8 ctx contract: host stub keys === part destructure keys", () => {
        const m = hostSrc.match(/run-inner-stream-success"\)\.fire\.call\(this, \{([\s\S]*?)\n    \}\);/);
        if (!m) throw new Error("stub ctx not found");
        const hostKeys = m[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .sort();
        const pm = partSrc.match(/async function fire\(ctx\) \{\n  let \{([\s\S]*?)\n  \} = ctx;/);
        if (!pm) throw new Error("part destructure not found");
        const partKeys = pm[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .sort();
        if (hostKeys.length !== partKeys.length)
          throw new Error("key count " + hostKeys.length + " vs " + partKeys.length);
        for (let i = 0; i < hostKeys.length; i++)
          if (hostKeys[i] !== partKeys[i]) throw new Error("key mismatch: " + hostKeys[i] + " vs " + partKeys[i]);
        return true;
      });
      check(
        "G9 receiver writes stay verbatim inside part zone",
        () =>
          /this\._lastActionLedger =/.test(zm[1]) &&
          /this\._lastTurnTime =/.test(zm[1]) &&
          /this\._lastToolsUsed =/.test(zm[1]),
      );
      check("G10 host dead-import hygiene: zone-dead module names not re-referenced in host", () => {
        const dead = [
          "consumeStreamWithTimers",
          "collectToolAttachments",
          "recordToolResultDigest",
          "recordToolCall",
          "appendReasoningDelta",
          "logReasoningEnd",
          "consumeTextDelta",
          "isToolInputChunk",
          "isToolSettlementChunk",
          "describeToolFailure",
        ];
        const offenders = dead.filter((n) => new RegExp("(?<![\\w$.])" + n + "(?![\\w$])").test(hostSrc));
        if (offenders.length) throw new Error("still referenced: " + offenders.join(","));
        return true;
      });
      check("G11 part module loads and exports fire()", () => {
        const mod = require(PART);
        if (!mod || typeof mod.fire !== "function") throw new Error("exports malformed");
        return true;
      });
      check(
        "G12 size accounting: host 754L bracket, part ~282L bracket",
        () =>
          // [2026-11-04] part bracket widened +20: the health-monitor bridge (#1164)
          // landed inside the island. 282L at re-pin time.
          // [2026-12-16 re-pin #5188] part ceiling 294 -> 316 at 296L: the empty-response live-paint
          // block (+17L) lives in the seam-14 zone. Host bracket unchanged (978L).
          hostLines >= 724 && hostLines <= 994 && partLines >= 224 && partLines <= 345, // [2026-12-21 re-pin root-fix] part ceiling 316 -> 345 at 335L: +18L bounded empty-answer re-ask (empty-answer-recovery.js) inside the seam-14 zone (G2 sha re-pinned). Host unchanged (990L). // [2026-12-20 re-pin launch-2] host 982->994: +12L emotional-prime wiring (seam-14 island untouched, G2 sha green — size drift only) // [2026-12-13 re-pin #5051 #960-d] host 975->982: +4L agent-run-inner.js (974->978L), island sha green, // [2026-11-13 re-pin] host ceiling 820->960 at 935L: sanctioned NON-seam-14 growth — c96125fa8(+46 V6 P2 archive-first) f48f54ac2(+11 V6 P3 telemetry) 234d75651(+57 A106 restore) c56cfe8d3(+12 history sanitize) ed37c9fe1(+9 prompt window cap); G2 verbatim-zone sha d675215d0d48 + G4-G10 island-shape checks all green = island untouched, pure size-ratchet drift
      );
      check("G13 EOL hygiene: part is LF-only", () => !partSrc.includes("\r"));
      check("G14 r186 roster lists r196", () =>
        fs
          .readFileSync(path.join(ROOT, "src", "tests", "unit", "r186-u264-seam5-boundary-invariants.test.js"), "utf8")
          .includes("r196-u264-seam14-stream-success-split.test.js"),
      );
      console.log("=== r196: " + pass + "/" + (pass + fail) + " ===");
      if (fail === 0 ? 0 : 1) {
        throw new Error("guard reported failure");
      }
    })();
  });
});
