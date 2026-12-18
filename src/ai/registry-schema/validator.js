// registry-schema/validator.js
// Registry v1 validator family — split verbatim out of src/ai/registry-schema.js
// by AME Lane 3 (ai+memory), cycle C630. Band = pre-cut lines 400-597
// (sha256 cd96c7f2025a613fd051854b46c4f6016f11b171fcea4eee1f89f40797d32cbc).
// The 17 module-scope values the band referenced are explicit injected
// dependencies (see __inject at the foot) — the family never closes over the
// host module's locals. Pure validation logic: no I/O, no endpoint hostnames.
//
// 2026-11-17 (debt row 7.5, COMPLEXITY BATCH 1 retry): the 260-point
// validateRegistry monolith was decomposed into ./validator-sections.js
// (validateModels/Feeds/Vision/Pricing/Visibility, each well under the
// cognitive-complexity ceiling). This file is now the thin orchestrator:
// registry head checks + shared stats/error collectors + provider walk
// delegated to validateModels. Error/warning ORDER is byte-identical to the
// monolith (registry-updater-gate.test.js pins errors.slice(0, 3)).

const sections = require("./validator-sections");

let SCHEMA_VERSION;
let isNonEmptyString;

function validateRegistry(registry, opts) {
  const options = Object.assign({ maxFutureDays: 7 }, opts || {});
  const errors = [];
  const warnings = [];
  const stats = {
    providers: 0,
    models: 0,
    visible: 0,
    hidden: 0,
    byCategory: {},
    missingEmoji: 0,
    missingPricing: 0,
    missingSource: 0,
    staleVerified: 0,
    schemaVersion: null,
  };
  const err = (path, msg) => errors.push({ path, msg });
  const warn = (path, msg) => warnings.push({ path, msg });

  if (!registry || typeof registry !== "object") {
    err("$", "registry is not an object");
    return { valid: false, errors, warnings, stats };
  }
  if (!registry._meta || typeof registry._meta !== "object") err("_meta", "missing _meta");
  else {
    if (!isNonEmptyString(registry._meta.version)) err("_meta.version", "missing version string");
    stats.schemaVersion = registry._meta.schemaVersion === undefined ? null : registry._meta.schemaVersion;
    if (registry._meta.schemaVersion === undefined) {
      err("_meta.schemaVersion", "missing schemaVersion - registry must declare the locked schema version");
    } else if (registry._meta.schemaVersion !== SCHEMA_VERSION) {
      err("_meta.schemaVersion", "expected " + SCHEMA_VERSION + ", got " + registry._meta.schemaVersion);
    }
  }
  const providers = registry.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    err("providers", "missing providers object");
    return { valid: false, errors, warnings, stats };
  }

  const futureLimit = new Date(Date.now() + options.maxFutureDays * 864e5).toISOString().slice(0, 10);

  for (const [pid, prov] of Object.entries(providers)) {
    sections.validateModels(pid, prov, { err, warn, stats, futureLimit });
  }

  return { valid: errors.length === 0, errors, warnings, stats };
}

function __inject(deps) {
  SCHEMA_VERSION = deps.SCHEMA_VERSION;
  isNonEmptyString = deps.isNonEmptyString;
  sections.__inject(deps);
}

module.exports = {
  __inject,
  validateRegistry,
};
