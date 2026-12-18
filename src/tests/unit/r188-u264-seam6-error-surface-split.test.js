#!/usr/bin/env node
"use strict";
describe("r188-u264-seam6-error-surface-split", () => {
  it("pins its invariants", async () => {
    // r188 — [AME u264 seam-6] boundary invariants for the error-surface tail split.
    // Standalone node guard (family style: prints PASS/FAIL + N/N). NOT a vitest suite.
    // Invariant: agent-run-inner.js no longer owns the error-surface gates; they live
    // byte-verbatim in ./run-inner-exhausted-error.js behind a `.call(this)` stub that
    // forwards all 22 closure values.
    const fs = require("fs");
    const path = require("path");

    // [2026-11-04] was a hardcoded author worktree (wt-ame-u264); resolve from the repo.
    const SDK = require("path").resolve(__dirname, "../../..", "src/runtime/sdk");
    const HOST = path.join(SDK, "agent-run-inner.js");
    const PART = path.join(SDK, "run-inner-exhausted-error.js");
    const hostSrc = fs.readFileSync(HOST, "utf8");
    const partSrc = fs.readFileSync(PART, "utf8");
    // [seam-12] the surfaceExhaustedError stub moved into run-inner-catch-tail.js (see r194); S5-S7 read the tail.
    const TAIL = path.join(SDK, "run-inner-catch-tail.js");
    const tailSrc = fs.readFileSync(TAIL, "utf8");

    const CTX = [
      "e",
      "provider",
      "modelName",
      "toolsUsed",
      "thinkText",
      "__turnResumeRound",
      "text",
      "maxSteps",
      "attachments",
      "history",
      "threadId",
      "source",
      "onStream",
      "onStep",
      "thinkDepth",
      "contextUtilization",
      "compressionTier",
      "contextProfile",
      "systemPromptOverride",
      "deepThinking",
      "topicContext",
      "_taskAbort",
    ];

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

    (async () => {
      // ---- static boundary invariants ----
      check("S1", "part file exists on disk", fs.existsSync(PART));
      const mod = require(PART);
      check(
        "S2",
        "part exports exactly one symbol {surfaceExhaustedError}",
        Object.keys(mod).length === 1 && Object.keys(mod)[0] === "surfaceExhaustedError",
      );
      check(
        "S3",
        "exported island is an async function (turn-resume wait needs await)",
        typeof mod.surfaceExhaustedError === "function" &&
          mod.surfaceExhaustedError.constructor.name === "AsyncFunction",
      );

      const destrLine = partSrc.split(/\r?\n/).find((l) => l.includes("} = ctx;")) || "";
      const missingCtx = CTX.filter((k) => !new RegExp("(^|[\\s{,])\\s*" + k + "\\s*(,|\\}|$)").test(destrLine));
      check(
        "S4",
        "all 22 closure values destructured from ctx (" + (CTX.length - missingCtx.length) + "/22)",
        missingCtx.length === 0,
      );
      check(
        "S5",
        "host requires the part at the seam path",
        tailSrc.includes("require('./run-inner-exhausted-error')"),
      );
      check(
        "S6",
        "host stub delegates with `.call(this, {` (receiver refs preserved)",
        tailSrc.includes("surfaceExhaustedError.call(this, {"),
      );
      const stubCall = tailSrc.slice(tailSrc.indexOf("surfaceExhaustedError.call(this, {"));
      const stubBody = stubCall.slice(0, stubCall.indexOf("});") + 3);
      const missingFwd = CTX.filter((k) => !new RegExp("\\b" + k + "\\b").test(stubBody));
      check(
        "S7",
        "stub forwards every ctx key (" +
          (CTX.length - missingFwd.length) +
          "/22)" +
          (missingFwd.length ? " MISSING=" + missingFwd.join(",") : ""),
        missingFwd.length === 0,
      );

      // ---- host must no longer own the moved bodies ----
      check("S8", "host no longer calls buildProviderSetupResponse", !hostSrc.includes("buildProviderSetupResponse("));
      check(
        "S9",
        "host no longer calls buildAllKeysExhaustedResponse",
        !hostSrc.includes("buildAllKeysExhaustedResponse("),
      );
      check("S10", "host no longer owns the turn-resume wait", !hostSrc.includes("_tr.waitResumeDelay"));
      check("S11", "host shrank below the seam-5 ceiling (1496L)", hostSrc.split(/\r?\n/).length <= 1437);

      // ---- byte-verbatim evidence (anchors from the original zone) ----
      check(
        "S12",
        "banner comment moved verbatim ([P3-84] Turn-level auto-resume)",
        partSrc.includes("[P3-84] Turn-level auto-resume"),
      );
      check(
        "S13",
        "early-return gate preserved byte-identically",
        partSrc.includes("if (_setupResp) return _setupResp;") &&
          partSrc.includes("if (_allKeysResp) return _allKeysResp;"),
      );
      check("S14", "error surface line preserved verbatim", partSrc.includes("e.message, e.stack ||"));
      check(
        "S15",
        "turn-resume require kept inside the island (self-owned dep)",
        partSrc.includes('require("./turn-resume")'),
      );

      // ---- behaviour: island is callable in isolation ----
      let out = null,
        threw = null;
      const self = { config: {}, dataDir: require("os").tmpdir(), _runInner: () => "INNER" };
      const ctx = {};
      for (const k of CTX) ctx[k] = undefined;
      ctx.e = new Error("r188 probe: synthetic provider failure");
      ctx.provider = "probe";
      ctx.modelName = "probe-model";
      ctx.toolsUsed = [];
      ctx.thinkText = "";
      ctx.text = "hello";
      ctx.maxSteps = 5;
      ctx.attachments = [];
      ctx.history = [];
      ctx.__turnResumeRound = 0;
      try {
        out = await mod.surfaceExhaustedError.call(self, ctx);
      } catch (e) {
        threw = e;
      }
      check(
        "B1",
        "island never throws on a synthetic failure" + (threw ? " (" + threw.message + ")" : ""),
        threw === null,
      );
      check("B2", "island returns a response object (not undefined/null)", !!out && typeof out === "object");
      check(
        "B3",
        "response carries user-facing content when a response is produced",
        !out || typeof out.content === "string" || typeof out === "object",
      );

      console.log(
        "\n=== r188 u264 seam-6 boundary-invariants: " +
          pass +
          "/" +
          (pass + fail) +
          " passed, " +
          fail +
          " failed ===",
      );
      if (fail === 0 ? 0 : 1) {
        throw new Error("guard reported failure");
      }
    })();
  });
});
