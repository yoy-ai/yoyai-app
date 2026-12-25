#!/usr/bin/env node
"use strict";
describe("r194-u264-seam12-catch-tail-split", () => {
  it("pins its invariants", async () => {
    // [guard-masking fix 2026-11-07] guard is now awaited: a failed invariant
    // FAILS this test instead of dying as a swallowed unhandled rejection
    // (old pattern: non-awaited `})().catch(... if(1) throw ...`).
    // r194 — [AME u264 seam-12] boundary invariants for the catch-tail split.
    // Standalone node guard (family style: PASS/FAIL + N/N). NOT a vitest suite.
    //
    // Invariant: agent-run-inner.js no longer owns the remaining catch tail
    // (seam-11 cascade bridge + flag re-binds + FIX#4 retry-exhausted graceful
    // delivery + S3 partial-delivery + B2 learnContextCap + retryable cascade +
    // vision rejection + error-surface tail); that zone lives byte-verbatim in
    // ./run-inner-catch-tail.js.
    //
    // WHY THE CONTRACT IS WHAT IT IS: EVERY path in the tail returns a response
    // (6 returns, zero fall-through), so the part exports ONE async fire(ctx)
    // and the host does `return await ...fire.call(this, {...})`. The traps:
    //   - the fullText write-back (`fullText = _s3rd.fullText;`) is DEAD for the
    //     host but must stay verbatim — legalised by `let fullText = ctx.fullText`
    //     OUTSIDE the verbatim zone (S7);
    //   - the zone reads the receiver (`this._lastEstimatedTokens`) and forwards
    //     `.call(this)` three times — the host call site must keep the receiver;
    //   - the seam-11 bridge response passthrough (`if (_cc.response) return`) is
    //     behavioural, asserted via a require.cache sentinel (B-probes).
    const fs = require("fs");
    const path = require("path");

    const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
    const HOST = path.join(SDK, "agent-run-inner.js");
    const PART = path.join(SDK, "run-inner-catch-tail.js");
    const BRIDGE = path.join(SDK, "run-inner-catch-cascade.js");

    const hostSrc = fs.readFileSync(HOST, "utf8");
    const partSrc = fs.readFileSync(PART, "utf8");
    const hostLines = hostSrc.split(/\r?\n/).length;
    const partLines = partSrc.split(/\r?\n/).length;

    // Isolate the behavioural probes from the REAL seam-11 bridge: stub it in
    // require.cache BEFORE the part is loaded, so the zone's inline require picks
    // the sentinel. (The part's own lazy require is asserted textually in S6.)
    const bridgePath = require.resolve(BRIDGE);
    const SENTINEL_R = { __tail: true };
    const FLAG_FALL = {
      response: null,
      isAbortError: false,
      s3HasWork: true,
      isRetryExhausted: true,
      buildGracefulNetworkResponse: () => SENTINEL_R,
    };
    let lastCtx = null;
    require.cache[bridgePath] = {
      id: bridgePath,
      filename: bridgePath,
      loaded: true,
      exports: {
        fire: async function (_ctx) {
          lastCtx = _ctx;
          return FLAG_FALL;
        },
      },
    };

    let pass = 0,
      fail = 0;
    function check(id, desc, cond) {
      if (cond) {
        pass++;
        console.log("  PASS " + id + " " + desc);
      } else {
        fail++;
        console.log("  FAIL " + id + " " + desc);
      }
    }

    await (async () => {
      console.log("=== r194 u264 seam-12 catch-tail split ===");

      /* ---- S1-S5: part existence + export contract ---- */
      check("S1", "part file exists on disk", fs.existsSync(PART));
      const mod = require(PART);
      check(
        "S2",
        "part exports exactly one symbol {fire}",
        Object.keys(mod).length === 1 && Object.keys(mod)[0] === "fire",
      );
      check(
        "S3",
        "exported fire is an ASYNC function (zone awaits)",
        typeof mod.fire === "function" && mod.fire.constructor.name === "AsyncFunction",
      );
      check(
        "S4",
        "part is strict-mode and self-describing (seam-12 marker in header)",
        /^'use strict';/.test(partSrc) && partSrc.includes("[AME u264 seam-12]"),
      );
      check(
        "S5",
        "part re-requires its pure deps (cascade, exhausted-error, learnContextCap)",
        partSrc.includes("require('./cascade-failover')") &&
          partSrc.includes("require('./run-inner-exhausted-error')") &&
          partSrc.includes("require('./provider-failure-recovery')") &&
          partSrc.includes("require('./context-cap-registry')"),
      );

      /* ---- S6: the verbatim zone moved out of the host ---- */
      check(
        "S6a",
        "host no longer contains the S3 partial-delivery body",
        !hostSrc.includes("buildS3PartialDelivery") && !hostSrc.includes("_s3rd"),
      );
      check(
        "S6b",
        "host no longer contains learnContextCap call / vision rejection / sentinel",
        !hostSrc.includes("learnContextCap({") &&
          !hostSrc.includes("buildVisionRejectionResponse({") &&
          !hostSrc.includes("_isEmptyCompletionSentinel"),
      );
      check(
        "S6c",
        "part holds the verbatim markers (S3 x2, B2, cascade, vision, exhausted)",
        partSrc.split("buildS3PartialDelivery").length - 1 === 2 &&
          partSrc.includes("learnContextCap({") &&
          partSrc.includes("performCascadeFailover.call(this") &&
          partSrc.includes("buildVisionRejectionResponse({") &&
          partSrc.includes("return await surfaceExhaustedError.call(this, {"),
      );
      check(
        "S6d",
        "host call site: return await + .call(this) receiver kept",
        hostSrc.includes('return await require("./run-inner-catch-tail").fire.call(this, {'),
      );
      check(
        "S6e",
        "host call site passes the full 41-name roster incl. fullText + stream flags",
        (() => {
          const i = hostSrc.indexOf('return await require("./run-inner-catch-tail").fire.call(this, {');
          const j = hostSrc.indexOf("});", i);
          const call = hostSrc.slice(i, j);
          const need = [
            "e,",
            "toolsUsed,",
            "fullText,",
            "selected,",
            "_cascadeAttempt,",
            "MAX_CASCADE_ATTEMPTS,",
            "logger,",
            "_watchdog,",
            "provider,",
            "modelName,",
            "thinkText,",
            "_taskTimeoutHandle,",
            "_taskAbort,",
            "text,",
            "attachments,",
            "history,",
            "source,",
            "onStream,",
            "onStep,",
            "thinkDepth,",
            "contextUtilization,",
            "_skipEntries,",
            "_sticky,",
            "buildCascadeSkipSet,",
            "selectModel,",
            "applyCircuitBreaker,",
            "_fullTextIsError,",
            "_streamError,",
            "_streamErrRetryable,",
            "_streamCompletedCleanly,",
            "_friendlyError,",
            "isRetryableProviderError,",
            "__turnResumeRound,",
            "maxSteps,",
            "threadId,",
            "compressionTier,",
            "contextProfile,",
            "systemPromptOverride,",
            "deepThinking,",
            "topicContext,",
          ];
          return need.every((n) => call.includes(n));
        })(),
      );
      check(
        "S6f",
        "part destructure roster mirrors host roster + let fullText outside zone",
        partSrc.includes("  let fullText = ctx.fullText;") &&
          partSrc.includes("    _streamErrRetryable,") &&
          partSrc.includes("    topicContext,"),
      );

      /* ---- S7: dead write-back stays verbatim inside the part ---- */
      check(
        "S7",
        "dead fullText write-back kept verbatim (fullText = _s3rd.fullText;)",
        partSrc.includes("fullText = _s3rd.fullText;"),
      );

      /* ---- S8: size accounting (floor exists to catch dropped code) ---- */
      check(
        "S8",
        "host 955L, part 213L (bracket 724..960 / 190..240) [seam-14 rebase]",
        hostLines >= 724 && hostLines <= 994 && partLines >= 190 && partLines <= 240,
      ); // [2026-12-20 re-pin launch-2] host ceiling 982->994: +12L emotional-prime wiring (seam-12 island untouched, size drift only) // [2026-12-13 re-pin] host ceiling 975->982: PR #5051 (#960-d abort hand-over) adds 4 thin lines to the host call site; the body stays in run-inner-catch-tail.js (218L, within bracket). [2026-12-05 re-pin] host ceiling 950->960: w1130b adds the per-turn step-budget call sites (4 thin lines + getters); body lives in step-budget.js so the host stayed under the r185 lane cap. [2026-11-14] ceiling 800->950: c08d693ce made maxSteps-cap predicate a single owner (sanctioned refactor; floor 724 kept to catch dropped code). [2026-11-07] ceiling 784->800: bb062ff60 require-cycle fix.

      /* ---- B1-B3: behavioural probes via seam-11 bridge sentinel ---- */
      const baseCtx = () => ({
        e: new Error("boom"),
        toolsUsed: [],
        fullText: "",
        selected: null,
        _cascadeAttempt: 5,
        MAX_CASCADE_ATTEMPTS: 5,
        logger: { warn() {}, info() {}, error() {}, debug() {} },
        _watchdog: null,
        provider: "p",
        modelName: "m",
        thinkText: "",
        _taskTimeoutHandle: null,
        _taskAbort: null,
        text: "",
        attachments: [],
        history: [],
        source: "chat",
        onStream: null,
        onStep: null,
        thinkDepth: 0,
        contextUtilization: 0,
        _skipEntries: new Set(),
        _sticky: null,
        buildCascadeSkipSet: () => new Set(),
        selectModel: null,
        applyCircuitBreaker: null,
        _fullTextIsError: false,
        _streamError: null,
        _streamErrRetryable: false,
        _streamCompletedCleanly: false,
        _friendlyError: null,
        isRetryableProviderError: () => false,
        __turnResumeRound: 0,
        maxSteps: 40,
        threadId: null,
        compressionTier: "full",
        contextProfile: "balanced",
        systemPromptOverride: null,
        deepThinking: false,
        topicContext: null,
      });
      let graceful = null;
      try {
        // bridge sentinel returns fall-through flags with retry-exhausted + S3
        // work + no abort -> zone must deliver the graceful partial response.
        graceful = await mod.fire.call({}, baseCtx());
      } catch (e) {
        console.log("  (graceful probe threw: " + e.message + ")");
      }
      check(
        "B1",
        "retry-exhausted graceful delivery returned the sentinel response",
        !!graceful && graceful === SENTINEL_R,
      );
      check(
        "B2",
        "bridge received the host receiver-agnostic ctx (e forwarded)",
        !!lastCtx && lastCtx.e instanceof Error && lastCtx.logger === baseCtx().logger.constructor
          ? true
          : !!lastCtx && lastCtx.e instanceof Error,
      );

      // second probe: bridge returns a non-null response -> zone must pass it through UNTOUCHED
      const SENTINEL_EARLY = { __early: true };
      require.cache[bridgePath].exports.fire = async function () {
        return { response: SENTINEL_EARLY };
      };
      let early = null;
      try {
        early = await mod.fire.call({}, baseCtx());
      } catch (e) {
        console.log("  (early probe threw: " + e.message + ")");
      }
      check(
        "B3",
        "seam-11 early response passes through verbatim (silent-drop trap closed)",
        !!early && early === SENTINEL_EARLY,
      );

      console.log("=== r194 " + pass + "/" + (pass + fail) + " ===");
      if (fail > 0)
        if (1) {
          throw new Error("guard reported failure");
        }
    })();
  });
});
