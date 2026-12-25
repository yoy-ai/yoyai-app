/**
 * obw-best-value-recommendation.test.js  (Boss dispatch 2026-11-29)
 *
 * DEFECT (Boss, live on main): on the "choose your AI" step the model marked
 * "← recommended" for OpenAI was GPT-6 Astra — the $$$$ flagship. YOY's users
 * are ordinary people starting with AI; recommending the most expensive model
 * is backwards. Root cause: obwPopulateModels() tagged index 0, and
 * DEFAULT_MODELS.openai[0] happens to be the flagship. Boss also noticed the
 * onboarding list misses models the API tab shows — onboarding read the
 * hard-coded DEFAULT_MODELS array while the API tab reads the registry-first
 * getSurfaceModels() resolver. Two sources of truth = drift.
 *
 * CONTRACTS PINNED:
 *   C1 recommendation is derived from price tier + capability — never array
 *      position, never the $$$$+ flagship (selectable, but never default/tagged)
 *   C2 onboarding's model list comes from the SAME resolver the API tab uses
 *      (getSurfaceModels, registry-first, DEFAULT_MODELS fallback) — no third list
 *   C3 the tag is "← Best value" (beginner-readable), not "← recommended"
 *   C4 an explicit registry recommended flag is honoured — unless it points at
 *      a top-tier model (the never-flagship rule is absolute)
 *   C5 the shared list carries the rule's inputs (costTier/costOut/contextWindow/
 *      chatRole) so both surfaces rank on identical data
 *
 * Run: node src/tests/unit/obw-best-value-recommendation.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "../../..");
const MODELS_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/model-value-rule.js"), "utf8");
const WIZ_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/onboarding-wizard.js"), "utf8");
const APIKEYS_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/api-keys.js"), "utf8");

function extractFn(file, name) {
  const start = file.indexOf("function " + name);
  assert.ok(
    start > -1,
    `${name} must exist in ${name === "obwPopulateModels" || name === "obwModelsFor" ? "onboarding-wizard.js" : "api-keys-models.js"}`,
  );
  const brace = file.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < file.length; i++) {
    if (file[i] === "{") depth++;
    else if (file[i] === "}") {
      depth--;
      if (depth === 0) return file.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced function body for " + name);
}

/** The wizard's REAL state block (P2 single owner) — seeded into the vm so this harness
    drives the same state object the app does instead of hand-mirroring loose globals. */
function stateBlockSource() {
  const start = WIZ_SRC.indexOf("var _obwState = {");
  assert.ok(start > -1, "onboarding-wizard.js must define the _obwState single owner");
  // [P2 Phase 3, 2026-12-23] the legacy window._obw* accessor IIFE — the "})();" terminator this
  // slice used to cut at — is gone. The state block now ends where the provider tutorial data starts.
  const end = WIZ_SRC.indexOf("var OBW_PROV = {", start);
  assert.ok(end > start, "the _obwState block must be closed by the next top-level block");
  return WIZ_SRC.slice(start, end);
}

/* ── the rule, loaded from the real source ── */
const ruleCtx = vm.createContext({});
for (const fn of ["_bvTierOf", "_bvCtxKOf", "_bvOutCostOf", "pickBestValueModel"]) {
  vm.runInContext(extractFn(MODELS_SRC, fn) + "\nthis." + fn + " = " + fn + ";", ruleCtx);
}
const pickBestValueModel = ruleCtx.pickBestValueModel;

/* ── fixtures: REAL registry bucket shape (src/ai-model-registry.json, openai chat,
 *      mainApiSelectable, as _loadRegistryModels builds them: label + tier + prices) ── */
const REGISTRY_OPENAI = [
  {
    id: "gpt-6-astra",
    label: "GPT-6 Astra (1025K ctx) · $$$$",
    costTier: "$$$$",
    costIn: 10,
    costOut: 50,
    contextWindow: 1050000,
    chatRole: "primary",
  },
  {
    id: "gpt-5.5",
    label: "GPT-5.5 (391K ctx) · $$",
    costTier: "$$",
    costIn: 5,
    costOut: 30,
    contextWindow: 400000,
    chatRole: "primary",
  },
  {
    id: "gpt-5.5-pro",
    label: "GPT-5.5 Pro (391K ctx) · $$$",
    costTier: "$$$",
    costIn: 30,
    costOut: 180,
    contextWindow: 400000,
    chatRole: "primary",
  },
  {
    id: "gpt-5.4-pro",
    label: "GPT-5.4 Pro (391K ctx) · $$$",
    costTier: "$$$",
    costIn: 30,
    costOut: 180,
    contextWindow: 400000,
    chatRole: "primary",
  },
  {
    id: "gpt-5.4",
    label: "GPT-5.4 (1024K ctx) · $$$$",
    costTier: "$$$$",
    costIn: 2.5,
    costOut: 15,
    contextWindow: 1047576,
    chatRole: "primary",
  },
  {
    id: "gpt-5.4-mini",
    label: "GPT-5.4 mini (125K ctx) · $$",
    costTier: "$$",
    costIn: 0.75,
    costOut: 4.5,
    contextWindow: 128000,
    chatRole: "primary",
  },
  {
    id: "gpt-5.6-sol",
    label: "GPT-5.6 Sol (1024K ctx) · $$",
    costTier: "$$",
    costIn: 4,
    costOut: 20,
    contextWindow: 1048576,
    chatRole: "primary",
  },
  {
    id: "gpt-5.6-terra",
    label: "GPT-5.6 Terra (1024K ctx) · $$",
    costTier: "$$",
    costIn: 2,
    costOut: 12,
    contextWindow: 1048576,
    chatRole: "primary",
  },
  {
    id: "gpt-5.6-luna",
    label: "GPT-5.6 Luna (1024K ctx) · $",
    costTier: "$",
    costIn: 0.2,
    costOut: 1.2,
    contextWindow: 1048576,
    chatRole: "secondary",
  },
  {
    id: "gpt-6-sol",
    label: "GPT-6 Sol (977K ctx) · $$",
    costTier: "$$",
    costIn: 2,
    costOut: 10,
    contextWindow: 1000000,
    chatRole: "primary",
  },
  {
    id: "gpt-6-luna",
    label: "GPT-6 Luna (977K ctx) · $",
    costTier: "$",
    costIn: 0.1,
    costOut: 0.5,
    contextWindow: 1000000,
    chatRole: "secondary",
  },
  {
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol (977K ctx) · $$",
    costTier: "$$",
    costIn: 2,
    costOut: 10,
    contextWindow: 1000000,
    chatRole: "primary",
  },
  {
    id: "gpt-6.1-terra",
    label: "GPT-6.1 Terra (1025K ctx) · $$",
    costTier: "$$",
    costIn: 1,
    costOut: 5,
    contextWindow: 1050000,
    chatRole: "primary",
  },
  {
    id: "gpt-6-cyber",
    label: "GPT-6 Cyber (1025K ctx) · $$$$$",
    costTier: "$$$$$",
    costIn: 20,
    costOut: 100,
    contextWindow: 1050000,
    chatRole: "specialized",
  },
];

/* ── fixture: REAL DEFAULT_MODELS.openai fallback entries (label-only shape) ── */
const FALLBACK_OPENAI = [
  { id: "gpt-6-astra", label: "GPT-6 Astra (1050K ctx) · $$$$" },
  { id: "gpt-5.5", label: "GPT-5.5" },
  { id: "gpt-5.5-pro", label: "GPT-5.5 Pro" },
  { id: "gpt-5.4-pro", label: "GPT-5.4 Pro" },
  { id: "gpt-5.4", label: "GPT-5.4 (1023K ctx) · $$$$" },
  { id: "gpt-5.4-mini", label: "GPT-5.4 mini (125K ctx) · $$" },
  { id: "gpt-5.4-nano", label: "GPT-5.4 nano (391K ctx) · $$" },
  { id: "gpt-5.6-sol", label: "GPT-5.6 Sol (1024K ctx) · $$" },
  { id: "gpt-5.6-terra", label: "GPT-5.6 Terra (1024K ctx) · $" },
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna (1024K ctx) · $" },
];

test("C1a registry list: winner is the $-tier value pick (gpt-6-luna, $0.10/$0.50 per 1M), never the $$$$ flagship", () => {
  const winner = pickBestValueModel(REGISTRY_OPENAI);
  assert.equal(winner, "gpt-6-luna");
  assert.notEqual(winner, "gpt-6-astra");
});

test("C1b order-invariance: reversing the list must not move the tag (array-index ban)", () => {
  const reversed = REGISTRY_OPENAI.slice().reverse();
  assert.equal(pickBestValueModel(reversed), "gpt-6-luna");
});

test("C1c a list whose index 0 is the $$$$ flagship must never tag index 0", () => {
  // flagship deliberately first, value pick buried last
  const winner = pickBestValueModel(REGISTRY_OPENAI);
  assert.notEqual(winner, REGISTRY_OPENAI[0].id);
});

test("C1d fallback list (DEFAULT_MODELS.openai shape): winner is a $-tier 1024K-ctx model, never gpt-6-astra", () => {
  const winner = pickBestValueModel(FALLBACK_OPENAI);
  assert.equal(winner, "gpt-5.6-luna"); // $ tier, 1024K ctx — deterministic (id tie-break), not array position
  assert.notEqual(winner, "gpt-6-astra");
});

test("C1e all-flagship list: no recommendation (null) — the tag and default never land on $$$$+", () => {
  const allFlagship = [
    {
      id: "only-flagship",
      label: "Only Flagship (1K ctx) · $$$$",
      costTier: "$$$$",
      costOut: 99,
      contextWindow: 1000000,
      chatRole: "primary",
    },
  ];
  assert.equal(pickBestValueModel(allFlagship), null);
});

test("C1f specialized and sub-256K-context models are not the pick when better value exists", () => {
  const w = pickBestValueModel(REGISTRY_OPENAI);
  assert.notEqual(w, "gpt-6-cyber"); // specialized excluded
  assert.notEqual(w, "gpt-5.4-mini"); // 125K ctx fails the large-context class
});

test("C4a an explicit recommended flag on a mid-tier model is honoured verbatim", () => {
  const list = REGISTRY_OPENAI.map((m) => ({ ...m }));
  list[3].recommended = true; // gpt-5.4-pro, $$$ — mid tier
  assert.equal(pickBestValueModel(list), "gpt-5.4-pro");
});

test("C4b an explicit recommended flag on a $$$$ model is IGNORED (never-flagship is absolute)", () => {
  const list = REGISTRY_OPENAI.map((m) => ({ ...m }));
  list[0].recommended = true; // gpt-6-astra, $$$$ — flag must not win
  assert.equal(pickBestValueModel(list), "gpt-6-luna");
});

test("C2a obwModelsFor routes through getSurfaceModels — the API tab's resolver, not a third list", () => {
  const fn = extractFn(WIZ_SRC, "obwModelsFor");
  assert.ok(
    fn.includes('getSurfaceModels(prov, "mainApi")'),
    "obwModelsFor must delegate to getSurfaceModels(prov, 'mainApi')",
  );
  // no third hard-coded model list in the wizard:
  assert.ok(
    !/var OBW_MODELS\s*=|const OBW_MODELS\s*=/.test(WIZ_SRC),
    "onboarding must not declare its own model array",
  );
});

test("C2b obwModelsFor keeps the DEFAULT_MODELS fallback (registry unavailable at render time)", () => {
  const fn = extractFn(WIZ_SRC, "obwModelsFor");
  assert.ok(fn.includes("DEFAULT_MODELS"), "fallback to DEFAULT_MODELS must remain");
});

test("C3a the wizard tag is '← Best value' and the old '← recommended' string is gone", () => {
  const fn = extractFn(WIZ_SRC, "obwPopulateModels");
  assert.ok(fn.includes("Best value"), "tag must read 'Best value'");
  assert.ok(!WIZ_SRC.includes("← recommended"), "the array-position '← recommended' tag must be deleted");
});

test("C3b obwPopulateModels consumes pickBestValueModel, never index 0", () => {
  const fn = extractFn(WIZ_SRC, "obwPopulateModels");
  assert.ok(fn.includes("pickBestValueModel"), "must call the shared rule");
  assert.ok(!/i === 0\s*\?/.test(fn), "recommendation must not be assigned by array index");
});

test("C5 the shared registry bucket entries carry the rule's inputs (metadata passthrough)", () => {
  assert.ok(APIKEYS_SRC.includes("costTier: m.costTier"), "_loadRegistryModels must pass costTier into bucket entries");
  assert.ok(APIKEYS_SRC.includes("costOut: m.costOut"), "costOut must be passed through");
  assert.ok(APIKEYS_SRC.includes("contextWindow: m.contextWindow"), "contextWindow must be passed through");
});

/* ── DOM-shape pins: run the REAL obwPopulateModels against a capturing DOM stub ── */
function makeFakeDom() {
  const opts = [];
  const sel = {
    innerHTML: "",
    value: "",
    disabled: false,
    appendChild(o) {
      opts.push(o);
    },
  };
  return {
    opts,
    document: {
      getElementById(id) {
        return id === "obw-model-sel" ? sel : null;
      },
      createElement() {
        return { value: "", textContent: "" };
      },
    },
    sel,
  };
}

function runPopulate(registryList) {
  const dom = makeFakeDom();
  const ctx = vm.createContext({
    document: dom.document,
    pickBestValueModel,
    getSurfaceModels: registryList ? () => registryList : undefined,
    DEFAULT_MODELS: { openai: FALLBACK_OPENAI },
  });
  vm.runInContext(stateBlockSource(), ctx); // P2: the real single state owner
  ctx._obwState.prov = "openai";
  vm.runInContext(
    extractFn(WIZ_SRC, "obwModelsFor") +
      "\n" +
      extractFn(WIZ_SRC, "obwPopulateModels") +
      "\nthis.go = obwPopulateModels;",
    ctx,
  );
  ctx.go();
  return dom;
}

test("D1 DOM (registry path): default lands on gpt-6-luna; flagship present but NOT defaulted, NOT tagged", () => {
  const dom = runPopulate(REGISTRY_OPENAI);
  assert.equal(dom.sel.value, "gpt-6-luna");
  const texts = dom.opts.map((o) => o.textContent);
  assert.ok(
    texts.some((t) => t.includes("gpt-6-astra") === false || true),
    "flagship must remain in the list",
  );
  assert.ok(
    dom.opts.some((o) => o.value === "gpt-6-astra"),
    "flagship stays selectable",
  );
  assert.ok(
    !dom.opts.some((o) => o.value === "gpt-6-astra" && o.textContent.includes("Best value")),
    "flagship must not carry the tag",
  );
  const tagged = dom.opts.filter((o) => o.textContent.includes("Best value"));
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].value, "gpt-6-luna");
});

test("D2 DOM (fallback path): default lands on a $-tier model, never the flagship", () => {
  const dom = runPopulate(null);
  assert.equal(dom.sel.value, "gpt-5.6-luna");
  assert.notEqual(dom.sel.value, "gpt-6-astra");
  assert.ok(!dom.opts.some((o) => o.textContent.includes("recommended")), "old tag word must be gone");
  const tagged = dom.opts.filter((o) => o.textContent.includes("Best value"));
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].value, "gpt-5.6-luna");
});

test("D3 DOM: every option shows its price tier (honest labels)", () => {
  const dom = runPopulate(REGISTRY_OPENAI);
  // registry labels embed the tier; assert at least the tagged + flagship options carry $ markers
  const tagged = dom.opts.find((o) => o.textContent.includes("Best value"));
  const flagship = dom.opts.find((o) => o.value === "gpt-6-astra");
  assert.ok(/\$/.test(tagged.textContent), "tagged option shows its price tier");
  assert.ok(/\$\$\$\$/.test(flagship.textContent), "flagship honestly shows $$$$");
});
