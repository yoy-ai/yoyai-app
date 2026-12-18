/**
 * obw-best-value-provider-universal.test.js  (NEW PR — Charles ruling 2026-11-29)
 *
 * WHY THIS FILE EXISTS: #4795 shipped the shared best-value rule
 * (model-value-rule.js) with a 381-line test — but every case iterates
 * openai fixtures only. The provider-universal contract (the rule must hold
 * for EVERY DEFAULT_MODELS provider, not just openai) was pinned by nothing.
 * This file closes exactly that gap — three pins, per the ruling:
 *
 *   G1 never-flagship, provider-universal: for EVERY provider in the real
 *      DEFAULT_MODELS map, pickBestValueModel returns null or a model whose
 *      price tier is < $$$$ — the flagship stays selectable, never the pick.
 *   G2 flagship-at-index-0: for every provider whose DEFAULT_MODELS list
 *      HAPPENS to start with the $$$$ flagship (openai and anthropic do
 *      today — the exact shape of the original defect), the pick is NOT
 *      that flagship. Array order must never leak in.
 *   G3 order-invariance: seeded shuffles of every provider list must not
 *      change the pick. Array order is never an input.
 *
 *   Plus a mutation canary (G4): emulating the ORIGINAL defect —
 *   "recommended = index 0" — must trip the G1/G2 contract. Pins that
 *   cannot fail are decoration; this one proves these can.
 *
 * Scope note (tests-only, per ruling): providers with no qualifying model
 * (null pick) are contract #4 as-is — "no qualifying model → NO
 * recommendation". Some nulls come from label-only ctx shapes the rule's
 * "K ctx" regex does not parse (e.g. "1M ctx"). Changing that behaviour is a
 * rule PR, not this one.
 *
 * Run: node src/tests/unit/obw-best-value-provider-universal.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const REPO = path.resolve(__dirname, "../../..");
const RULE_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/model-value-rule.js"), "utf8");
const AKM_SRC = fs.readFileSync(path.join(REPO, "src/renderer/js/api-keys-models.js"), "utf8");

function extractFn(file, name) {
  const start = file.indexOf("function " + name);
  assert.ok(start > -1, name + " must exist in model-value-rule.js");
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

/* ── the rule, loaded from the real source (same loader as the #4795 test) ── */
const ruleCtx = vm.createContext({});
for (const fn of ["_bvTierOf", "_bvCtxKOf", "_bvOutCostOf", "pickBestValueModel"]) {
  vm.runInContext(extractFn(RULE_SRC, fn) + "\nthis." + fn + " = " + fn + ";", ruleCtx);
}
const pickBestValueModel = ruleCtx.pickBestValueModel;
const tierOf = ruleCtx._bvTierOf;

/* ── the REAL DEFAULT_MODELS map, extracted from the real source (NOT fixtures) ── */
function extractDefaultModels(file) {
  const anchor = file.indexOf("const DEFAULT_MODELS = {");
  assert.ok(anchor > -1, "DEFAULT_MODELS must exist in api-keys-models.js");
  const brace = file.indexOf("{", anchor);
  let depth = 0;
  let end = -1;
  for (let i = brace; i < file.length; i++) {
    if (file[i] === "{") depth++;
    else if (file[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  assert.ok(end > -1, "unbalanced DEFAULT_MODELS literal");
  const ctx = vm.createContext({});
  vm.runInContext(file.slice(anchor, end + 1) + "\nthis.D = DEFAULT_MODELS;", ctx);
  return ctx.D;
}
const DEFAULT_MODELS = extractDefaultModels(AKM_SRC);

/* ── provider universe: every DEFAULT_MODELS key with a non-empty array ── */
const PROVIDERS = Object.keys(DEFAULT_MODELS).filter(
  (p) => Array.isArray(DEFAULT_MODELS[p]) && DEFAULT_MODELS[p].length > 0,
);
assert.ok(PROVIDERS.length >= 30, "expected the full provider map, got " + PROVIDERS.length + " keys");

const FLAGSHIP = 4; // $$$$ and above — must never be the pick

/* deterministic seeded shuffle (mulberry32) — G3 uses fixed seeds so the pin is reproducible */
function seededShuffle(list, seed) {
  const a = list.slice();
  let t = seed;
  function rnd() {
    t += 0x6d2b79f5;
    let r = t;
    r = Math.imul(r ^ (r >>> 15), r | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  }
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

function entryOf(list, id) {
  return list.find((m) => m && m.id === id) || null;
}

/* ──────────────────────────────────────────────────────────────────────── */

test("G1 never-flagship is provider-universal: every real DEFAULT_MODELS provider picks null or a sub-$$$$ model", () => {
  let live = 0;
  let nulls = 0;
  for (const p of PROVIDERS) {
    const list = DEFAULT_MODELS[p];
    const pick = pickBestValueModel(list);
    if (pick === null) {
      nulls++;
      continue;
    }
    live++;
    const e = entryOf(list, pick);
    assert.ok(e, p + ": picked id " + pick + " must exist in its own list");
    const t = tierOf(e);
    assert.ok(
      t < FLAGSHIP,
      p + ": pick " + pick + " is tier " + t + " (>= $$$$) — the flagship must never be the recommendation",
    );
  }
  // The pin is only meaningful if it actually iterates a live universe:
  assert.ok(live >= 15, "expected at least 15 providers with a live pick, got " + live);
  assert.ok(nulls >= 1, "contract #4 (no qualifying model → null) should occur in the real map");
});

test("G2 flagship-at-index-0: when the list HAPPENS to start with the $$$$ flagship, the pick is not it", () => {
  // Real-world anchors: the original defect shape. openai ships gpt-6-astra
  // at index 0; anthropic ships claude-fable-5-1 at index 0. If DEFAULT_MODELS
  // is ever reordered so that these stop being flagship-at-0, this assertion
  // flags the fixture drift — the pin below still iterates whatever is true.
  const flagshipAt0 = PROVIDERS.filter((p) => tierOf(DEFAULT_MODELS[p][0]) >= FLAGSHIP);
  assert.ok(
    flagshipAt0.includes("openai") && flagshipAt0.includes("anthropic"),
    "openai and anthropic should still demonstrate the flagship-at-index-0 shape (found: " +
      flagshipAt0.join(", ") +
      ")",
  );
  for (const p of flagshipAt0) {
    const list = DEFAULT_MODELS[p];
    const pick = pickBestValueModel(list);
    assert.notEqual(
      pick,
      list[0].id,
      p + ": flagship-at-0 (" + list[0].id + ") leaked in as the pick — array order must never be an input",
    );
  }
  // Synthetic permutation: same list, flagship moved to every index position.
  const openai = DEFAULT_MODELS.openai.slice();
  const flagship = openai.find((m) => tierOf(m) >= FLAGSHIP);
  if (flagship) {
    const rest = openai.filter((m) => m !== flagship);
    for (let pos = 0; pos <= rest.length; pos++) {
      const rearranged = rest.slice(0, pos).concat([flagship], rest.slice(pos));
      const pick = pickBestValueModel(rearranged);
      assert.notEqual(pick, flagship.id, "flagship at position " + pos + " became the pick");
    }
  }
});

test("G3 order-invariance: seeded shuffles never change the pick, for any provider", () => {
  for (let pi = 0; pi < PROVIDERS.length; pi++) {
    const p = PROVIDERS[pi];
    const list = DEFAULT_MODELS[p];
    const baseline = pickBestValueModel(list);
    const orders = [];
    for (let s = 1; s <= 5; s++) {
      orders.push(seededShuffle(list, 0x9e3779b9 ^ (pi * 2654435761) ^ (s * 40503)));
    }
    if (list.length >= 2) {
      // guaranteed-different order — keeps the pin non-vacuous even when every
      // seeded shuffle happens to fix a 2-entry list (seen live: minimax-cn).
      orders.push(list.slice().reverse());
    }
    let orderActuallyChanged = false;
    for (const shuffled of orders) {
      if (list.length >= 2 && shuffled.some((m, i) => m !== list[i])) orderActuallyChanged = true;
      const pick = pickBestValueModel(shuffled);
      assert.equal(
        pick,
        baseline,
        p + ": pick changed under shuffle (" + baseline + " -> " + pick + ") — array order leaked into the rule",
      );
    }
    // A no-op shuffle suite would make this pin vacuous — prove the orders were real.
    assert.ok(list.length < 2 || orderActuallyChanged, p + ": no tested order differed — pin would be vacuous");
  }
});

test("G4 mutation canary: the ORIGINAL defect rule (recommended = index 0) must trip G1/G2 — pins have teeth", () => {
  const brokenPick = (list) => (list && list[0] && list[0].id) || null;
  // G1 contract under the broken rule:
  let flagshipHits = 0;
  for (const p of PROVIDERS) {
    const broken = brokenPick(DEFAULT_MODELS[p]);
    if (broken === null) continue;
    if (tierOf(entryOf(DEFAULT_MODELS[p], broken)) >= FLAGSHIP) flagshipHits++;
  }
  assert.ok(
    flagshipHits >= 2,
    "the index-0 rule should reproduce the defect on the flagship-at-0 providers (found " +
      flagshipHits +
      " hits — pins would be toothless if 0)",
  );
  // G2 contract under the broken rule (openai, the original defect):
  const openai = DEFAULT_MODELS.openai;
  assert.equal(
    brokenPick(openai),
    openai[0].id,
    "index-0 rule must pick openai[0] — else the G2 pin cannot detect the original defect",
  );
  assert.ok(tierOf(openai[0]) >= FLAGSHIP, "openai[0] must be the $$$$ flagship for this canary to mean anything");
});
