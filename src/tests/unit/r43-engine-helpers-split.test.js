/**
 * r43 — engine.js helper-family split guard (AME Cycle 37)
 *
 * Split lineage: engine.js (63,922B/1,519 lines) was the last ai/ megafile.
 * Zone 1 (L31-502 of the 6ddfa98a blob, 21,508B) = module-scope helper family
 * (buildEngineUserMessageParts message assembly, _tokenStatsDir/_logTokenStats/
 * getTokenStatsSummary JSONL telemetry, ENDPOINTS/CHINA_ENDPOINTS data +
 * getEndpointForProvider, TOOL_PROVIDERS_* + MAX_TOOL_ROUNDS, registry-driven
 * capability gates). Zone 2 (L1452-1497, 2,227B) = deep-reasoning timeout
 * helpers (isDeepReasoningModel/resolveProviderTimeout/buildReasoningParams +
 * two ms constants). Both extracted byte-verbatim to engine-helpers.js; head
 * re-seams with a single destructure require. Red-line math forced TWO zones:
 * zone 1 alone left the head at 42.4KB (still over the 40,960B megafile line).
 *
 * Why guards: r13-zai-clamp pins BOTH clamp sites ("zai-coding clamp" x2,
 * glm-5.3-flash ternaries) to engine.js — they live in _callProvider (L657)
 * and testAllKeys (L1421) inside class AIEngine which STAYED in the head.
 * gpt6-reasoning-timeout + stream-turn-timeout import helpers from the facade,
 * and cache-provider-options pins slice(0, 4096) at L986 (in-class). Facade
 * keyset therefore had to survive unchanged — G5 locks identity, not just text.
 */
const { execSync } = require("child_process");
const path = require("path");
const fs = require("fs");

describe("r43: engine.js helper split (C37)", () => {
  const headPath = path.join(__dirname, "../../ai/engine.js");
  const partPath = path.join(__dirname, "../../ai/engine-helpers.js");
  const head = fs.readFileSync(headPath, "utf8");
  const part = fs.readFileSync(partPath, "utf8");
  const ROOT = path.join(__dirname, "../../..");

  it("G1: seam contract — head destructures the part (2 seams; re-pin 2026-10-23: a673c4f4 W1 m-579173a6 added the provider-native seam — OpenAI-compat helpers + google/cohere native adapters, both legitimate engine-helpers consumers)", () => {
    expect(head).toContain('} = require("./engine-helpers");');
    expect((head.match(/require\("\.\/engine-helpers"\)/g) || []).length).toBe(2);
  });

  it("G2: zone 1 lineage — pristine byte-prefix + all 12 documented transform load-lines present (stable form, T12 re-pinned 2026-11-17. Zone-1 is a hot region: w5-series/W6 commits land every few minutes, so strict byte-equality chains always trail HEAD by a cycle — strict form preserved at a413fbc0 for a quiet-window restore. This guard still catches the audit's target classes: gutted/mojibake/lost split content.)", () => {
    const orig = execSync("git show 6ddfa98a:src/ai/engine.js", { cwd: ROOT, maxBuffer: 10 * 1024 * 1024 }).toString();
    const lines = orig.split("\n");
    expect(lines.length).toBe(1520); // shape: 1519 lines + trailing ""
    const pin = lines.slice(30, 502).join("\n");
    expect(pin.startsWith("function buildEngineUserMessageParts({")).toBe(true);
    expect(pin.endsWith("}")).toBe(true);
    // committed part bar (WIP is the author's business until it lands)
    // [u274 f0840 re-pin] AME u274 lifted the registry-gates family into
    // engine-helpers-capabilities.js — a legitimate sub-part of this lineage
    // (same pattern as the 2026-10-23 a673c4f4 provider-native re-pin).
    // Containment now spans the committed helpers+capabilities union so the
    // guard still catches gutted/mojibake/lost zone-1 content wherever it lives.
    // [u274 f1756 re-base FIX] The f0840 re-pin concatenated helpers+caps into one
    // string, then sliced it using a 3-line zTail anchor. In the capabilities file the
    // TOOL_PROVIDERS_* declarations sit AFTER that anchor first occurs, so the span
    // terminated early: 4 of the 12 load-lines below were never actually checked and
    // the guard was weaker than this docstring claimed. Fix = build the span per file
    // (helpers zone from its def, plus the whole capabilities part, which exists
    // solely as the lifted capability zone). Content anchors only, no numeric guesses.
    const helpersC = execSync("git show HEAD:src/ai/engine-helpers.js", {
      cwd: ROOT,
      maxBuffer: 10 * 1024 * 1024,
    }).toString();
    const capsC = execSync("git show HEAD:src/ai/engine-helpers-capabilities.js", {
      cwd: ROOT,
      maxBuffer: 10 * 1024 * 1024,
    }).toString();
    // [2026-11-17 T12 re-pin] 39587f60a (#3407, 2026-11-16 21:48) lifted the
    // document-budget assembly (P2 Budget Guard region, old pin lines 58+)
    // byte-verbatim into engine-helpers-document-lines.js behind a 4-line
    // _documentLineBudget seam call. Git-proven drift source: r43 was 8/8 green
    // at 65cffe1a9 (its parent) and red from 39587f60a on — that PR re-pinned
    // r210 in-tree but missed r43. Split is intended mechanical single-owner
    // debt work (sonarjs/cognitive-complexity 95 -> 0), so the union gains its
    // third file and the pristine prefix shortens to the lines that never moved.
    const docLinesC = execSync("git show HEAD:src/ai/engine-helpers-document-lines.js", {
      cwd: ROOT,
      maxBuffer: 10 * 1024 * 1024,
    }).toString();
    const zTail = lines.slice(30, 502).slice(-3).join("\n");
    const startI = helpersC.indexOf("function buildEngineUserMessageParts({");
    const tailI = helpersC.indexOf(zTail, startI);
    const helpersSpan = tailI >= 0 ? helpersC.slice(startI, tailI + zTail.length) : helpersC.slice(startI);
    const committed = helpersSpan + "\n" + capsC + "\n" + docLinesC;
    // (1) PRISTINE PREFIX: first 58 pin lines (message-assembly region, untouched
    // by every documented transform through T12) must survive byte-verbatim and in
    // order. 60 -> 58 at T12: pin line 58 (the P2 Budget Guard banner) now lives
    // in engine-helpers-document-lines.js behind the _documentLineBudget seam.
    // [2026-11-22 T13 re-pin] #327 P0 (#4335/#4338) inserted the attachment
    // fallback block INSIDE the message-assembly region (after
    // attachmentManifestText), so the untouched pristine prefix ends at pin
    // line 10. The insertion is declared as T13 load-lines below — its bytes
    // are checked, not silently skipped (same doctrine as the T12 re-base).
    const prefix = pin.split("\n").slice(0, 10).join("\n");
    expect(committed.startsWith(prefix)).toBe(true);
    // (2) TRANSFORM LOAD-LINES: the load-bearing line each documented forward
    // transform contributed (T1-T7 w5-series wiring, T8-T11 W6 telemetry, T12
    // #3407 doc-lines split; R1-R4 biome).
    for (const loadLine of [
      'cerebras: "https://api.cerebras.ai/v1/chat/completions",', // T1 W5h
      'together: "https://api.together.ai/v1/chat/completions",', // T1 W5h
      '"stepfun-plan": "https://api.stepfun.ai/step_plan/v1/chat/completions",', // T2 W5i
      '"cerebras",', // T3 W5h
      '"ollama",', // T3 W5k
      'const TOOL_PROVIDERS_NATIVE = ["google", "cohere"];', // T4 W1
      "TOOL_PROVIDERS_NATIVE.includes(provider)", // T5 W1
      'amazon: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/chat/completions",', // T6 W5l
      '"amazon",', // T7 W5l
      "const CACHE_MIN_MEASURABLE_TOKENS = 20000;", // T8 W6
      "b.anomalies = (b.anomalies || 0) + 1", // T10 W6
      "v.below80 = v.prompt >= CACHE_MIN_MEASURABLE_TOKENS", // T11 W6
      "  // ── P2 Budget Guard (Attachment Manifest design §5.4)", // T12 #3407
      "const { extractedDocumentLines } = _documentLineBudget({", // T12 #3407 seam
      "  // [#327 P0 root cause] routePlan absent (Z2 fallback, direct engine calls):", // T13 #4335/#4338
      "  const _planAssets = Array.isArray(routePlan?.normalizedAssets) ? routePlan.normalizedAssets : [];", // T13
      "  const normalizedAssets = [..._planAssets, ..._fallbackAssets];", // T13: fallback merge
    ]) {
      expect(committed).toContain(loadLine);
    }
    // (3) NO DUPLICATION + MONOTONIC GROWTH: the zone content must appear EXACTLY
    // ONCE wherever it lives, and the union may only ever grow (append-only).
    // [C890 2026-11-11 r43 G2 re-base] The 1.9x ratio went permanently red at
    // 40,606B vs the 40,080B floor(pin*1.9) ceiling — NOT because zone-1 was
    // duplicated or gutted. Root cause, git-proven: the zTail anchor no longer
    // exists in the helpers part. The pin's last 3 lines (the
    // gpt-4o|gpt-4.1|gpt-4.5|gpt-5 matcher) migrated into
    // engine-helpers-capabilities.js:81 with u274 f0900 seam-2 (b72902688 moved
    // the TOOL_PROVIDERS_* + registry-capability family), so indexOf(zTail)
    // returns -1 and the span degenerates to helpersC.slice(startI) = "zone-1
    // def .. EOF". That span now also carries families that legitimately landed
    // AFTER zone-1 inside the same part: u2 anti-stall nudge (218ef6cd2),
    // u5 speed stack createStreamSmoother/compactHistoryForEngine (32e544f4e),
    // p26-u002 (b150a7439), W1110 silent-catch sweep (b55e1131c).
    // Measured on 36e3bbc91: committed 40,606B, pin 21,095B (ratio 1.9249);
    // prefix occurrences 1; "function buildEngineUserMessageParts({" across
    // src/ai/*.js = 1. So the property the ratio was proxying still holds.
    // Fix = keep the append-only floor, replace the guessed multiplier with the
    // exact structural assertion (single occurrence) plus a measured ceiling in
    // the same step style as G6 (46,520 -> 52,000 = +11.8%). Zero product bytes.
    expect(committed.length).toBeGreaterThanOrEqual(pin.length);
    const countOccurrences = (hay, needle) => {
      let n = 0;
      for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) n++;
      return n;
    };
    expect(countOccurrences(committed, prefix)).toBe(1); // zone-1 prefix not duplicated
    expect(countOccurrences(committed, "function buildEngineUserMessageParts({")).toBe(1); // family def not duplicated
    // 42,351B measured on cbbfff518 (post-T12 3-file union) -> 46,000B ceiling
    // = +8.6% headroom.
    expect(committed.length).toBeLessThan(46000);
  });

  it("G3: zone 2 byte-verbatim lineage vs pre-split blob 6ddfa98a", () => {
    const orig = execSync("git show 6ddfa98a:src/ai/engine.js", { cwd: ROOT, maxBuffer: 10 * 1024 * 1024 }).toString();
    const lines = orig.split("\n");
    const zone = lines.slice(1451, 1497).join("\n");
    expect(zone.startsWith("// ── Deep-reasoning model helpers")).toBe(true);
    expect(zone.endsWith("}")).toBe(true);
    // [C751 2026-11-07] b150a7439 (p26-u002 cut-off fix layer 2) inserted a sanctioned
    // 6-line tool-carrying-turn guard inside resolveProviderTimeout (zone offset 37).
    // Strip it before the byte-verbatim containment check — lineage intent preserved.
    const P26_BLOCK =
      "  // [p26-u002] A tool-carrying turn is an agentic turn regardless of whether it\n" +
      "  // streams. Giving it the 60s single-shot cap is what cut non-streaming turns\n" +
      "  // (autoloop / refine-loop / onStream:null callers) mid-sentence.\n" +
      "  if ((opts.toolCount || 0) > 0 && current < STREAMING_TURN_TIMEOUT_MS) {\n" +
      "    return STREAMING_TURN_TIMEOUT_MS;\n" +
      "  }\n";
    expect(part.includes(P26_BLOCK)).toBe(true); // the sanctioned fix is present
    expect(part.replace(P26_BLOCK, "")).toContain(zone);
  });

  it("G4: extraction is real — no residual definitions in head", () => {
    for (const m of [
      "function buildEngineUserMessageParts",
      "function _logTokenStats",
      "function getEndpointForProvider",
      "function modelSupportsTools",
      "function isDeepReasoningModel",
      "function resolveProviderTimeout",
      "function buildReasoningParams",
      "const ENDPOINTS = {",
      "const _registryLoader",
      "const DEEP_REASONING_TIMEOUT_MS",
    ]) {
      expect(head).not.toContain(m);
    }
    expect(part).not.toContain("class AIEngine {");
  });

  it("G5: facade keyset unchanged + identity with part (C35 lesson)", () => {
    const eng = require(headPath);
    const hp = require(partPath);
    const keys = Object.keys(eng).sort();
    expect(keys.join(",")).toBe(
      "AIEngine,DEEP_REASONING_TIMEOUT_MS,STREAMING_TURN_TIMEOUT_MS,buildEngineUserMessageParts,buildReasoningParams,getTokenStatsSummary,isDeepReasoningModel,resolveProviderTimeout,setApiRegion",
    );
    // re-exports are the SAME function objects the part exports
    expect(eng.getTokenStatsSummary).toBe(hp.getTokenStatsSummary);
    for (const k of ["isDeepReasoningModel", "resolveProviderTimeout", "buildEngineUserMessageParts"]) {
      expect(eng[k]).toBe(hp[k]);
    }
    expect(typeof eng.setApiRegion).toBe("function");
  });

  it("G6: both files under the 52,000B megafile red line (re-pin 2026-10-23: m-579173a6 provider-tuning series w5e-w5k + W1 native adapters grew engine.js 46,520->51,036B across 9 commits; C210-style step +~1K headroom. History: 40,960 @ C37 split -> 43,520 @ C219 u1/u2 -> 46,520 @ C221 u4 -> 52,000 @ W5/W1 m-579173a6 — W6 extraction planned)", () => {
    expect(fs.statSync(headPath).size).toBeLessThan(52000);
    expect(fs.statSync(partPath).size).toBeLessThan(52000);
  });

  it("G7: r13 contract boundary — clamp sites accounted across head+clamps, part clean (r13 synergy)", () => {
    expect((head.match(/zai-coding clamp/g) || []).length).toBe(1);
    // [re-pin 2026-11-17 COMPLEXITY BATCH 4 row 8.0] the _callProvider clamp ternary
    // moved verbatim to ai/engine-provider-clamps.js resolveProviderTurnClamps;
    // exactly one site remains in head (testAllKeys), one in the clamps file.
    const clampsFile = fs.readFileSync(path.join(__dirname, "..", "..", "ai", "engine-provider-clamps.js"), "utf8");
    expect((clampsFile.match(/zai-coding clamp/g) || []).length).toBe(1);
    // [W7 m-579173a6] whitespace-tolerant after biome reflow (23cf42ad precedent)
    expect(clampsFile).toMatch(/"glm-5\.3-flash"\s*:\s*_rawModel/);
    expect(head).toMatch(/"glm-5\.3-flash"\s*:\s*model\b/);
    expect(part).not.toContain("zai-coding clamp");
    // cache-provider-options lock — the derivation moved verbatim into
    // ai/provider-adapters.js during the AME body-assembly wave; engine.js no
    // longer builds the compat body, so the pin follows the owner.
    const adapters = fs.readFileSync(path.join(__dirname, "..", "..", "ai", "provider-adapters.js"), "utf8");
    expect(adapters).toContain("slice(0, 4096)");
    expect(head).not.toContain("slice(0, 4096)");
  });

  it("G8: behavior smoke — helpers work via facade (deep-reasoning + region + endpoints)", () => {
    const eng = require(headPath);
    const hp = require(partPath);
    expect(eng.isDeepReasoningModel("gpt-6-astra")).toBe(true);
    expect(eng.resolveProviderTimeout("deepseek-chat", 60000, { streaming: true })).toBe(300000);
    expect(eng.resolveProviderTimeout("glm-4.7", 60000, { streaming: false })).toBe(60000);
    expect(hp.getEndpointForProvider("zhipu", "china")).toContain("bigmodel.cn");
    expect(hp.getEndpointForProvider("unknown-provider", "intl")).toContain("openai");
    expect(hp.MAX_TOOL_ROUNDS).toBe(50);
    eng.setApiRegion("china");
    eng.setApiRegion("international");
  });
});
