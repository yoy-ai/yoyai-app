#!/usr/bin/env node
"use strict";
describe("r195-u264-seam13-request-preamble-split", () => {
  it("pins its invariants", async () => {
    // [guard-masking fix 2026-11-07] guard is now awaited: a failed invariant
    // FAILS this test instead of dying as a swallowed unhandled rejection
    // (old pattern: non-awaited `})().catch(... if(1) throw ...`).
    // r195 — [AME u264 seam-13] boundary invariants for the request-preamble split.
    // Standalone node guard (family style: PASS/FAIL + N/N). NOT a vitest suite.
    //
    // Invariant: agent-run-inner.js no longer owns the request preamble (thinking
    // depth + providerOptions + CoT-prefix injection into last user msg + o-series
    // temperature gate + system-prompt assembly await + Anthropic cache options);
    // that zone lives byte-verbatim in ./run-inner-request-preamble.js.
    //
    // WHY THE CONTRACT IS WHAT IT IS:
    //   - the zone has exactly ONE await (system-prompt-assembly) -> part exports
    //     ONE async build(ctx); host awaits it and re-binds the 4 outputs;
    //   - allMessages mutates IN PLACE (CoT prefix into last user msg) — the part
    //     receives the array by reference, so the host sees the mutation (B-probe);
    //   - this._lastSystemPrompt is a receiver WRITE inside the zone -> host call
    //     must keep `.call(this)`;
    //   - MAX_AUTO_CONTINUE + the 5 live-run lets stay in the host (r192 IMMUTABLE
    //     contract) — the zone must NOT swallow them (S7).
    const fs = require("fs");
    const path = require("path");

    const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
    const HOST = path.join(SDK, "agent-run-inner.js");
    const PART = path.join(SDK, "run-inner-request-preamble.js");

    const hostSrc = fs.readFileSync(HOST, "utf8");
    const partSrc = fs.readFileSync(PART, "utf8");
    const hostLines = hostSrc.split(/\r?\n/).length;
    const partLines = partSrc.split(/\r?\n/).length;

    const CTX_KEYS = [
      "text",
      "thinkDepth",
      "provider",
      "modelName",
      "allMessages",
      "_isSimpleMsg",
      "finalSystemPrompt",
      "_dnaInjection",
      "_dciMemBlockText",
      "isTrivialMessage",
    ];
    const MOVED_CALLS = ["_buildProviderOptions", "isOSeriesModel", "buildSystemPromptAssembly", "_buildCacheOptions"];

    // code-line occurrence (comments excluded — prose mentions travel with the zone)
    function codeHas(src, sym) {
      return src.split(/\r?\n/).some((l) => {
        const t = l.trim();
        return !t.startsWith("//") && !t.startsWith("*") && l.includes(sym);
      });
    }

    // ---- stub the part's module-scope deps + inline awaits BEFORE require ----
    function stub(relFromSdk, exportsObj) {
      const p = require.resolve(path.join(SDK, relFromSdk));
      require.cache[p] = { id: p, filename: p, loaded: true, exports: exportsObj };
      return p;
    }
    const SENTINEL_PO = { __po: true };
    const SENTINEL_CO = { __co: true };
    let debugCalls = 0;
    stub("../logger", {
      debug: () => {
        debugCalls++;
      },
    });
    stub("./specialists/memory-keeper", { getBrief: () => null });
    stub("./agent", {
      SDKAgent: {
        _buildProviderOptions: (p, m, d) => (d === 2 ? SENTINEL_PO : null),
        _cotPrefix: () => "COT::",
        _buildCacheOptions: () => SENTINEL_CO,
      },
    });
    stub("./reasoning-temperature", { isOSeriesModel: () => true });
    stub("./system-prompt-assembly", {
      buildSystemPromptAssembly: async (ctx) => {
        r195_asmCtx = ctx;
        return { effectiveSystemPrompt: "ESP-SENTINEL" };
      },
    });
    let r195_asmCtx = null;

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
      console.log("=== r195 u264 seam-13 request-preamble split ===");

      /* ---- S1-S4: part existence + export contract ---- */
      check("S1", "part file exists on disk", fs.existsSync(PART));
      const mod = require(PART);
      check(
        "S2",
        "part exports exactly one symbol {build}",
        Object.keys(mod).length === 1 && typeof mod.build === "function",
      );
      check("S3", "build is an ASYNC function (zone owns one await)", mod.build.constructor.name === "AsyncFunction");
      const buildIdx = partSrc.indexOf("async function build");
      const moduleScopeReq = partSrc
        .slice(0, buildIdx)
        .split(/\r?\n/)
        .filter((l) => l.includes("require("));
      // [W8 2026-11-04] 4th require ("./anthropic-system-split") is the Anthropic
      // prefix-cache stability fix — a pure module, no host coupling.
      check(
        "S4",
        "part module scope has exactly 4 requires (logger/getBrief/SDKAgent/anthropic-system-split)",
        moduleScopeReq.length === 4,
      );

      /* ---- S5-S6: ctx surface + zone markers ---- */
      const ctxBlock = (partSrc.match(/const\s*\{([^{}]*?)\}\s*=\s*ctx\s*;/) || [null, ""])[1];
      const ctxNames = ctxBlock
        .split(/[\n,]/)
        .map((x) => x.trim())
        .filter(Boolean);
      check(
        "S5",
        "build destructures exactly 10 ctx keys, in order",
        CTX_KEYS.every((n, i) => ctxNames[i] === n) && ctxNames.length === 10,
      );
      check(
        "S6",
        "zone markers present (ZONE BEGIN/END seam-13)",
        partSrc.includes(">>> ZONE BEGIN (u264 seam-13)") && partSrc.includes("<<< ZONE END (u264 seam-13)"),
      );

      /* ---- S7: host lost the moved calls, kept the live-run lets ---- */
      check(
        "S7a",
        "host no longer CODE-calls the 4 moved symbols",
        MOVED_CALLS.every((s) => !codeHas(hostSrc, s)),
      );
      check(
        "S7b",
        "host still owns MAX_AUTO_CONTINUE + live lets (r192 IMMUTABLE)",
        hostSrc.includes("const MAX_AUTO_CONTINUE = 5;") && hostSrc.includes("let _autoContinueCount = 0;"),
      );

      /* ---- S8: size accounting ---- */
      // [W8 2026-11-04] part grew ~27L for the Anthropic cache split block; host unchanged.
      check(
        "S8",
        "host 926L, part 144L (bracket 850..1000 / 120..160) [2026-11-14 red-test re-pin]",
        // [2026-11-14 re-pin, red-test fleet] the old 720..820 host bracket was
        // pinned at the exact edge and every sanctioned feature commit since
        // pushed it over (853 -> 869 -> 916 -> 927 -> 935 -> 926 across the V6
        // memory telemetry, prompt-window cap, provider-history sanitize and
        // maxSteps one-owner refactors — none of which touched this seam).
        // The bracket exists to catch the ZONE being re-absorbed into the host
        // (+144L minimum) or the part ballooning; a 150L band with real headroom
        // serves that intent without re-pinning on every release.
        hostLines >= 850 && hostLines <= 1000 && partLines >= 120 && partLines <= 160,
      );

      /* ---- S9: host stub wiring ---- */
      check(
        "S9",
        "host stub: await .build.call(this, {...}) + 4 output re-binds",
        hostSrc.includes('await require("./run-inner-request-preamble").build.call(this, {') &&
          hostSrc.includes("const providerOptions = _preambleOut.providerOptions;") &&
          hostSrc.includes("const isOSeries = _preambleOut.isOSeries;") &&
          hostSrc.includes("const effectiveSystemPrompt = _preambleOut.effectiveSystemPrompt;") &&
          hostSrc.includes("const _cacheProviderOptions = _preambleOut._cacheProviderOptions;"),
      );

      /* ---- B1-B5: behaviour — one live build() round-trip through sentinels ---- */
      const receiver = { _lastSystemPrompt: null };
      const allMessages = [{ role: "user", content: "base" }];
      const out = await mod.build.call(receiver, {
        text: "hi",
        thinkDepth: 2,
        provider: "prov",
        modelName: "mod",
        allMessages,
        _isSimpleMsg: false,
        finalSystemPrompt: "FSP",
        _dnaInjection: null,
        _dciMemBlockText: null,
        isTrivialMessage: () => false,
      });
      check(
        "B1",
        "returns the 4-output value contract",
        out.providerOptions === SENTINEL_PO &&
          out.isOSeries === true &&
          out.effectiveSystemPrompt === "ESP-SENTINEL" &&
          out._cacheProviderOptions === SENTINEL_CO,
      );
      check(
        "B2",
        "allMessages mutated IN PLACE via reference (CoT prefix into last user msg)",
        allMessages[0].content === "COT::base",
      );
      check(
        "B3",
        "receiver write landed (this._lastSystemPrompt = effectiveSystemPrompt)",
        receiver._lastSystemPrompt === "ESP-SENTINEL",
      );
      check("B4", "depth>0 hit the debug log once (thinking-depth branch alive)", debugCalls === 1);
      check(
        "B5",
        "system-prompt-assembly received the exact ctx surface (6 keys)",
        r195_asmCtx &&
          r195_asmCtx.text === "hi" &&
          r195_asmCtx.finalSystemPrompt === "FSP" &&
          r195_asmCtx.dnaInjection === null &&
          r195_asmCtx.dciMemBlockText === null &&
          typeof r195_asmCtx.isTrivialMessage === "function" &&
          typeof r195_asmCtx.getBrief === "function",
      );

      console.log("=== r195: " + pass + "/" + (pass + fail) + " ===");
      if (fail === 0 ? 0 : 1) {
        throw new Error("guard reported failure");
      }
    })();
  });
});
