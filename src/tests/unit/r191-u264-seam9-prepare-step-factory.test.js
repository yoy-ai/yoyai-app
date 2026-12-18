#!/usr/bin/env node
"use strict";
describe("r191-u264-seam9-prepare-step-factory", () => {
  it("pins its invariants", async () => {
    // r191 — [AME u264 seam-9] boundary invariants for the prepareStep factory split.
    // Guard (family style: PASS/FAIL/SKIP + N/N), collected by vitest (globals:true) like
    // r186/r189. The guard body is AWAITED by it() — before 2026-11-14 it was a bare
    // `(async () => {...})()` whose terminating throw landed after `it` resolved, so the
    // suite reported green no matter what the 30 checks said.
    //
    // Invariant: agent-run-inner.js no longer owns the prepareStep arrow body; those 107 lines
    // live byte-verbatim in ./run-inner-prepare-step.js behind `_psf.makePrepareStep({...})`,
    // which forwards exactly 5 closure values and returns a NEW arrow with identical behaviour.
    //
    // Why a factory and not `.call(this, {...})` (the seam-8 shape)? u264-capture.cjs (acorn
    // scope analysis) proved this zone has ZERO ThisExpression and ZERO await/throw, so there is
    // no `this` to preserve and no scheduling to protect — a plain factory is the smaller contract.
    //
    // f0217 §4 lesson applied: every expectation below is anchored on a REAL source. Each number
    // (3 prepareStep tokens, 7 require( in part, 6 in body) was produced by grep on the live file,
    // never guessed. That lesson cost three aborted surgery runs to re-learn — see fire report.
    const fs = require("fs");
    const path = require("path");
    const { makeTally } = require("../helpers/micro-harness");

    const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
    const HOST = path.join(SDK, "agent-run-inner.js");
    const PART = path.join(SDK, "run-inner-prepare-step.js");

    const hostSrc = fs.readFileSync(HOST, "utf8");
    const partSrc = fs.readFileSync(PART, "utf8");
    const hostLines = hostSrc.split(/\r?\n/).length;

    // comment-blind views (the zone's own doc-comments mention `this`, `throw`, `require`)
    const stripComments = (s) =>
      s
        .split(/\r?\n/)
        .map((l) => l.replace(/(^|[^:\\])\/\/.*$/, "$1"))
        .filter((l) => !/^\s*\*/.test(l) && !/^\s*\/\*/.test(l))
        .join("\n");
    const partCode = stripComments(partSrc);
    const hostCode = stripComments(hostSrc);

    const CTX = [
      "maxSteps",
      "finalSystemPrompt",
      "_actionLedger",
      "detectReadOnlyStagnationNudge",
      "detectTrueRepeatNudge",
    ];

    const tally = makeTally();
    const { check } = tally;

    await (async () => {
      console.log("=== r191 u264 seam-9 prepareStep factory ===");

      /* ---- S1-S4: part file existence + export contract ---- */
      check("S1", "part file exists on disk", fs.existsSync(PART));
      const mod = require(PART);
      check(
        "S2",
        "part exports exactly one symbol {makePrepareStep}",
        Object.keys(mod).length === 1 && Object.keys(mod)[0] === "makePrepareStep",
      );
      check(
        "S3",
        "exported factory is a PLAIN function (not async — call site is sync)",
        typeof mod.makePrepareStep === "function" && mod.makePrepareStep.constructor.name === "Function",
      );
      const pLines = partCode.split(/\r?\n/);
      const factoryIdx = pLines.findIndex((l) => l.includes("function makePrepareStep"));
      const moduleScopeReq = pLines.slice(0, factoryIdx).filter((l) => l.includes("require("));
      check(
        "S4",
        "part has zero MODULE-SCOPE require (seam-free; the 6 inline ones live in the body)",
        moduleScopeReq.length === 0,
      );

      /* ---- S5-S6: factory returns a callable arrow ---- */
      const made = mod.makePrepareStep({
        maxSteps: 40,
        finalSystemPrompt: "sys",
        _actionLedger: { getDeliveryCheck: () => ({}) },
        detectReadOnlyStagnationNudge: () => ({ nudge: null }),
        detectTrueRepeatNudge: () => ({ nudge: null }),
      });
      check("S5", "factory({...5 ctx keys}) returns a function", typeof made === "function");
      check(
        "S6",
        "returned fn is an arrow (no own prototype — identity-equivalent to inline)",
        made.prototype === undefined,
      );

      /* ---- S7-S9: host no longer owns the lifted logic ---- */
      for (const sym of ["planStepThresholdNudge", "planSilentMarathonCheckpoint"]) {
        check("S7." + sym, "host no longer references " + sym, !hostCode.includes(sym));
      }
      const seamReq = (hostSrc.match(/require\("\.\/run-inner-prepare-step"\)/g) || []).length;
      check("S8", "host has exactly 1 seam require for run-inner-prepare-step (got " + seamReq + ")", seamReq === 1);
      check(
        "S9",
        "host delegates via _psf.makePrepareStep({...})",
        hostCode.includes("prepareStep: _psf.makePrepareStep({"),
      );

      /* ---- S10-S13: line budget ---- */
      check("S10", "host line count " + hostLines + " <= 1270 (was 1368 before seam-9)", hostLines <= 1270);
      check(
        "S11",
        "host still declares streamArgs after the seam require",
        hostCode.indexOf('const _psf = require("./run-inner-prepare-step")') < hostCode.indexOf("const streamArgs = {"),
      );

      /* ---- S14: byte-verbatim evidence (anchors verified against the live pre-surgery file) ---- */
      const EVIDENCE = [
        "if (stepNumber === 0 || steps.length === 0) return undefined;",
        "const _thresholdNudge = planStepThresholdNudge({ maxSteps, stepNumber, steps });",
        "if (_thresholdNudge.strip) return { system: finalSystemPrompt, tools: {} };",
        "const _marathonCkpt = planSilentMarathonCheckpoint({ maxSteps, stepNumber, steps });",
        "_dc: _actionLedger.getDeliveryCheck(),",
        "return _tailNudge(note);",
      ];
      EVIDENCE.forEach((line, i) => {
        check(
          "S14" + String.fromCharCode(97 + i),
          "byte-verbatim anchor #" + (i + 1) + " present in part",
          partSrc.includes(line),
        );
      });

      /* ---- S15-S17: safety contract of the lifted body ---- */
      check("S15", "part body has 0 throw statements (exit-order preserved)", !/\bthrow\b/.test(partCode));
      check("S16", "part body has 0 await (call site stays synchronous)", !/\bawait\b/.test(partCode));
      const bodyReq = (partCode.match(/require\(/g) || []).length;
      check(
        "S17",
        // [2026-12-05] 6 -> 7: run-inner-context-guard requires inside the lifted zone (the guard was added to the
        // step body, so its require travelled with it). The invariant is "requires travelled, none leaked back to
        // the host" — the count is the proxy, so it moves with the zone.
        // [2026-12-16 Charles] 7 -> 8: model-text-sanitize (orphan-surrogate sweep) required ONCE inside the
        // returned wrapper — same rule: it travels with the zone, never leaks to the host.
        "part keeps exactly 8 inline requires (travelled with the zone, got " + bodyReq + ")",
        bodyReq === 8,
      );

      /* ---- S18-S19: ctx forwarding ---- */
      const stubBlock = hostSrc.slice(hostSrc.indexOf("prepareStep: _psf.makePrepareStep({"));
      const stubArgs = stubBlock.slice(0, stubBlock.indexOf("}"));
      CTX.forEach((k, i) => {
        check("S18" + String.fromCharCode(97 + i), "stub forwards ctx key " + k, stubArgs.includes(k));
      });
      check(
        "S19",
        "factory destructures exactly the 5 forwarded keys",
        CTX.every((k) => partSrc.includes(k + ",")),
      );

      /* ---- B1: real ordering (source: pre-surgery stopWhen L719 < prepareStep L722 < maxRetries L834) ---- */
      const iStop = hostSrc.indexOf("stopWhen:");
      const iStub = hostSrc.indexOf("prepareStep: _psf.makePrepareStep({");
      const iRetry = hostSrc.indexOf("maxRetries:");
      check(
        "B1",
        "order preserved: stopWhen < prepareStep stub < maxRetries (" + iStop + " < " + iStub + " < " + iRetry + ")",
        iStop !== -1 && iStub !== -1 && iRetry !== -1 && iStop < iStub && iStub < iRetry,
      );

      /* ---- B2: behavioural probe — early-return paths actually wired ---- */
      let b2a, b2b;
      try {
        b2a = made({ stepNumber: 0, steps: [], messages: [] });
      } catch (e) {
        b2a = "THREW:" + e.message;
      }
      check("B2a", "stepNumber 0 -> undefined (early exit live through the factory)", b2a === undefined);
      try {
        b2b = made({ stepNumber: 1, steps: [], messages: [] });
      } catch (e) {
        b2b = "THREW:" + e.message;
      }
      check("B2b", "steps.length 0 -> undefined (second early exit live through the factory)", b2b === undefined);

      if (tally.report("r191 u264 seam-9 prepareStep factory") > 0) {
        throw new Error("r191 reported failure");
      }
    })();
  });
});
