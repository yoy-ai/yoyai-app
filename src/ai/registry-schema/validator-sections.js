// registry-schema/validator-sections.js
// Per-section registry v1 validators — extracted from the validateRegistry
// monolith in ./validator.js (260 cognitive-complexity points) by debt row 7.5
// (COMPLEXITY BATCH 1 retry, beat 1117-1211).
//
// ORDER IS LOAD-BEARING: the model loop calls validateFeeds -> validateVision
// -> validatePricing -> (visible?) validateVisibility, which is byte-identical
// to the monolith's statement order. registry-updater-gate.test.js pins the
// FIRST errors via errors.slice(0, 3), so no two checks may swap position.
//
// Sections never close over the host module's locals — every vocabulary value
// arrives via __inject (same DI pattern as the C630 split that created
// validator.js). Pure validation logic: no I/O, no endpoint hostnames.
//
// `cats` is recomputed inside the sections that need it (the monolith shared
// one const across the whole model block); recomputation is pure and
// behaviour-identical.
//
// validateVision and validatePricing are thin wrappers over two sub-validators
// each (sonarjs/cognitive-complexity ceiling is 30; the raw bands measure 36
// and 38): placement -> capabilities, and riskFlags -> cost/date/source.

// ── Injected dependencies (bound once by validator.js __inject) ─────────────
let CATEGORIES;
let CHAT_ROLES;
let COST_TIERS;
let COST_UNITS;
let UI_PLACEMENT_KEYS;
let CAPABILITY_KEYS;
let RISK_FLAGS;
let TERMINAL_RISK_FLAGS;
let PROVIDER_REQUIRED;
let PROVIDER_AUTH;
let MODEL_REQUIRED;
let VISIBLE_MODEL_REQUIRED;
let isNonEmptyString;
let isHttps;
let isNumber;
let deriveEmoji;

// ctx = { err, warn, stats, futureLimit } — err/warn append into the shared
// errors/warnings arrays owned by the orchestrator, preserving global order.

// validateModels — provider envelope (required fields, https URLs, auth,
// models-object shape) then the per-model walk, delegating to the section
// validators in monolith order. Monolith band: provider head + model head.
function validateModels(pid, prov, ctx) {
  const P = "providers." + pid;
  ctx.stats.providers++;
  if (!prov || typeof prov !== "object") {
    ctx.err(P, "provider is not an object");
    return;
  }
  for (const f of PROVIDER_REQUIRED) {
    if (prov[f] === undefined || prov[f] === null || (typeof prov[f] === "string" && !prov[f].trim())) {
      ctx.err(P + "." + f, 'missing required provider field "' + f + '"');
    }
  }
  if (prov.baseUrl !== undefined && !isHttps(prov.baseUrl)) ctx.err(P + ".baseUrl", "baseUrl must be https://");
  if (prov.website !== undefined && !isHttps(prov.website)) ctx.err(P + ".website", "website must be https://");
  if (prov.docsUrl !== undefined && !isHttps(prov.docsUrl)) ctx.err(P + ".docsUrl", "docsUrl must be https://");
  if (prov.pricingUrl !== undefined && !isHttps(prov.pricingUrl))
    ctx.err(P + ".pricingUrl", "pricingUrl must be https://");
  if (prov.auth !== undefined && PROVIDER_AUTH.indexOf(prov.auth) === -1) {
    ctx.err(P + ".auth", 'auth "' + prov.auth + '" not in [' + PROVIDER_AUTH.join(", ") + "]");
  }
  if (!prov.models || typeof prov.models !== "object" || Array.isArray(prov.models)) {
    ctx.err(P + ".models", "models must be a non-empty object keyed by model id");
    return;
  }
  const ids = Object.keys(prov.models);
  if (!ids.length) ctx.err(P + ".models", "provider has zero models");

  for (const [mid, m] of Object.entries(prov.models)) {
    const M = P + ".models." + mid;
    ctx.stats.models++;
    if (!m || typeof m !== "object") {
      ctx.err(M, "model is not an object");
      continue;
    }
    for (const f of MODEL_REQUIRED) {
      if (m[f] === undefined || m[f] === null || (typeof m[f] === "string" && !m[f].trim())) {
        ctx.err(M + "." + f, 'missing required field "' + f + '"');
      }
    }
    validateFeeds(M, m, ctx);
    validateVision(M, m, ctx);
    validatePricing(M, m, ctx);
    if (m.hidden === true) {
      ctx.stats.hidden++;
    } else {
      ctx.stats.visible++;
      validateVisibility(M, m, ctx);
    }
  }
}

// validateFeeds — categories vocabulary + chatRole coherence.
// Monolith band: cats/chatRole block (before uiPlacement).
function validateFeeds(M, m, ctx) {
  const cats = Array.isArray(m.categories) ? m.categories : [];
  if (!Array.isArray(m.categories)) ctx.err(M + ".categories", "categories must be an array");
  if (!cats.length) ctx.err(M + ".categories", "categories is empty");
  for (const c of cats) {
    if (CATEGORIES.indexOf(c) === -1) ctx.err(M + ".categories", '"' + c + '" not in canonical vocabulary');
    ctx.stats.byCategory[c] = (ctx.stats.byCategory[c] || 0) + 1;
  }
  if (new Set(cats).size !== cats.length) ctx.warn(M + ".categories", "duplicate categories");
  if (m.chatRole !== undefined && CHAT_ROLES.indexOf(m.chatRole) === -1) {
    ctx.err(M + ".chatRole", '"' + m.chatRole + '" not in [' + CHAT_ROLES.join(", ") + "]");
  }
  if (cats.indexOf("chat") !== -1 && cats.indexOf("specialized") !== -1) {
    ctx.err(M + ".categories", "cannot be both chat and specialized");
  }
  if (cats.indexOf("specialized") !== -1 && m.chatRole !== "specialized") {
    ctx.warn(M + ".chatRole", 'categories has specialized but chatRole is not "specialized"');
  }
}

// validateVision — uiPlacement selection invariants + capabilities (incl. the
// visionChat -> visionSelectable pairing). Wrapper; sub-validators keep the
// monolith band order (placement, then capabilities).
function validateVision(M, m, ctx) {
  validatePlacement(M, m, ctx);
  validateCapabilities(M, m, ctx);
}

// validatePlacement — monolith band: the uiPlacement block.
function validatePlacement(M, m, ctx) {
  const cats = Array.isArray(m.categories) ? m.categories : [];
  if (!m.uiPlacement || typeof m.uiPlacement !== "object") {
    ctx.err(M + ".uiPlacement", "uiPlacement must be an object");
  } else {
    for (const k of Object.keys(m.uiPlacement)) {
      if (UI_PLACEMENT_KEYS.indexOf(k) === -1) {
        // Fay 2026-12-13: this was ctx.warn ONLY, and validateRegistry() computes
        // valid: errors.length === 0 — so the validator itself declared a drifting
        // registry publishable. The fail-closed promotion in registry-fatal-warnings.js
        // only protects the two scripts that call partitionWarnings(); every other
        // caller of the single source of truth inherited nothing. The one that matters
        // most is registry-auto-updater.js, which gates publication purely on
        // _schemaReport.valid and therefore would ship an undeclared key — the same
        // class that let the retired {capabilities:true, chat:false} pair reach 15
        // models and silently widen the model picker (api-keys-models reads
        // uiPlacement?.mainApiSelectable !== false). Mirror validateRiskFlags():
        // fail closed here so EVERY caller inherits the gate.
        // The warning is kept because registry-fatal-warnings.js matches on its msg.
        ctx.warn(M + ".uiPlacement." + k, "unknown uiPlacement key");
        ctx.err(
          M + ".uiPlacement." + k,
          'unknown uiPlacement key "' +
            k +
            '" not in the declared UI_PLACEMENT_KEYS vocabulary [' +
            UI_PLACEMENT_KEYS.join(", ") +
            "] - publish blocked",
        );
      } else if (typeof m.uiPlacement[k] !== "boolean") ctx.err(M + ".uiPlacement." + k, "must be boolean");
    }
    if (m.uiPlacement.mainApiSelectable === true && cats.indexOf("chat") === -1) {
      ctx.err(M + ".uiPlacement.mainApiSelectable", 'true but categories lacks "chat" (main API is chat-only)');
    }
    if (cats.indexOf("specialized") !== -1 && m.uiPlacement.mainApiSelectable === true) {
      ctx.err(M + ".uiPlacement.mainApiSelectable", "true but model is specialized (legacy) - must be false");
    }
    if (m.hidden === true && m.uiPlacement.mainApiSelectable === true) {
      ctx.err(M + ".uiPlacement.mainApiSelectable", "true but model is hidden - must be false");
    }
    if (m.capabilities && m.capabilities.visionChat === true && m.uiPlacement.visionSelectable !== true) {
      // Charles 2026-12-13: this was ctx.warn ONLY — the last warn-only gate left in
      // this block, and the fourth of four uiPlacement<->capabilities cross-checks.
      // Its three siblings (mainApiSelectable: 3 uses) are all ctx.err(). Because
      // validateRegistry() computes valid: errors.length === 0, and
      // registry-auto-updater.js:245 gates the weekly cloud publication on
      // _schemaReport.valid alone (it never calls partitionWarnings), a registry where
      // a model advertises vision but switches the vision surface off validated,
      // published, and was then dropped from EVERY vision surface:
      //   model-classifier.js:128              if (placement.visionSelectable) surfaces.vision.push(model)
      //   model-capability-registry.js:255     .filter(m => m.uiPlacement?.visionSelectable)
      //   renderer/js/enhanced-capabilities.js:31  return placement.visionSelectable === true
      // i.e. the user saw a vision-capable model that could not be used for vision at
      // all. Mirror validateRiskFlags()/#5165/#5166 and fail closed so every caller of
      // the single source of truth inherits the gate. The warning is kept because
      // registry-fatal-warnings.js matches on its message.
      ctx.warn(M + ".uiPlacement.visionSelectable", "capabilities.visionChat is true but visionSelectable is not");
      ctx.err(
        M + ".uiPlacement.visionSelectable",
        "capabilities.visionChat is true but visionSelectable is not - a vision-capable model " +
          "whose vision surface is off is unusable for vision (publish blocked)",
      );
    }
  }
}

// validateCapabilities — monolith band: the capabilities block.
function validateCapabilities(M, m, ctx) {
  if (m.capabilities !== undefined) {
    if (typeof m.capabilities !== "object" || Array.isArray(m.capabilities)) {
      ctx.err(M + ".capabilities", "capabilities must be an object");
    } else {
      for (const k of Object.keys(m.capabilities)) {
        if (CAPABILITY_KEYS.indexOf(k) === -1) {
          // Fay 2026-12-13: was ctx.warn ONLY. validateRegistry() computes valid: errors.length===0,
          // so the validator itself declared a drifting registry publishable, and
          // registry-auto-updater.js:245 gates the weekly cloud push on valid alone
          // (it never calls partitionWarnings). Same class fixed for riskFlags and uiPlacement.
          // The warning is kept so registry-fatal-warnings.js consumers keep working unchanged.
          ctx.warn(M + ".capabilities." + k, "unknown capability key");
          ctx.err(
            M + ".capabilities." + k,
            'unknown capability key "' + k + '" not in the declared CAPABILITY_KEYS vocabulary - publish blocked',
          );
        }
        if (typeof m.capabilities[k] !== "boolean") ctx.err(M + ".capabilities." + k, "must be boolean");
      }

      // I1/I2 (Fay 2026-12-13): a generation CATEGORY is a promise; capabilities
      // is the truth. Measured on main adecb5591: 7 visible models were offered
      // by filterModelsForCapability('imggen'|'videogen') -- which reads
      // uiPlacement ONLY (enhanced-capabilities.js:26-36) -- while every prompt
      // consumer (instruction-sections.js:278 "Image Generation: OFF",
      // self-awareness-block.js:26, capabilities-skills.js:377) read
      // capabilities.imageGeneration:false for the same model. The runtime's own
      // derivation (model-capability-registry.js:322/333) derives TRUE by id
      // pattern, so static data and runtime disagreed. validateRegistry still
      // reported 0 errors: it validated capability KEYS and boolean-ness but
      // never compared categories to capabilities. Same gap class as the
      // uiPlacement / riskFlags / capability-vocabulary gates.
      // [2026-12-13] WIDENED from `=== false` to `!== true` (Fay, follow-up to #5172).
      // The `=== false` form left the same contradiction reachable through an
      // ABSENT key, which is how most of the registry actually expressed it.
      // Measured on 79316e375: 24 image_generation and 24 video_generation
      // records did not declare the capability at all, and 33 of those were
      // VISIBLE with imageGenSelectable/videoGenSelectable:true - i.e. sitting in
      // the picker. `undefined` is falsy, so instruction-sections.js:278 printed
      // "Image Generation: OFF", self-awareness-block.js:26 dropped the tool and
      // capabilities-skills.js:377 dropped the badge, while the picker kept
      // offering the model. A category is a promise and the capability is the
      // truth, so silence cannot be the permissive case: absence is now fatal,
      // exactly like an explicit false.
      const _genRules = [
        ["image_generation", "imageGeneration"],
        ["video_generation", "videoGeneration"],
      ];
      for (const [_cat, _cap] of _genRules) {
        if (Array.isArray(m.categories) && m.categories.indexOf(_cat) !== -1 && m.capabilities[_cap] !== true) {
          ctx.err(
            M + ".capabilities." + _cap,
            'category "' +
              _cat +
              '" requires capabilities.' +
              _cap +
              "=true - declare it explicitly true or drop the category (publish blocked)",
          );
        }
      }
    }
  }
}

// validatePricing — riskFlags, cost vocabulary/numeric fields, lastVerified
// freshness window, source URL. Wrapper; sub-validators keep the monolith
// band order (riskFlags, then cost/date/source).
function validatePricing(M, m, ctx) {
  validateRiskFlags(M, m, ctx);
  validateCostFields(M, m, ctx);
}

// validateRiskFlags — monolith band: the riskFlags block, incl. the D41-F001
// terminal-hidden publish gate.
function validateRiskFlags(M, m, ctx) {
  if (m.riskFlags !== undefined) {
    if (!Array.isArray(m.riskFlags)) ctx.err(M + ".riskFlags", "must be an array");
    else {
      for (const f of m.riskFlags) {
        // Fay 2026-12-13: this was ctx.warn, and validateRegistry() computes
        // valid: errors.length === 0 — so an undeclared flag printed a warning and the
        // feed still returned PASS. Four such flags shipped that way (declared in #5158).
        // The publish gate must fail closed: a flag the schema does not name means the
        // two sides of the riskFlags contract disagree, and a gate that only warns
        // cannot stop the weekly cloud push.
        if (RISK_FLAGS.indexOf(f) === -1)
          ctx.err(
            M + ".riskFlags",
            '"' + f + '" not in the declared RISK_FLAGS vocabulary [' + RISK_FLAGS.join(", ") + "] - publish blocked",
          );
      }
      // D41-F001: a model carrying a TERMINAL risk flag must be hidden, never
      // user-selectable. The publish gate blocks a feed that tries otherwise.
      const _term = m.riskFlags.filter((f) => TERMINAL_RISK_FLAGS.indexOf(f) !== -1);
      if (_term.length && m.hidden !== true) {
        ctx.err(
          M + ".hidden",
          'model flagged "terminal" (' + _term.join(",") + ") must be hidden - never user-selectable",
        );
      }
    }
  }
}

// validateCostFields — monolith band: cost* + contextWindow + lastVerified
// + source.
function validateCostFields(M, m, ctx) {
  const cats = Array.isArray(m.categories) ? m.categories : [];
  if (m.costTier !== undefined && COST_TIERS.indexOf(m.costTier) === -1) {
    ctx.err(M + ".costTier", '"' + m.costTier + '" not in [' + COST_TIERS.join(", ") + "]");
  }
  if (m.costUnit !== undefined && COST_UNITS.indexOf(m.costUnit) === -1) {
    ctx.err(M + ".costUnit", '"' + m.costUnit + '" not in [' + COST_UNITS.join(", ") + "]");
  }
  if (m.costIn !== undefined && !isNumber(m.costIn)) ctx.err(M + ".costIn", "must be a number");
  if (m.costOut !== undefined && !isNumber(m.costOut)) ctx.err(M + ".costOut", "must be a number");
  if (m.contextWindow !== undefined && !isNumber(m.contextWindow)) ctx.err(M + ".contextWindow", "must be a number");
  if (m.maxOutput !== undefined && !isNumber(m.maxOutput)) ctx.err(M + ".maxOutput", "must be a number");
  if (cats.indexOf("chat") !== -1 && !(isNumber(m.contextWindow) && m.contextWindow > 0)) {
    ctx.err(M + ".contextWindow", "chat models must declare a positive contextWindow");
  }
  if (m.lastVerified !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(m.lastVerified)) ctx.err(M + ".lastVerified", "must be YYYY-MM-DD");
    else if (m.lastVerified > ctx.futureLimit) ctx.err(M + ".lastVerified", "date is in the future");
    else if (m.lastVerified < "2026-01-01") ctx.warn(M + ".lastVerified", "stale verification date");
  }
  if (m.source !== undefined && !isHttps(m.source)) ctx.err(M + ".source", "source must be https://");
}

// validateVisibility — visible-model required fields, derived-emoji check,
// verified-pricing requirements, missing-source/stale stats.
// Monolith band: the else-branch of the hidden/visible stats fork.
function validateVisibility(M, m, ctx) {
  for (const f of VISIBLE_MODEL_REQUIRED) {
    if (m[f] === undefined || m[f] === null) ctx.err(M + "." + f, 'missing "' + f + '" on a visible model (required)');
  }
  if (!isNonEmptyString(m.emoji)) {
    ctx.stats.missingEmoji++;
    ctx.err(M + ".emoji", "visible model needs an emoji");
  } else {
    const expected = deriveEmoji(m);
    if (m.emoji !== expected)
      ctx.warn(M + ".emoji", '"' + m.emoji + '" != derived "' + expected + '" (emoji must be derived)');
  }
  if (m.costUnit === "unknown") {
    ctx.stats.missingPricing++;
    ctx.warn(M + ".costUnit", "pricing not yet verified by official source (costUnit=unknown)");
  } else {
    if (!isNumber(m.costIn)) ctx.err(M + ".costIn", "visible model must declare numeric costIn");
    if (!isNumber(m.costOut)) ctx.err(M + ".costOut", "visible model must declare numeric costOut");
    if (m.costTier === undefined) ctx.err(M + ".costTier", "visible model with verified pricing must declare costTier");
  }
  if (!isNonEmptyString(m.source)) ctx.stats.missingSource++;
  if (!isNonEmptyString(m.lastVerified)) ctx.stats.staleVerified++;
}

function __inject(deps) {
  CATEGORIES = deps.CATEGORIES;
  CHAT_ROLES = deps.CHAT_ROLES;
  COST_TIERS = deps.COST_TIERS;
  COST_UNITS = deps.COST_UNITS;
  UI_PLACEMENT_KEYS = deps.UI_PLACEMENT_KEYS;
  CAPABILITY_KEYS = deps.CAPABILITY_KEYS;
  RISK_FLAGS = deps.RISK_FLAGS;
  TERMINAL_RISK_FLAGS = deps.TERMINAL_RISK_FLAGS;
  PROVIDER_REQUIRED = deps.PROVIDER_REQUIRED;
  PROVIDER_AUTH = deps.PROVIDER_AUTH;
  MODEL_REQUIRED = deps.MODEL_REQUIRED;
  VISIBLE_MODEL_REQUIRED = deps.VISIBLE_MODEL_REQUIRED;
  isNonEmptyString = deps.isNonEmptyString;
  isHttps = deps.isHttps;
  isNumber = deps.isNumber;
  deriveEmoji = deps.deriveEmoji;
}

module.exports = {
  __inject,
  validateModels,
  validateFeeds,
  validateVision,
  validatePricing,
  validateVisibility,
};
