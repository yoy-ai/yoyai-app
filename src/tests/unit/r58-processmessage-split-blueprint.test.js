/**
 * r58: relay.js _processMessage split blueprint freeze (AME C56 recon cycle)
 *
 * C56 recon verdict: _processMessage L2669-5304 (2,636 lines ~= 48% of relay.js)
 * is THE next surgery target — single giant method, zero internal banners,
 * 47 awaits, one mega try (Z2 L3129-5264 ~= 112KB / 59 try-scope locals).
 * This guard freezes the blueprint facts so any drift before C57 surgery is
 * caught loudly. C57+ will EVOLVE these guards as zones are extracted
 * (guards-follow-code, C50 precedent).
 *
 * Zone model (spec: AME/specs/relay-processmessage-split-spec.md):
 *   Z1 L2669-3128  gate stages (AutoLoop intercept, topic routing/locks,
 *                  slash delegates, broadcast fan-out, security/attachment
 *                  interception, semantic detect)
 *   Z2 L3129-5264  mega try pipeline (LLM turn loop, tools, streams, reply)
 *   Z3 L5265-5296  catch family + finally (state reset + smart-merge cleanup)
 *
 * State-passing red-line (C57 contract): 5 Z1 locals are MUTATED/READ across
 * the Z2 seam — _requestHistoryRef(23), _requestTopicId(23),
 * _cleanedUserText(7), _requestTopicContext(7), _semanticContextHint(7 refs;
 * declared L2681, re-assigned null at Z2 entry, set by detect, consumed by
 * prompt builders).
 *
 * Guard conventions: C53/C54/C56 house style — programmatic window discovery
 * (line-number-free regex anchors), word-boundary line counts, byte-exact
 * pins, definition-form regex unaffected by comment mentions.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, test, expect } from "vitest";
// relay.js whole-file bytes/lines: ONE owner (helpers/relay-host-geometry.js), not a private copy.
import { assertRelayHostGeometry } from "./helpers/relay-host-geometry.js";

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");

const src = fs.readFileSync(RELAY_F, "utf8");
const pmPart = fs.readFileSync(path.join(REPO, "src/chatroom/relay-pm-intercept.js"), "utf8"); // C57
const lines = src.split("\n");

// -- programmatic anchors (line-number-free; drift-safe to edits above) --
const defIdx = lines.findIndex((l) => /^  async _processMessage\(channelName, messageData\) \{/.test(l));
const nextIdx = lines.findIndex((l) => /^  _buildUnifiedSystemPrompt\(/.test(l));
const bodyLines = lines.slice(defIdx, nextIdx); // def line .. line before sibling def

// Z2 window: unique re-assign token -> mega catch (4-space `} catch (e) {`)
const z2Start = bodyLines.findIndex((l) => l.includes("const _gateCtx = { msgText, _semanticContextHint };")); // C57: Z2 entry = gate delegate
const z2RelCatch = bodyLines.findIndex((l, i) => i > z2Start && /^    \} catch \(e\) \{/.test(l));
const z2Lines = bodyLines.slice(z2Start, z2RelCatch);

const wordLines = (arr, name) => arr.filter((l) => new RegExp("\\b" + name + "\\b").test(l)).length;

// ── Pin owner ───────────────────────────────────────────────────────────────
// Single owner for every number G1/G3 assert (G5 delegates
// whole-file geometry to helpers/relay-host-geometry.js). Before 2026-11-14 each
// assertion carried its own inline re-pin census, so the same C502/C598/C599/
// C601 history was written out 2-3x and three TODO(charles) notes survived
// pointing at bands that had already moved twice. History is now kept once,
// next to the value it explains; the assertions read the value.
const PINS = {
  // _processMessage body: def line .. sibling _buildUnifiedSystemPrompt
  bodyMin: 317, // [2026-11-22 Charles] #4324 deleted the AutoLoop intercept inside _processMessage (−18L: banner + try/catch + call site). Measured 317, pinned exact. Was 335: C66 2026-11-18 catch-family band out (347 -> 335 measured = -12 inline +1 delegation, reconciles with file 674L -> 662L); was C65 desktop-presence band out (382 -> 347 measured, -40 inline +5 delegation); was 382 C64 auto-reset gate out -> relay-pm-contextreset.js (403 -> 382 measured, -26 inline +5 delegation; was 403 C63 fan-out)
  bodyMax: 774, // P3-87 +11 checkpoint-parity (C63 band 675-712; C122 713; P2 +19)
  awaitsMin: 13, // [2026-11-22 Charles] #4324 AutoLoop intercept removal took its single await with it (14 -> 13, matches relay.js -18L/-875B). Was 47 -> C57 44 -> C60 38 -> C61 28 -> C62 20 -> C63 19 -> C63-fanout 15 -> C64 14 (2 awaits in the auto-reset gate moved to relay-pm-contextreset.js, 1 call-site await added: -2+1)
  // Z1-Z2 mutable-crossing census: local name -> minimum word-boundary refs in Z2
  crossRefsMin: {
    _requestHistoryRef: 5, // C63 4 post-cut + 1 run-delegate ctx prop
    _requestTopicId: 5, // C502 4 refs moved to relay-pm-stream.js (C63: 8)
    _cleanedUserText: 3, // C63 2 post-cut + delegate/ctx
    _requestTopicContext: 3, // C63 2 post-cut + delegate/ctx
    _semanticContextHint: 4, // C63 3 post-cut + delegate/ctx
  },
};

describe("r58: relay.js _processMessage split blueprint freeze (C56)", () => {
  test("G1: monolith present + geometry (body band + await census)", () => {
    expect(defIdx).toBeGreaterThanOrEqual(0);
    expect(nextIdx).toBeGreaterThan(defIdx);
    expect(bodyLines.length).toBeGreaterThanOrEqual(PINS.bodyMin);
    expect(bodyLines.length).toBeLessThanOrEqual(PINS.bodyMax);
    const awaits = bodyLines.filter((l) => l.includes("await ")).length;
    expect(awaits).toBeGreaterThanOrEqual(PINS.awaitsMin);
  });

  test("G2: 3 delegate wiring pairs intact (6 intentional `.then(ok,retry)` enqueues)", () => {
    // C85 re-base: all 3 delegate pairs moved with the receiveMessage family into
    // relay-receivemessage-methods.js — count across the family (r57 G4 chain).
    const part = fs.readFileSync(path.join(REPO, "src/chatroom/relay-receivemessage-methods.js"), "utf8");
    const calls = (lines.join("\n") + "\n" + part)
      .split("\n")
      .filter((l) => /this\._processMessage\(channelName, /.test(l));
    expect(calls.length).toBe(6); // 3 pairs x (ok, retry) — r57 G4 chain, family-scope since C85
  });

  test("G3: Z1-Z2 mutable-crossing census (5 locals — C57 state-passing contract)", () => {
    expect(z2Start).toBeGreaterThanOrEqual(0);
    expect(z2RelCatch).toBeGreaterThan(z2Start);
    for (const [name, min] of Object.entries(PINS.crossRefsMin)) {
      expect(wordLines(z2Lines, name), name).toBeGreaterThanOrEqual(min);
    }
    // decl in Z1 + unique re-assign token at Z2 entry
    expect(src).toContain("let _semanticContextHint = null;");
    expect(pmPart).toContain("_semanticContextHint = null; // re-assign (declared at top of _processMessage)");
  });

  test("G4: Z3 tail contract (catch-family state reset + finally smart-merge)", () => {
    expect(src).toContain("} finally {");
    expect(src).toContain("_smartMergeCleanup();");
    expect(bodyLines.some((l) => l.includes("this._isProcessing = false;"))).toBe(true);
  });

  test("G5: file band continuity (r56/r57 chained band — recon cycle touches nothing)", () => {
    // Was a THIRD private copy of the same two facts (band [33,919..143,500] +
    // linesExact 662) beside the helpers/ single owner; it went stale when
    // 2aa6925e8 (dataDir "." -> getDataDir(), +5L sanctioned, owner re-pinned
    // per protocol) missed this copy -> full-suite red (row P1 2026-11-20,
    // 667 != 662). Delegating is also TIGHTER: owner asserts exact 34,355B,
    // the old pin only floored bytes.
    assertRelayHostGeometry(RELAY_F, lines);
  });
});
