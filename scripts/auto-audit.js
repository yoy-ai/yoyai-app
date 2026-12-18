#!/usr/bin/env node
/**
 * auto-audit.js — YOY Automated Verification & Audit Script
 * Run after every commit to catch bugs before they ship.
 *
 * Usage: node scripts/auto-audit.js [--quick] [--full]
 *   --quick: Registry + syntax only (fast, ~5s)
 *   --full:  All checks (default, ~30s)
 *
 * Checks:
 *   1. Registry integrity (no null models, valid fields)
 *   2. Syntax validation on modified files
 *   3. SpecialistRouter edge cases
 *   4. Pipeline wiring (tool → handler → API)
 *   5. Capability Tab save/restore
 *   6. Failure handling
 *   7. Image-gen wiring (post-mortem of 8/31 + 9/5 total failures)
 *      — phantom models, cross-provider model leaks, key-chain blind
 *        spots, modelOverride ignored. See lesson_1788612663333.
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "src");

let passed = 0;
let failed = 0;
let warnings = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    failures.push(`❌ ${name}: ${detail || "failed"}`);
  }
}

function warn(name, detail) {
  warnings++;
  console.log(`  ⚠️  ${name}: ${detail}`);
}

// ─── 1. REGISTRY INTEGRITY ─────────────────────────────
function auditRegistry() {
  console.log("\n📊 1. Registry Integrity");
  const regPath = path.join(SRC, "ai", "ai-model-registry.json");
  if (!fs.existsSync(regPath)) {
    check("registry exists", false, "ai-model-registry.json not found");
    return;
  }
  const reg = JSON.parse(fs.readFileSync(regPath, "utf8"));
  const providers = reg.providers || {};
  const providerKeys = Object.keys(providers);

  // Flatten models from all providers (models is an object keyed by model ID)
  const models = [];
  for (const [pid, p] of Object.entries(providers)) {
    const pModels = p.models || {};
    for (const [mid, m] of Object.entries(pModels)) {
      if (m) models.push({ pid, mid, ...m });
    }
  }

  check("registry has providers", providerKeys.length > 0, "no providers found");
  check("registry has models", models.length > 0, "no models found");
  check(
    "no null model entries",
    !models.some((m) => m.mid === "undefined" || m.mid === "null"),
    "found undefined/null model IDs"
  );
  check(
    "no empty model names",
    !models.some((m) => String(m.mid).trim() === ""),
    "found empty model IDs"
  );

  // Every model must declare a category
  const expectedCats = ["chat", "specialized", "image_generation", "video_generation", "tts", "stt", "music_generation", "audio-gen"];
  const badCat = models.filter((m) => m.categories && !m.categories.some((c) => expectedCats.includes(c)));
  check(
    "model categories valid",
    badCat.length === 0,
    `${badCat.length} models have invalid categories`
  );

  // ─── CROSS-PROVIDER MODEL LEAK GUARD ───────────────────
  // Post-mortem 9/5 (corrected): gpt-image-2 is REAL (OpenAI 2026-04-21).
  // The actual failure: OpenAI-named default model was passed UNCHANGED to
  // Google's v1beta endpoint → "models/gpt-image-2 is not found for API
  // version v1beta". Guard = per-provider model sanitizer (section 7), and
  // this registry check: every provider's models must match that provider's
  // naming convention (heuristic for known families).
  const PROVIDER_MODEL_FAMILIES = {
    google: /^(imagen-|gemini-)/,
    openai: /^(gpt-|o[1-9]-|dall-e-|chatgpt-)/,
    xai: /^(grok-)/,
    deepseek: /^deepseek-/,
    qwen: /^(qwen-|qvq-)/,
    zhipu: /^(glm-|cogview-|cogvideo-)/,
  };
  let familyLeaks = [];
  for (const [pid, prov] of Object.entries(providers)) {
    const fam = PROVIDER_MODEL_FAMILIES[pid];
    if (!fam) continue;
    for (const mid of Object.keys(prov.models || {})) {
      // Only flag OBVIOUS cross-family leaks: an openai-style name under google, etc.
      const looksOpenAI = /^gpt-|^dall-e/.test(mid);
      const looksGoogle = /^imagen-|^gemini/.test(mid);
      const looksXAI = /^grok-/.test(mid);
      if (pid === "google" && (looksOpenAI || looksXAI)) familyLeaks.push(`google/${mid}`);
      if (pid === "openai" && (looksGoogle || looksXAI)) familyLeaks.push(`openai/${mid}`);
      if (pid === "xai" && (looksOpenAI || looksGoogle)) familyLeaks.push(`xai/${mid}`);
    }
  }
  check(
    "no cross-provider model family leaks",
    familyLeaks.length === 0,
    `leaks: ${familyLeaks.join(", ")} — model names from one vendor under another vendor's provider entry`
  );
}

// ─── 2. SYNTAX VALIDATION ──────────────────────────────
function auditSyntax(quick) {
  console.log("\n📝 2. Syntax Validation");
  let files;
  try {
    if (quick) {
      files = execSync("git diff --name-only --cached HEAD 2>/dev/null", { cwd: ROOT, encoding: "utf8" })
        .split("\n")
        .filter((f) => f && f.endsWith(".js") && fs.existsSync(path.join(ROOT, f)));
      if (files.length === 0) {
        console.log("  (no staged files — checking nothing)");
        return;
      }
    } else {
      files = execSync("git ls-files '*.js'", { cwd: ROOT, encoding: "utf8" })
        .split("\n")
        .filter(Boolean);
    }
  } catch (e) {
    warn("git ls-files failed", e.message.split("\n")[0]);
    return;
  }

  let ok = 0;
  let bad = 0;
  for (const f of files) {
    try {
      execSync(`node --check "${f}"`, { cwd: ROOT, stdio: "pipe" });
      ok++;
    } catch (e) {
      bad++;
      check(`syntax: ${f}`, false, (e.stderr || e.stdout || e.message).split("\n").slice(0, 3).join(" | "));
    }
  }
  if (bad === 0) console.log(`  ${ok} files valid`);
}

// ─── 3. SPECIALIST ROUTER ──────────────────────────────
function auditRouter() {
  console.log("\n🔀 3. SpecialistRouter");
  let router;
  try {
    router = require(path.join(SRC, "ai", "specialist-router.js"));
  } catch (e) {
    check("router require", false, e.message);
    return;
  }

  const result = router.resolve("vision", {}, null);
  check("router resolves vision", result === null || typeof result === "object", "resolve crashed or non-object");

  try {
    const r2 = router.resolve("vision", {}, null);
    check("router handles empty keys", r2 === null || typeof r2 === "object", "crashed on empty keys");
  } catch (e) {
    check("router handles empty keys", false, e.message);
  }
}

// ─── 4. PIPELINE WIRING ────────────────────────────────
function auditPipeline() {
  console.log("\n🔗 4. Pipeline Wiring");
  const te = fs.readFileSync(path.join(SRC, "tool-executor.js"), "utf8");

  // Check critical tools are registered
  const criticalTools = [
    "edit_file", "search_code", "check_syntax", "run_tests",
    "git_commit", "generate_image", "generate_video", "edit_media",
    "transcribe_audio", "create_document", "create_chart",
  ];
  for (const t of criticalTools) {
    check(`tool ${t} registered`, te.includes(`"${t}"`), `not found in tool-executor.js`);
  }

  // Check SpecialistRouter wired into creative tools
  const ct = fs.readFileSync(path.join(SRC, "tool-handlers", "creative-tools.js"), "utf8");
  check("SpecialistRouter in creative-tools", ct.includes("SpecialistRouter") || ct.includes("specialistRouter"), "not imported");
}

// ─── 5. CAPABILITY TAB ─────────────────────────────────
function auditCapabilityTab() {
  console.log("\n⚙️  5. Capability Tab");
  const est = fs.readFileSync(path.join(SRC, "renderer", "js", "enhancement-stt.js"), "utf8");
  const expected = ["imagegen", "videogen", "musicgen", "tts", "stt", "search", "vision", "imageedit"];
  for (const e of expected) {
    check(`SKILL_PROVIDERS.${e}`, est.includes(e), `not found in enhancement-stt.js`);
  }
}

// ─── 6. FAILURE HANDLING ───────────────────────────────
function auditFailureHandling() {
  console.log("\n🛡️  6. Failure Handling");
  const ct = fs.readFileSync(path.join(SRC, "tool-handlers", "creative-tools.js"), "utf8");

  // Check try/catch blocks exist around critical operations
  const tryCount = (ct.match(/try\s*{/g) || []).length;
  check("has try/catch blocks", tryCount > 10, `only ${tryCount} try blocks`);

  // Check timeout exists
  check("has timeout handling", ct.includes("timeout") || ct.includes("setTimeout"), "no timeout handling");
}

// ─── 7. IMAGE-GEN WIRING (post-mortem 8/31 + 9/5) ──────
// The 8/31 and 9/5 total image-generation failures had four root causes:
//   a) Phantom default model (gpt-image-2) shipped in registry/config
//   b) Cross-provider model leak — an OpenAI-named model sent to Google's
//      v1beta endpoint returns "models/gpt-image-2 is not found for API
//      version v1beta"
//   c) Key-chain blind spot — Capabilities-tab keys saved under
//      config.security.enhancements.* were invisible to _generateImage
//      (which only read config.enhanced.*), so the only China-reachable
//      provider (fal) never entered the key chain
//   d) modelOverride built by the chain but ignored by the attempt loop
// This section proves the fixes stay in place.
function auditImageGenWiring() {
  console.log("\n🎨 7. Image-Gen Wiring");
  let ct;
  try {
    // 2026-10-18 (AME Cycle 10/11): the image-gen family now lives verbatim in
    // creative-media-methods.js — read facade + extraction together so these
    // post-mortem guards keep locking the real code.
    ct = fs.readFileSync(path.join(SRC, "tool-handlers", "creative-tools.js"), "utf8") +
      "\n" + fs.readFileSync(path.join(SRC, "tool-handlers", "creative-media-methods.js"), "utf8");
  } catch (e) {
    check("creative-tools.js readable", false, e.message);
    return;
  }

  // (b) Cross-provider model sanitizer must exist for Google + OpenAI image calls
  check(
    "Google image call has model sanitizer",
    /_imgGenGoogle[\s\S]{0,2000}imagen-|\/_imgGenGoogle[\s\S]{0,2000}gemini-.*image/.test(ct) ||
      /GOOGLE_IMAGE_MODEL|googleImageModel|sanitize.*google/i.test(ct),
    "_imgGenGoogle must only accept imagen-*/gemini-*-image model names (post-mortem 9/5)"
  );
  // Anchor on the last entry of the fallback array (gpt-image-1-mini) and
  // inspect the 700 chars before it — comments elsewhere in the file must
  // not affect the order check.
  const anchorIdx = ct.indexOf("\"gpt-image-1-mini\"");
  const rawSlice = anchorIdx >= 0 ? ct.slice(Math.max(0, anchorIdx - 700), anchorIdx + 30) : "";
  const arraySlice = rawSlice.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  // Quote each ID to avoid substring collisions (gpt-image-1 ⊂ gpt-image-1.5)
  const fallbackOrder = ['"gpt-image-2"', '"gpt-image-1.5"', '"gpt-image-1"'];
  const positions = fallbackOrder.map((m) => arraySlice.indexOf(m)).filter((i) => i >= 0);
  const ordered = positions.length === 3 &&
    positions.every((v, i, a) => i === 0 || v > a[i - 1]);
  check(
    "OpenAI image fallback order: gpt-image-2 first",
    ordered,
    "OpenAI image fallback list must try gpt-image-2 (2026 flagship) before older models"
  );

  // (c) Key chain must read BOTH config paths — config.enhanced.* AND
  //     config.security.enhancements.* (Capabilities-tab save location)
  const readsEnhanced = ct.includes("config.enhanced") || /enhanced\s*\./.test(ct.slice(ct.indexOf("_generateImage"), ct.indexOf("_generateImage") + 8000));
  const readsSecEnh = ct.includes("security.enhancements");
  check(
    "image key chain reads config.enhanced.*",
    readsEnhanced,
    "_generateImage key chain no longer reads config.enhanced.* — check key-chain construction"
  );
  check(
    "image key chain reads security.enhancements.* (Capabilities tab)",
    readsSecEnh,
    "Capabilities-tab keys (config.security.enhancements.*) invisible to image chain — this blinded fal from China on 9/5"
  );

  // (d) Attempt loop must honor entry.modelOverride
  const loopStart = ct.indexOf("keyChain");
  const loopSlice = loopStart >= 0 ? ct.slice(loopStart, loopStart + 12000) : "";
  check(
    "attempt loop honors entry.modelOverride",
    /entry\.modelOverride|attempt\.modelOverride|\bmodelOverride\b/.test(loopSlice),
    "key chain builds modelOverride but the attempt loop ignores it — provider gets wrong model name"
  );

  // (a) Default image model must not be a phantom
  const mainJs = fs.readFileSync(path.join(SRC, "main.js"), "utf8");
  check(
    "main.js has no phantom gpt-image-2 default",
    !mainJs.includes("gpt-image-2"),
    "main.js still references phantom model gpt-image-2"
  );

  // Startup health probe: image tool must never load with an empty key chain
  // and phantom default silently — flag as warning (runtime concern).
  const hasProbe = /imageGen.*health|health.*imageGen|imgGen.*probe|probe.*imgGen/i.test(ct + mainJs);
  if (!hasProbe) {
    warn("image-gen startup probe", "no startup health probe for imageGen key chain — consider logging chain size at boot");
  }
}

// ─── MAIN ──────────────────────────────────────────────
const quick = process.argv.includes("--quick");

console.log("╔══════════════════════════════════════════════╗");
console.log("║  YOY Auto-Audit — Post-Commit Verification  ║");
console.log("╚══════════════════════════════════════════════╝");
console.log(`Mode: ${quick ? "QUICK" : "FULL"}`);

auditRegistry();
auditSyntax(quick);
auditRouter();
auditPipeline();
auditCapabilityTab();
auditFailureHandling();
auditImageGenWiring();

console.log("\n════════════════════════════════════════════════");
console.log(`✅ Passed: ${passed}`);
console.log(`❌ Failed: ${failed}`);
console.log(`⚠️  Warnings: ${warnings}`);
if (failures.length > 0) {
  console.log("\nFailures:");
  failures.forEach(f => console.log(`  ${f}`));
}
console.log("════════════════════════════════════════════════");
process.exit(failed > 0 ? 1 : 0);
