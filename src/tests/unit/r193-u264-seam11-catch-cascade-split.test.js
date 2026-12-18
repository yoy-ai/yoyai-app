#!/usr/bin/env node
"use strict";
describe("r193-u264-seam11-catch-cascade-split", () => {
  it("pins its invariants", async () => {
    // [guard-masking fix 2026-11-07] guard is now awaited: a failed invariant
    // FAILS this test instead of dying as a swallowed unhandled rejection
    // (old pattern: non-awaited `})().catch(... if(1) throw ...`).
    // r193 — [AME u264 seam-11] boundary invariants for the catch-cascade split.
    // Standalone node guard (family style: PASS/FAIL + N/N). NOT a vitest suite.
    //
    // Invariant: agent-run-inner.js no longer owns the first 100L of the catch
    // clause (#960 runtime-abort cascade + user-abort classification + FIX #4
    // retry classify + #960-b no-work retry cascade); that zone lives byte-verbatim
    // in ./run-inner-catch-cascade.js.
    //
    // WHY THE CONTRACT IS WHAT IT IS (the trap this guard exists for):
    //   the zone has THREE early `return`s of a response (two cascade calls whose
    //   results may be Promises, one abort delivery). A naive wrapper that only
    //   returns {response: null} on fall-through SILENTLY DROPS all three exits —
    //   every guard would stay green while cascades stop happening. So:
    //     - inner `zone(ctx)` is SYNC and byte-verbatim (zone has no await);
    //     - fall-through returns {__fall:true, flags...};
    //     - outer `fire(ctx)` is ASYNC and maps early exits to {response: await _r};
    //     - host call site awaits and does `if (_cc.response) return _cc.response;`
    //   The zone READS live host state (no writes back): the 28-name ctx is a
    //   snapshot of catch-time values; the only names written inside the zone are
    //   zone-scoped consts — asserted via S5/S6 + the free-name audit in surgery.
    const fs = require("fs");
    const path = require("path");

    const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
    const HOST = path.join(SDK, "agent-run-inner.js");
    const PART = path.join(SDK, "run-inner-catch-cascade.js");
    const CASCADE = path.join(SDK, "cascade-failover.js");

    const hostSrc = fs.readFileSync(HOST, "utf8");
    const partSrc = fs.readFileSync(PART, "utf8");
    const hostLines = hostSrc.split(/\r?\n/).length;
    const partLines = partSrc.split(/\r?\n/).length;
    // [seam-12] the seam-11 bridge + flag re-binds moved into run-inner-catch-tail.js (see r194); H1-H4 read the tail.
    const TAIL = path.join(SDK, "run-inner-catch-tail.js");
    const tailCode = fs
      .readFileSync(TAIL, "utf8")
      .split(/\r?\n/)
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");

    // Isolate the behavioural probes from the REAL cascade module: stub it in
    // require.cache BEFORE the part is loaded, so zone()'s inline require picks
    // the sentinel. (The part's own source-level import is asserted textually in S9.)
    const cascadePath = require.resolve(CASCADE);
    const SENTINEL = { __cascade: true };
    require.cache[cascadePath] = {
      id: cascadePath,
      filename: cascadePath,
      loaded: true,
      exports: {
        performCascadeFailover: async function () {
          return SENTINEL;
        },
      },
    };

    const tally = require("./helpers/guard-tally")();
    const check = tally.check;
    // tally.pass/tally.fail now live on the tally owner (helpers/guard-tally.js)

    await (async () => {
      console.log("=== r193 u264 seam-11 catch-cascade split ===");

      /* ---- S1-S4: part existence + export contract ---- */
      check("S1", "part file exists on disk", fs.existsSync(PART));
      const mod = require(PART);
      check(
        "S2",
        "part exports exactly one symbol {fire}",
        Object.keys(mod).length === 1 && Object.keys(mod)[0] === "fire",
      );
      check(
        "S3",
        "exported fire is an ASYNC function (early exits may be Promises)",
        typeof mod.fire === "function" && mod.fire.constructor.name === "AsyncFunction",
      );

      const pLines = partSrc.split(/\r?\n/);
      const zoneStart = pLines.findIndex((l) => l.includes("function zone(ctx)"));
      check(
        "S4",
        "inner zone(ctx) exists and is a PLAIN (sync) function",
        zoneStart >= 0 && !/async function zone/.test(partSrc),
      );

      /* ---- S5-S7: zone purity + fall-through contract ---- */
      const zoneEnd = pLines.findIndex((l, i) => i > zoneStart && l === "}");
      const zoneBody = zoneStart >= 0 && zoneEnd > zoneStart ? pLines.slice(zoneStart, zoneEnd).join("\n") : "";
      check("S5", "zone body contains NO await (sync wrapper stays legal)", !/\bawait\b/.test(zoneBody));
      check(
        "S6",
        "zone body contains NO `this.` member access (receiver passes through .call text only)",
        !/this\s*\./.test(zoneBody),
      );
      check(
        "S7",
        "zone fall-through returns the {__fall:true} discriminator with 4 flags + builder",
        /return\s*\{\s*__fall:\s*true/.test(partSrc) &&
          ["isAbortError", "s3HasWork", "isRetryExhausted", "buildGracefulNetworkResponse"].every((n) =>
            partSrc.includes("    " + n + ":"),
          ),
      );

      /* ---- S8-S10: ctx surface + routing ---- */
      // [^{}]+ keeps the match INSIDE one destructure block (first-run lesson:
      // [\s\S]*? swalled everything between the require-block and the ctx block)
      const ctxBlock = (partSrc.match(/const\s*\{([^{}]+)\}\s*=\s*ctx\s*;/) || [null, ""])[1];
      const ctxNames = ctxBlock
        .split(/[\n,]/)
        .map((x) => x.trim())
        .filter(Boolean);
      const EXPECT_CTX = [
        "e",
        "toolsUsed",
        "fullText",
        "selected",
        "_cascadeAttempt",
        "MAX_CASCADE_ATTEMPTS",
        "logger",
        "_watchdog",
        "provider",
        "modelName",
        "thinkText",
        "_taskTimeoutHandle",
        "_taskAbort",
        "text",
        "attachments",
        "history",
        "source",
        "onStream",
        "onStep",
        "thinkDepth",
        "contextUtilization",
        "_skipEntries",
        "_sticky",
        "buildCascadeSkipSet",
        "resolveNextLabel",
        "selectModel",
        "applyCircuitBreaker",
        "fullTextIsError: _fullTextIsError",
        "actionLedger",
        "toolResultDigest",
      ];
      check(
        "S8",
        "zone destructures exactly the 30-name ctx contract, in order",
        ctxNames.length === EXPECT_CTX.length && EXPECT_CTX.every((n, i) => ctxNames[i] === n),
      );
      check(
        "S9",
        "part imports performCascadeFailover from ./cascade-failover (owner unchanged)",
        /const\s*\{\s*performCascadeFailover\s*\}\s*=\s*require\('\.\/cascade-failover'\)/.test(partSrc),
      );
      check(
        "S10",
        "zone uses .call(this, ...) for cascade calls (host receiver preserved)",
        (partSrc.match(/performCascadeFailover\.call\(this/g) || []).length === 3,
      );

      /* ---- H1-H5: host side ---- */
      const hostCode = hostSrc
        .split(/\r?\n/)
        .filter((l) => !/^\s*\/\//.test(l))
        .join("\n");
      check(
        "H1",
        "tail part awaits the bridge fire: `await require(...).fire.call(this, {`",
        /await require\(["']\.\/run-inner-catch-cascade["']\)\.fire\.call\(this, \{/.test(tailCode),
      );
      check(
        "H2",
        "tail part maps early exit: `if (_cc.response) return _cc.response;`",
        tailCode.includes("if (_cc.response) return _cc.response;"),
      );
      for (const [k, v] of [
        ["_isAbortError", "isAbortError"],
        ["_s3_hasWork", "s3HasWork"],
        ["_isRetryExhausted", "isRetryExhausted"],
      ]) {
        check(
          "H3:" + k,
          "tail part re-binds " + k + " from _cc." + v + " before the catch tail uses it",
          new RegExp("const " + k + " = _cc\\." + v + ";").test(tailCode),
        );
      }
      check(
        "H4",
        "tail part re-binds buildGracefulNetworkResponse from _cc",
        /const buildGracefulNetworkResponse = _cc\.buildGracefulNetworkResponse;/.test(tailCode),
      );
      check(
        "H5",
        "zone-scoped privates stay OUT of host (no _abortReasonText/_isRuntimeAbort/_runtimeAbortNoWork/_ab.)",
        !hostCode.includes("_abortReasonText") &&
          !hostCode.includes("_isRuntimeAbort") &&
          !hostCode.includes("_runtimeAbortNoWork") &&
          !hostCode.includes("_ab."),
      );

      /* ---- H6-H8: no collapse + size bracket ---- */
      check(
        "H6",
        "no full namespace collapse (_sc) — audit surface stays verbatim",
        !/(^|[^\w$])_sc(?![\w$])/m.test(hostCode) && !/(^|[^\w$])_sc(?![\w$])/m.test(partSrc),
      );
      const CEILING = 1150,
        FLOOR = 700; // [seam-14] floor((754-50)/50)*50
      check(
        "H7",
        "host size bracketed after seam-11 (" + FLOOR + "L <= " + hostLines + "L <= " + CEILING + "L)",
        hostLines <= CEILING && hostLines >= FLOOR,
      );
      // [#960-d 2026-12-09] ceiling 200L -> 250L (round-50 bracket, same convention as H7).
      // The with-work hand-over block is a deliberate part of this zone: +74L vs
      // main@3a5d176c0 (167L) = 19 comment + 55 code. If the part grows past this
      // bracket again, split the zone instead of raising it.
      const PART_CEILING = 250;
      check(
        "H8",
        "part size sane (150L <= " + partLines + "L <= " + PART_CEILING + "L)",
        partLines >= 150 && partLines <= PART_CEILING,
      );

      /* ---- B1-B3: behaviour — discriminator + early-exit mapping really work ---- */
      const baseCtx = () => ({
        e: new Error("plain failure"),
        toolsUsed: [],
        fullText: "",
        selected: null,
        _cascadeAttempt: 9,
        MAX_CASCADE_ATTEMPTS: 3,
        logger: { info() {}, warn() {}, debug() {} },
        _watchdog: null,
        provider: "p",
        modelName: "m",
        thinkText: "",
        _taskTimeoutHandle: null,
        _taskAbort: null,
        text: "",
        attachments: [],
        history: [],
        source: "test",
        onStream() {},
        onStep() {},
        thinkDepth: 0,
        contextUtilization: null,
        _skipEntries: new Set(),
        _sticky: null,
        buildCascadeSkipSet: () => new Set(),
        resolveNextLabel: () => null,
        selectModel: null,
        applyCircuitBreaker: null,
        fullTextIsError: false,
      });
      let early = null,
        fell = null;
      try {
        // fall-through: benign error, attempts exhausted, no abort -> __fall flags
        fell = await mod.fire.call({}, baseCtx());
      } catch (e) {
        console.log("  (fall-through probe threw: " + e.message + ")");
      }
      check(
        "B1",
        "fall-through returns {response:null} + flags (no __fall leak to host)",
        !!fell && fell.response === null && typeof fell.isAbortError === "boolean",
      );
      try {
        // early exit: runtime abort, no work, attempts left -> cascade sentinel
        const c = baseCtx();
        c.e = new Error("stream dropped");
        c.selected = { selectedEntry: { label: "x" } };
        c._cascadeAttempt = 0;
        c._taskAbort = { signal: { reason: "stream_idle_timeout" } };
        early = await mod.fire.call({}, c);
      } catch (e) {
        console.log("  (early-exit probe threw: " + e.message + ")");
      }
      check(
        "B2",
        "early-exit maps to a non-null .response (the silent-drop trap is closed)",
        !!early && early.response !== null && early.response !== undefined,
      );
      check(
        "B3",
        "early-exit response IS the awaited cascade sentinel (await mapping proven)",
        !!early && early.response === SENTINEL,
      );

      console.log("=== r193 " + tally.pass + "/" + (tally.pass + tally.fail) + " ===");
      if (tally.fail > 0)
        if (1) {
          throw new Error("guard reported failure");
        }
    })();
  });
});
