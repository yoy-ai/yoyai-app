// W1110-A95 pin test — src/ai/model-capability-registry.js silent-catch trail
// Locks: (1) trail present at _loadFallbackRegistry catch, (2) bounded (no stringify),
//        (3) no empty catch(_) left, (4) constructor fallback shape intact, (5) normalizeProvider lock.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "ai", "model-capability-registry.js");
const src = fs.readFileSync(SRC, "utf-8");
let passed = 0,
  failed = 0;
function t(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ A95 ${name}`);
  } catch (e) {
    failed++;
    console.error(`  ✗ A95 ${name}: ${e.message}`);
  }
}

// A95-1: bounded trail present in _loadFallbackRegistry catch
t("1 trail-present", () => {
  assert.ok(
    /console\.debug\("\[ModelCapabilityRegistry\] fallback registry candidate unreadable, trying next:",\s*p,\s*_\.message\)/.test(
      src,
    ),
    "expected console.debug trail with path + error message",
  );
});

// A95-2: bounded — no JSON.stringify of the error (avoid log bloat)
t("2 bounded-no-stringify", () => {
  const m = src.match(/fallback registry candidate unreadable[\s\S]{0,160}/);
  assert.ok(m && !m[0].includes("JSON.stringify"), "trail must not stringify");
});

// A95-3: anti-regression — zero empty catch(_) left in this file
t("3 no-empty-catch", () => {
  assert.ok(!/catch\s*\(_\)\s*\{\s*\}/.test(src), "no empty catch block may remain in the registry");
});

// A95-4: behaviour — constructor yields documented fallback shape even with no registry files
t("4 constructor-shape", () => {
  const { ModelCapabilityRegistry } = require(SRC);
  const reg = new ModelCapabilityRegistry(null);
  assert.ok(
    reg.registry && typeof reg.registry.models !== "undefined" && reg.registry.providers !== undefined,
    "registry must always initialise with models/providers",
  );
  assert.strictEqual(typeof reg.getChatModels, "function");
});

// A95-5: behaviour — normalizeProvider mapping lock (unchanged by A95)
t("5 normalize-lock", () => {
  const { normalizeProvider } = require(SRC);
  assert.strictEqual(normalizeProvider("x-ai"), "xai");
  assert.strictEqual(normalizeProvider("anthropic-claude"), "anthropic");
  assert.strictEqual(normalizeProvider("zai-coding"), "zai");
  assert.strictEqual(normalizeProvider("OpenAI"), "openai");
});

console.log(`\nA95 pin: ${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
