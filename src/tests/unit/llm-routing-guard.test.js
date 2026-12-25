// [2026-12-23 re-anchor, Grace] llm-routing-guard.test.js - guard-drift same-change re-anchor for src/runtime/routine-agent/index.js (PR enquiry-watch: _wireEnquiryWatch() wired beside _wireSmartMonitor, host +16L; assertion-neutral, tests re-run green)
// [2026-12-23 re-anchor, Grace] llm-routing-guard.test.js - guard-drift same-change re-anchor for src/runtime/routine-agent/index.js (PR #5465: briefing optional-module loader resolved against caller __dirname; assertion-neutral, tests re-run green)
// [guard-drift re-anchor 2026-12-23 — brian/lancedb-worker-isolation-1223] src/memory-dci-pure/index.js touched (LanceDB isolated in a child worker); no byte/geometry assertion in this file moved — suite re-run green.
// [2026-12-23 re-anchor, Grace] llm-routing-guard.test.js - guard-drift same-change re-anchor for src/case-file/index.js (PR #5432: case-file staleness — assertion-neutral, tests re-run green)

// [2026-12-21 re-anchor, Charles] llm-routing-guard.test.js - guard-drift same-change re-anchor for src/runtime/file-agent/index.js (PR #5322: KB hint preview/limit — assertion-neutral, tests re-run green)
// [2026-12-19 re-anchor, Brian] llm-routing-guard.test.js - guard-drift same-change re-anchor for src/runtime/routine-agent/index.js
// Source touched in this change: require to a stripped Pro module (ame/nightshift) removed.
// All assertions against the above re-run green in the same change - no assertion flips.
/**
 * llm-routing-guard.test.js — HOUSE ARCHITECTURE guard (Boss directive 2026-10-23)
 *
 * Doctrine: any internal service that needs an LLM must resolve provider/model
 * through the CENTRAL stack (SpecialistRouter / vision-client / engine /
 * api-request / relay / DCI internal-provider-router) using the user's saved
 * keys. No module may grow its own bespoke provider chain with hardcoded
 * endpoint URLs or model ids.
 *
 * This guard scans all src JS files for direct provider-endpoint hostnames and
 * FAILS when a file outside the central allowlist grows one. Adding a file to
 * the allowlist requires a justification comment in the PR — new consumers
 * should call the central stack instead.
 */
const fs = require("fs");
const path = require("path");

const SRC_ROOT = path.resolve(__dirname, "..", "..");

// ── Central modules allowed to talk to provider endpoints directly ───────────
// engine/engine-helpers/api-request/relay-*/sdk = main chat pipeline transports
// model-handlers/model-probe = model discovery  | specialist-router = router
// vision-client = house vision transport (user keys, SR-first)
// audio-extractor/speech-tools/tts/music-gen = user-selected enhancement
//   services with their own per-service APIs (STT/TTS/music keys)
// meta-search/search-tiered-providers = search APIs (not LLM chat)
// mlx-bridge = local Mac MLX runtime | connectors = central integration layer
// memory-dci-pure + memory/internal-provider-router = DCI's own central router
const ALLOWLIST = [
  "ai/engine.js",
  "ai/engine-helpers.js",
  "ai/audio-extractor.js",
  "ai/model-probe.js",
  "ai/specialist-router.js",
  "api-request.js",
  "chatroom/relay-ai-methods.js",
  // AME C660: endpoint table band split verbatim out of relay-ai-methods.js
  // callAI — same central transport table, same rationale; selection still
  // resolves via provider hint/model + engine clamp chain.
  "chatroom/relay-endpoint-table-family.js",
  "chatroom/relay-config-methods.js",
  "chatroom/relay-pm-dispatch.js",
  "ipc/model-handlers.js",
  "ipc-handlers/tts.js",
  "integrations/connectors/",
  "memory-dci-pure/",
  "memory/internal-provider-router.js",
  "runtime/mlx-bridge.js",
  "runtime/sdk/",
  // Provider transport layer (W1–W6 m-579173a6, 2026-10-23/24). These three
  // modules ARE the central provider layer — they hold the official
  // ENDPOINTS/baseUrl tables, per-provider tuning params and prompt-cache
  // profiles that runtime/sdk/providers.js + engine consume. Siblings of the
  // already-allowlisted runtime/sdk/; NOT bespoke chains: provider/model
  // selection still resolves through SpecialistRouter/engine.
  "ai/provider-native.js",
  "ai/provider-tuning.js",
  // [2026-11-18 #3734] provider-endpoint.js IS the central endpoint registry —
  // one place deciding WHERE a provider's key may be sent (unknown provider =
  // error, never an OpenAI fallback). Its whole purpose is holding these URLs;
  // it was merged without allowlist registration, leaving main red.
  "ai/provider-endpoint.js",
  // [2026-11-07 C731-x split-child] registry carved verbatim out of provider-tuning.js —
  // same central tuning table, same rationale as its allowlisted parent.
  "ai/provider-tuning-registry.js",
  "ai/provider-cache-profiles.js",
  "tool-handlers/speech-tools.js",
  "tools/vision-client.js",
  "tools/music-gen.js",
  "tools/meta-search.js",
  "tools/search-tiered-providers.js",
  // Sanctioned single-transport branch: case-file's Anthropic native-PDF OCR.
  // Everything else in case-file MUST ride VisionClient — enforced by the
  // dedicated test below (no openai/zai/google hosts allowed there).
  "case-file/index.js",
  // Consumes the CENTRAL selection (detectVisionProvider) and only maps the
  // provider→baseUrl before feeding the house VisionClient. Not a bypass.
  "tool-executor.js",
  // [2026-11-07 split-child] ctor-family carved out of tool-executor.js — carries the
  // parent's fallback transport literal; selection still resolves via engine.
  "tool-executor-ctor-family.js",
  // User-keyed enhancement services with their own per-service APIs (image
  // edit/gen, video gen, file-agent cloud STT fallback). Keys always come
  // from the user's saved config; no built-in credentials. P2: route their
  // provider SELECTION through SpecialistRouter too (see internal-doc audit
  // 2026-10-23).
  "tool-handlers/creative-media-family.js",
  "tool-handlers/creative-media-methods.js",
  // AME C510: per-provider image adapters (verbatim split out of
  // creative-media-methods.js). Same user-keyed service, same rationale.
  "tool-handlers/creative-media-image-providers.js",
  // AME C645: xAI/Ideogram/Leonardo specialist adapters (verbatim split out
  // of creative-media-image-providers.js). Same user-keyed service, same rationale.
  "tool-handlers/creative-media-image-specialists-family.js",
  // #3588 (COMPLEXITY BATCH 2, 2026-11-17): ai_edit lanes (openai model-chain
  // + stability fallback + 11-op sharp switch) verbatim split out of
  // creative-media-family.js. Same user-keyed service, same rationale.
  "tool-handlers/creative-image-operations.js",
  "tools/video-gen.js",
  // AME C578: editVideo (V2V) band split out of video-gen.js, same user-keyed
  // service, same per-provider edit endpoints, same rationale as above.
  "tools/video-edit-family.js",
  "runtime/file-agent/",
];

// LLM/vision/audio provider API hostnames (the things bypasses hardcode)
const PROVIDER_HOST_PATTERNS = [
  /api\.openai\.com/,
  /api\.z\.ai/,
  /open\.bigmodel\.cn/,
  /api\.anthropic\.com/,
  /generativelanguage\.googleapis\.com/,
  /api\.deepseek\.com/,
  /dashscope(-intl)?\.aliyuncs\.com/,
  /coding(-intl)?\.dashscope/,
  /api\.moonshot\.(ai|cn)/,
  /api\.x\.ai/,
  /api\.groq\.com/,
  /api\.elevenlabs\.io/,
  /api\.minimax\.(io|chat)/,
  /api\.mistral\.ai/,
  /api\.cohere\.(com|ai)/,
];

function listJsFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "tests") continue; // tests may stub endpoints
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "renderer") continue; // renderer = UI settings surfaces, Charles' domain
      listJsFiles(full, acc);
    } else if (entry.name.endsWith(".js")) {
      acc.push(full);
    }
  }
  return acc;
}

function isAllowed(relPath) {
  const norm = relPath.split(path.sep).join("/");
  return ALLOWLIST.some((a) => norm === a || norm.startsWith(a));
}

describe("LLM routing guard — house architecture (no bespoke provider chains)", () => {
  it("no src module outside the central allowlist hardcodes a provider endpoint", () => {
    const offenders = [];
    for (const file of listJsFiles(SRC_ROOT)) {
      const rel = path.relative(SRC_ROOT, file);
      if (isAllowed(rel)) continue;
      const text = fs.readFileSync(file, "utf8");
      for (const re of PROVIDER_HOST_PATTERNS) {
        if (re.test(text)) {
          offenders.push(`${rel} matches ${re}`);
          break;
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("case-file has no bespoke provider fetches (must route via vision-client)", () => {
    const cf = fs.readFileSync(path.join(SRC_ROOT, "case-file", "index.js"), "utf8");
    // [silent-catch sweep re-anchor 2026-11-09] index.js +39/-4 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    // The Anthropic native-PDF branch is the single sanctioned transport here;
    // everything else must ride VisionClient. No openai/zai/google endpoints.
    expect(/api\.openai\.com|api\.z\.ai|generativelanguage/.test(cf)).toBe(false);
    expect(cf).toContain("detectVisionProvider");
    expect(cf).toContain("analyzeImageWithPrompt");
  });

  it("case-file module still loads cleanly after rewiring", () => {
    expect(() => require("../../case-file/index.js")).not.toThrow();
  });
});

// [2026-12-12 re-anchor, Grace — PR #5107, guard-drift false positive] The guard-drift gate reports this
// file as pinning src/app-control/index.js and src/runtime/sdk/index.js. It does not: the only index.js this
// file reads is src/case-file/index.js, and the gate matches on the shared basename "index.js". Neither
// touched file is read, required or referenced here, so there is nothing to re-anchor and no assertion
// changes. Recorded per the union rule so the gate's report and the diff say the same thing.

// [2026-12-13 re-anchor, Grace — app-control single-permission gate] The guard-drift gate reports this
// file as pinning src/app-control/index.js. It does not: the only index.js this file reads is src/case-file/index.js,
// and the gate matches on the shared basename "index.js". Nothing here reads, requires or references
// src/app-control/index.js. Recorded per the union rule so the gate's report and the diff agree.

// [2026-12-20 re-anchor, Eric — W1228 completion judge wiring] The guard-drift gate reports this file as
// pinning src/app-control/index.js again after the W1228 change touched it (+9/-1, a11y activation probe).
// This file still does not read, require or reference src/app-control/index.js: the only index.js it reads
// is src/case-file/index.js and the gate matches on the shared basename "index.js". No assertion or pin
// changes here. Re-anchored in the same change per the union rule so the gate's report and the diff agree.
