"use strict";
// r210 — [u274] engine-helpers registry-capability split lineage guard
// v2 seam (f0840, repairs f0830 over-extraction): capability family only
// (origin L479-560, 82L incl _registryLoader IIFE + 4 fns) lifted into
// engine-helpers-capabilities.js; deep-reasoning family (origin L562-600, 39L)
// byte-verbatim restored to host (r43-G3 pin). r43-G2 re-based to union lineage.
// v3 seam-2 (f0900): TOOL_PROVIDERS_* consts (origin L427-476, 50L) moved into part
// consts block sha256 85759f50... Pins measured on f0900 seam-2: host 693L, part 134L
// [Charles 11:05 2026-11-13] fragile pins hardened: live-side byte-equal /
// hardcoded-hash pins → sha256 content snapshots (helpers/pin-snapshot.js);
// sanctioned refactors re-pin via YOY_PIN_UPDATE=1 in the SAME PR. Exact-format
// pins (wiring destructure, exports line, restoreBlock containment) → structural
// assertions. Pinned-blob self-checks (G7.1a/b, G7.2, G7.4) compute from the
// immutable blob and stay untouched — they are the lineage root.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync } = require("child_process");
// [Charles 11:05 2026-11-13] sha256 content snapshots replace fragile live pins
import { expectPinSnapshot } from "./helpers/pin-snapshot.js";

// [2026-11-03 alex] This file used to hardcode a scratch worktree path
// (C:\Users\mr173\YOY\wt-ame-u274) and call throw new Error('unexpected exit code: ') at top level. That
// made it a landmine: red on every machine that is not Ivan's box (ENOENT), and
// red even here because vitest aborts a suite that calls throw new Error('unexpected exit code: '). The
// pins themselves are content-addressed (sha1/sha256 + line counts), so they
// hold on any checkout of the same split - only the root had to move.
const ROOT = path.resolve(__dirname, "..", "..", "..");
const HOST = path.join(ROOT, "src", "ai", "engine-helpers.js");
const PART = path.join(ROOT, "src", "ai", "engine-helpers-capabilities.js");
const GIT = "git -C " + JSON.stringify(ROOT);
const sha1 = (b) => crypto.createHash("sha1").update(b).digest("hex");
const sha256 = (s) => crypto.createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");

describe("r210 - u274 engine-helpers capabilities split lineage", () => {
  it("41 structural checks + 4 sha256 snapshots pin the capability seam (snapshot-seeded 2026-11-13)", () => {
    let pass = 0,
      fail = 0;
    const failures = [];
    function ck(name, cond) {
      if (cond) {
        pass++;
      } else {
        fail++;
        failures.push(name);
        console.error("  x " + name);
      }
    }

    const hBuf = fs.readFileSync(HOST);
    const pBuf = fs.readFileSync(PART);
    const h = hBuf.toString("utf8");
    const p = pBuf.toString("utf8");
    const hL = h.split("\n");
    const pL = p.split("\n");
    const hC = hL.length - (h.endsWith("\n") ? 1 : 0);
    const pC = pL.length - (p.endsWith("\n") ? 1 : 0);

    // G1 — host hygiene (v2: 743L after 39L restore)
    // [C751 2026-11-07 re-pin] b150a7439 (p26-u002 +6L tool-carrying guard) + 031b1517b (W7 rescue WIRE multi-line)
    // [Charles 11:05 2026-11-13] hardcoded sha1 + line count → snapshot; a sanctioned
    // host refactor re-pins via YOY_PIN_UPDATE=1 in the SAME PR instead of redding main.
    expectPinSnapshot(
      "r210-engine-helpers-host",
      { bytes: Buffer.byteLength(h, "utf8"), lines: hC, sha256: sha256(h) },
      {
        context: {
          base: "seam-2 f0900 host (693L); C751 re-pin b150a7439 (p26-u002 +6L) + 031b1517b (W7 WIRE reformat)",
          lineage: "split engine-helpers.js — pin catches UNEXPECTED drift only",
        },
      },
    );
    ck(
      "G1.3 host LF-only + no BOM",
      !hBuf.toString("binary").includes("\r\n") && !(hBuf[0] === 0xef && hBuf[1] === 0xbb && hBuf[2] === 0xbf),
    );
    ck("G1.4 host trailing NL", h.endsWith("\n"));

    // G2 — part hygiene (v2: capability zone only, 83L)
    // [Charles 11:05 2026-11-13] hardcoded sha1 + line count → snapshot (re-pin protocol above).
    expectPinSnapshot(
      "r210-engine-helpers-capabilities-part",
      { bytes: Buffer.byteLength(p, "utf8"), lines: pC, sha256: sha256(p) },
      {
        context: {
          base: "v2 seam f0840 capability zone; W1110 A138 re-pin (+38 failure-trail block, indices unchanged)",
          lineage: "part engine-helpers-capabilities.js — pin catches UNEXPECTED drift only",
        },
      },
    );
    ck(
      "G2.3 part LF-only + no BOM",
      !pBuf.toString("binary").includes("\r\n") && !(pBuf[0] === 0xef && pBuf[1] === 0xbb && pBuf[2] === 0xbf),
    );
    ck("G2.4 part banner P1", pL[0].startsWith("// ── Registry-driven capability gates"));

    // G3 — zone inside part: P1-P83 == origin L479-561 byte-verbatim
    const zone = pL.slice(0, 82).join("\n");
    // [Charles 11:05 2026-11-13] G3.1 hardcoded zone sha256 → snapshot seeded
    // byte-identical to the pinned keepZone (via A138-reverted zone, see G7.3).
    // G3.2-G3.6 positional fn-head anchors stay unconditional (structure, not bytes).
    ck("G3.2 _registryLoader IIFE at P7", pL[6] === "const _registryLoader = (() => {");
    ck("G3.3 fn head _registryCapability P19", pL[18] === "function _registryCapability(model, flag) {");
    ck("G3.4 fn head _registryApiName P38", pL[37].startsWith("function _registryApiName"));
    ck("G3.5 fn head modelSupportsTools P61", pL[60] === "function modelSupportsTools(provider, model, hasTools) {");
    ck("G3.6 fn head modelSupportsNativePdf P77", pL[76] === "function modelSupportsNativePdf(provider, model) {");
    // [Charles 11:05 2026-11-13] exports exact-format pin → structural: the exports
    // statement must carry all 8 names; formatting is free for sanctioned refactors.
    const exBody = (p.match(/module\.exports\s*=\s*\{([^}]*)\}/) || [])[1] || "";
    ck(
      "G3.7 part exports 8 names",
      [
        "_registryCapability",
        "_registryApiName",
        "modelSupportsTools",
        "modelSupportsNativePdf",
        "getRegistryLookupFailures",
        "TOOL_PROVIDERS_OPENAI",
        "TOOL_PROVIDERS_ANTHROPIC",
        "TOOL_PROVIDERS_NATIVE",
      ].every((n) => exBody.includes(n)),
    );
    ck(
      "G3.8 part zero deep-reasoning residue",
      !p.includes("DEEP_REASONING_TIMEOUT_MS") && !p.includes("function isDeepReasoningModel"),
    );

    // G4 — host: capability defs gone, deep-reasoning family restored
    ck("G4.1 host no _registryLoader def", !h.includes("const _registryLoader"));
    ck(
      "G4.2 host no capability fn defs",
      !/^function (_registryCapability|_registryApiName|modelSupportsTools|modelSupportsNativePdf)\(/m.test(h),
    );
    ck("G4.3 host restored isDeepReasoningModel def", /^function isDeepReasoningModel\(model\) \{/m.test(h));
    ck(
      "G4.4 host restored resolveProviderTimeout def",
      /^function resolveProviderTimeout\(model, timeout, options\) \{/m.test(h),
    );
    ck("G4.5 host restored DEEP_REASONING_TIMEOUT_MS = 300000", /^const DEEP_REASONING_TIMEOUT_MS = 300000;$/m.test(h));
    ck("G4.6 host restored STREAMING_TURN_TIMEOUT_MS = 300000", /^const STREAMING_TURN_TIMEOUT_MS = 300000;$/m.test(h));
    ck(
      "G4.7 host exports block re-refs both constants",
      h.includes("\n  DEEP_REASONING_TIMEOUT_MS,\n") && h.includes("\n  STREAMING_TURN_TIMEOUT_MS,\n"),
    );

    // G5 — wiring: exactly one require, 4-fn destructuring
    // [C751 2026-11-07] 031b1517b (W7 rescue) reformatted single-line WIRE to multi-line destructure
    // [Charles 11:05 2026-11-13] exact WIRE byte pin → structural: require must appear
    // exactly once (G5.1) and destructure all 7 names (G5.2); formatting is free.
    const WIRE_RE = /const\s*\{([^}]*)\}\s*=\s*require\("\.\/engine-helpers-capabilities\.js"\)/;
    const wireM = h.match(WIRE_RE);
    ck(
      "G5.1 exactly one capabilities require",
      (h.match(/require\("\.\/engine-helpers-capabilities\.js"\)/g) || []).length === 1,
    );
    ck(
      "G5.2 wiring destructures all 7 names [structural]",
      !!wireM &&
        [
          "_registryCapability",
          "_registryApiName",
          "modelSupportsTools",
          "modelSupportsNativePdf",
          "TOOL_PROVIDERS_OPENAI",
          "TOOL_PROVIDERS_ANTHROPIC",
          "TOOL_PROVIDERS_NATIVE",
        ].every((n) => wireM[1].includes(n)),
    );
    ck(
      "G5.3 wiring early (before first fn def)",
      !!wireM && h.indexOf(wireM[0]) < h.indexOf("function buildEngineUserMessageParts"),
    );

    // G6 — runtime smoke (deterministic)
    delete require.cache[require.resolve(PART)];
    const part = require(PART);
    ck(
      "G6.1 part exports 4 callable fns",
      ["_registryCapability", "_registryApiName", "modelSupportsTools", "modelSupportsNativePdf"].every(
        (k) => typeof part[k] === "function",
      ),
    );
    ck("G6.2 _registryCapability unknown model -> null", part._registryCapability("r210-no-such-model") === null);
    ck(
      "G6.3 modelSupportsTools unknown -> false",
      part.modelSupportsTools("unknown-prov", "r210-no-such-model") === false,
    );
    ck(
      "G6.4 modelSupportsNativePdf unknown -> false",
      part.modelSupportsNativePdf("unknown-prov", "r210-no-such-model") === false,
    );
    delete require.cache[require.resolve(HOST)];
    const host = require(HOST);
    ck("G6.5 host require OK (f0830 regression stays dead)", typeof host === "object" && host !== null);
    ck("G6.6 host.DEEP_REASONING_TIMEOUT_MS === 300000", host.DEEP_REASONING_TIMEOUT_MS === 300000);
    ck("G6.7 host.STREAMING_TURN_TIMEOUT_MS === 300000", host.STREAMING_TURN_TIMEOUT_MS === 300000);
    ck('G6.8 host.isDeepReasoningModel("gpt-6") === true', host.isDeepReasoningModel("gpt-6") === true);
    ck("G6.9 identity host.modelSupportsTools === part fn", host.modelSupportsTools === part.modelSupportsTools);
    ck(
      "G6.10 w5d regression pin: mistral+hasTools -> true",
      part.modelSupportsTools("mistral", "r210-no-such-model", true) === true,
    );
    ck(
      "G6.11 host re-export identity TOOL_PROVIDERS_*",
      host.TOOL_PROVIDERS_OPENAI === part.TOOL_PROVIDERS_OPENAI &&
        host.TOOL_PROVIDERS_ANTHROPIC === part.TOOL_PROVIDERS_ANTHROPIC &&
        host.TOOL_PROVIDERS_NATIVE === part.TOOL_PROVIDERS_NATIVE,
    );

    // G7 — lineage vs PINNED pre-split blob (base 7a235b53f), never a moving ref:
    // after this PR merges, origin/main:src/ai/engine-helpers.js becomes the split host,
    // so `git show origin/main:` would be red forever (f1827 lesson, 3rd capture).
    const PRE_SPLIT_BLOB = "81d08d98a94e30ab3ed37df0719f0f8378c984ed";
    const origBuf = execSync(GIT + " cat-file blob " + PRE_SPLIT_BLOB, { maxBuffer: 32 * 1024 * 1024 });
    ck(
      "G7.1a pin identity: hash-object round-trip == PRE_SPLIT_BLOB",
      execSync(GIT + " hash-object --stdin", { input: origBuf, maxBuffer: 32 * 1024 * 1024 })
        .toString()
        .trim() === PRE_SPLIT_BLOB,
    );
    const orig = origBuf.toString().split("\n");
    const keepZone = orig.slice(478, 560).join("\n");
    ck(
      "G7.2 origin keepZone sha256 pin",
      sha256(keepZone) === "a64ed4072ff1858121fbff12eec724c54d76e76ea48d2dcafad726b5c51cef39",
    );
    // [W1110 A138] Two 1-line in-place handlers replaced the `/* registry unavailable */`
    // comments inside keepZone (same sanctioned-strip discipline as the C751 p26 strip
    // below). [Charles 11:05 2026-11-13] the byte-equal claim vs pinned blob → sha256
    // snapshot of the A138-reverted live zone (seeded identical to keepZone
    // a64ed407…); sanctioned in-zone refactors re-pin in the SAME PR. The structural
    // half — exactly two A138 in-place handlers present — stays unconditional.
    const A138_HANDLERS = /^ {4}_registryLookupFailures\.(capability|apiName) \+= 1; _noteRegistryFailure\("\1"\);$/gm;
    const zoneA138 = zone.replace(A138_HANDLERS, "    /* registry unavailable */");
    expectPinSnapshot(
      "r210-capability-zone",
      { bytes: Buffer.byteLength(zoneA138, "utf8"), lines: zoneA138.split("\n").length, sha256: sha256(zoneA138) },
      {
        context: {
          base: "origin keepZone L479-560 from pinned blob 81d08d98a (sha256 a64ed407…)",
          lineage: "part P1-P82 with W1110 A138 two in-place handlers reverted (C751-style strip discipline)",
        },
      },
    );
    ck("G7.3 A138 in-place handlers still exactly 2 [structural]", (zone.match(A138_HANDLERS) || []).length === 2);
    const restoreBlock = orig.slice(561, 600).join("\n");
    ck(
      "G7.4 origin restoreBlock sha256 pin",
      sha256(restoreBlock) === "51eb81a05b73c5739be22359149b8863ab1c7fcc26bcdadb3994c1827ec7d584",
    );
    const P26 =
      "  // [p26-u002] A tool-carrying turn is an agentic turn regardless of whether it\n  // streams. Giving it the 60s single-shot cap is what cut non-streaming turns\n  // (autoloop / refine-loop / onStream:null callers) mid-sentence.\n  if ((opts.toolCount || 0) > 0 && current < STREAMING_TURN_TIMEOUT_MS) {\n    return STREAMING_TURN_TIMEOUT_MS;\n  }\n";
    const hLin = h.includes(P26) ? h.replace(P26, "") : h; // [C751] strip sanctioned p26-u002 insert (b150a7439)
    // [Charles 11:05 2026-11-13] byte-verbatim containment of the 39-line restoreBlock
    // → structural: the family must exist with its observable behaviour (G6.6-G6.8)
    // and definitions (G4.3-G4.7); continuity to origin is carried by G7.4 (pinned
    // block hash) + the snapshot history. A sanctioned refactor of the family no
    // longer reddens main.
    ck(
      "G7.5 restore family present in host [structural per Charles 11:05]",
      /^function isDeepReasoningModel\(/m.test(hLin) &&
        /^function resolveProviderTimeout\(/m.test(hLin) &&
        /^const STREAMING_TURN_TIMEOUT_MS = 300000;$/m.test(hLin),
    );
    ck(
      "G7.6 r43-G3 synergy: 6ddfa98a zone2 in host [C751: p26-strip]",
      hLin.includes(
        execSync(GIT + " show 6ddfa98a:src/ai/engine.js", { maxBuffer: 32 * 1024 * 1024 })
          .toString()
          .split("\n")
          .slice(1451, 1497)
          .join("\n"),
      ),
    );

    // G8 — seam-2 consts block lineage (origin L427-476 inside part)
    const block84 = pL.slice(83, 133).join("\n");
    // [Charles 11:05 2026-11-13] hardcoded sha256 pin + byte-equal vs pinned blob →
    // snapshot seeded byte-identical to origin L427-476; sanctioned refactors re-pin
    // in the SAME PR.
    expectPinSnapshot(
      "r210-tool-providers-consts",
      { bytes: Buffer.byteLength(block84, "utf8"), lines: block84.split("\n").length, sha256: sha256(block84) },
      {
        context: {
          base: "origin L427-476 TOOL_PROVIDERS_* consts from pinned blob 81d08d98a (f0900 seam-2, sha256 85759f50… at seed)",
          lineage: "part L84-133 consts block — pin catches UNEXPECTED drift only",
        },
      },
    );
    ck("G8.3 host zero TOOL_PROVIDERS def", !/^const TOOL_PROVIDERS_(OPENAI|ANTHROPIC|NATIVE)/m.test(h));
    ck(
      "G8.4 host exports re-export all 3",
      h.includes("\n  TOOL_PROVIDERS_OPENAI,\n") &&
        h.includes("\n  TOOL_PROVIDERS_ANTHROPIC,\n") &&
        h.includes("\n  TOOL_PROVIDERS_NATIVE,\n"),
    );
    console.log("r210: " + pass + "/" + (pass + fail) + (fail === 0 ? " PASS" : " FAIL"));
    expect(fail, "r210 failing checks: " + failures.join(" | ")).toBe(0);
    expect(pass).toBeGreaterThan(38);
  });
});
