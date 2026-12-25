/**
 * obw-best-value-gap-pins.test.js — gap-closure pins vs #4795's
 * obw-best-value-recommendation.test.js (381L, merged @95192c263).
 *
 * PROVENANCE (Charles gate-verdict 21:05, 2026-11-29): #4798 (this agent's
 * parallel variant @932d62ab8) was closed as "already shipped". Case-name
 * diff of the two suites found REAL coverage gaps that the merged 381-line
 * suite does NOT pin — this file adds ONLY those gap cases:
 *
 *   G1  live-discovered models reach onboarding — BEHAVIOUR pin (main has
 *       only the C2a wiring-text pin; the drift Boss saw is never exercised)
 *   G2  the tier parser reads "1M ctx" labels + an all-DEFAULT_MODELS
 *       provider sweep: pick exists iff a qualifying candidate exists, and
 *       is never $$$$+ (deepseek/deepseek-cn return null on main today)
 *   G3  all-flagship list: obwPopulateModels must NEVER default the flagship
 *       via the list[0] fallback (main's C1e stops at the rule layer)
 *
 * Run: node src/tests/unit/obw-best-value-gap-pins.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "../../..");
const MODELS_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/model-value-rule.js"), "utf8");
const AKM_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/api-keys-models.js"), "utf8");
const WIZ_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/onboarding-wizard.js"), "utf8");

function extractFn(src, name) {
  const start = src.indexOf("function " + name);
  assert.ok(start > -1, name + " must exist");
  const brace = src.indexOf("{", start);
  let depth = 0;
  for (let i = brace; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced body for " + name);
}

/* ── the real rule, loaded from source ── */
const ruleCtx = vm.createContext({});
for (const fn of ["_bvTierOf", "_bvCtxKOf", "_bvOutCostOf", "pickBestValueModel"]) {
  vm.runInContext(extractFn(MODELS_SRC, fn) + "\nthis." + fn + " = " + fn + ";", ruleCtx);
}
const pickBestValueModel = ruleCtx.pickBestValueModel;
const tierOf = ruleCtx._bvTierOf;
const ctxKOf = ruleCtx._bvCtxKOf;

/* ── real AKM resolver chain (resolveProviderKey → getDiscoveredBucket → getSurfaceModels) ── */
function buildAkmCtx(discovered) {
  const ctx = vm.createContext({
    document: {
      getElementById() {
        return null;
      },
      createElement() {
        return { value: "", textContent: "" };
      },
    },
    discoveredModelCache: discovered || {},
    SURFACE_FALLBACK_MODELS: {},
    SKILL_PROVIDER_MODELS: {},
  });
  vm.runInContext(AKM_SRC + "\nthis.DEFAULT_MODELS = DEFAULT_MODELS;", ctx);
  return ctx;
}

/* ── G1: discovered parity, exercised end-to-end (main pins only the wiring text) ── */
test("G1 live-discovered models reach onboarding via obwModelsFor — same list as the API tab", () => {
  const extra = {
    openai: {
      buckets: {
        mainApi: [
          { id: "gpt-6-astra", label: "GPT-6 Astra (1050K ctx) · $$$$", costTier: "$$$$", contextWindow: 1050000 },
          { id: "gpt-5.6-terra", label: "GPT-5.6 Terra (1024K ctx) · $$", costTier: "$$", contextWindow: 1048576 },
          { id: "gpt-5.6-luna", label: "GPT-5.6 Luna (1024K ctx) · $", costTier: "$", contextWindow: 1048576 },
          {
            id: "gpt-5.6-freshly-discovered",
            label: "GPT-5.6 Freshly Discovered (128K ctx) · $$",
            costTier: "$$",
            contextWindow: 131072,
          },
        ],
      },
    },
  };
  const ctx = buildAkmCtx(extra);
  vm.runInContext(extractFn(WIZ_SRC, "obwModelsFor") + "\nthis.obwModelsFor = obwModelsFor;", ctx);
  const obwIds = vm.runInContext('obwModelsFor("openai").map(function(m){return m.id;})', ctx);
  assert.ok(
    obwIds.includes("gpt-5.6-freshly-discovered"),
    "a live-discovered model must reach the onboarding list (the drift Boss saw)",
  );
  const tabIds = vm.runInContext('getSurfaceModels("openai", "mainApi").map(function(m){return m.id;})', ctx);
  assert.deepEqual(obwIds, tabIds, "onboarding list must equal the API tab list, discovered models included");
});

/* ── G2: label parser + all-provider sweep ── */
test("G2a the ctx parser reads '1M ctx' labels as large context (deepseek class)", () => {
  const k = ctxKOf({ label: "DeepSeek V4 Pro 0813 (1M ctx) · $ · official" });
  assert.ok(k >= 256, "'1M ctx' must parse to >= 256K tokens, got " + k);
});

test("G2b every DEFAULT_MODELS provider: pick exists iff a qualifying candidate exists, never $$$$+", () => {
  const ctx = buildAkmCtx({});
  const keys = vm.runInContext("Object.keys(DEFAULT_MODELS)", ctx);
  const DM = ctx.DEFAULT_MODELS;
  for (const k of keys) {
    const models = DM[k];
    const hasQualifying = models.some(
      (m) => m && m.id && tierOf(m) < 4 && ctxKOf(m) >= 256 && m.chatRole !== "specialized",
    );
    const pickId = pickBestValueModel(models);
    if (hasQualifying) {
      assert.ok(pickId, k + ": a qualifying candidate exists but the rule returned null");
      const pm = models.find((m) => m.id === pickId);
      assert.ok(tierOf(pm) < 4, k + ": pick must never be a $$$$+ flagship");
    } else if (pickId !== null) {
      const pm = models.find((m) => m.id === pickId);
      assert.ok(tierOf(pm) < 4, k + ": even a fallback pick must never be a $$$$+ flagship");
    }
  }
});

/* ── G3: the DOM layer must not resurrect the flagship via the list[0] fallback ── */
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

function runPopulate(list) {
  const opts = [];
  const sel = {
    innerHTML: "",
    value: "",
    disabled: false,
    appendChild(o) {
      opts.push(o);
    },
  };
  const document = {
    getElementById(id) {
      return id === "obw-model-sel" ? sel : null;
    },
    createElement() {
      return { value: "", textContent: "" };
    },
  };
  const ctx = vm.createContext({
    document,
    pickBestValueModel,
    getSurfaceModels: () => list,
    DEFAULT_MODELS: { openai: list },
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
  return { opts, sel };
}

test("G3 all-flagship list: populate never defaults the flagship — Automatic sentinel, no tag", () => {
  const allFlagship = [
    {
      id: "only-astra",
      label: "GPT-6 Astra (1050K ctx) · $$$$",
      costTier: "$$$$",
      costIn: 10,
      costOut: 50,
      contextWindow: 1050000,
      chatRole: "primary",
    },
    {
      id: "only-sol",
      label: "GPT-6 Sol (400K ctx) · $$$$",
      costTier: "$$$$",
      costIn: 12,
      costOut: 60,
      contextWindow: 400000,
      chatRole: "primary",
    },
  ];
  const { sel, opts } = runPopulate(allFlagship);
  assert.notEqual(sel.value, "only-astra", "flagship must never become the default via the list[0] fallback");
  assert.notEqual(sel.value, "only-sol", "no $$$$+ model may be preselected when no value pick exists");
  assert.equal(sel.value, "", "with no Best value pick the default must be the Automatic sentinel");
  assert.ok(opts.length > 0 && opts[0].value === "", "first option is the Automatic sentinel");
  assert.ok(!opts.some((o) => o.textContent.includes("Best value")), "no Best value tag on an all-flagship list");
  assert.ok(
    opts.some((o) => o.value === "only-astra"),
    "flagship stays selectable",
  );
});
