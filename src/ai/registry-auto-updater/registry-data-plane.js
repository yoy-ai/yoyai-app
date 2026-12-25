"use strict";
/**
 * Registry data plane — family module of registry-auto-updater.js.
 * Extraction contract C609 (AME Lane 3): CLOUD_CHAIN source pins live in the host
 * header, asserted by registry-feed-chain.test.js; this half owns none. */
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");

function createRegistryDataPlane({ workspaceDirs, bundledRegistryPath }) {
  // Injected host config, bound to the exact identifiers the bodies below use.
  const WORKSPACE_DIRS = workspaceDirs;
  const BUNDLED_REGISTRY = bundledRegistryPath;
  // Bounded-trail owner: candidate probe misses are normal (ENOENT) — warn once.
  let statWarned = false;
  function warnStatOnce(detail) {
    if (!statWarned) {
      statWarned = true;
      console.warn("[registry] workspace candidate probe skipped: " + detail);
    }
  }

  /**
   * Fetch JSON from a URL with timeout
   */
  function fetchJSON(url, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const client = url.startsWith("https") ? https : http;
      const req = client.get(
        url,
        { timeout: timeoutMs, headers: { "User-Agent": "YOY-Registry-Updater/1.0" } },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            return fetchJSON(res.headers.location, timeoutMs).then(resolve).catch(reject);
          }
          if (res.statusCode !== 200) {
            return reject(new Error("HTTP " + res.statusCode));
          }
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
          });
          res.on("end", () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(new Error("Invalid JSON: " + e.message));
            }
          });
        },
      );
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Request timeout"));
      });
    });
  }

  // Provider metadata keys the cloud registry may backfill when the local copy
  // lacks them (single owner of the list — no other site may grow it).
  const PROVIDER_META_KEYS = [
    "label",
    "displayName",
    "description",
    "docsUrl",
    "pricingUrl",
    "baseUrl",
    "website",
    "auth",
    "endpoint",
    "dualEndpoints",
    "chinaAvailable",
    "chinaOnly",
    "region",
  ];

  // Cloud-only provider: adopt wholesale and count its models.
  function adoptCloudProvider(result, provId, cloudProv) {
    result.providers[provId] = cloudProv;
    return Object.keys(cloudProv.models || {}).length;
  }

  function backfillProviderMeta(localProv, cloudProv) {
    for (const key of PROVIDER_META_KEYS) {
      if (cloudProv[key] && !localProv[key]) {
        localProv[key] = cloudProv[key];
      }
    }
  }

  // SCHEMA v1: the cloud registry is authoritative for EVERY model field, so an
  // update can never silently drop metadata (emoji, categories, uiPlacement,
  // costUnit, lastVerified, source, advice...). Local-only keys starting with
  // "_user" are preserved so a user's private annotation is never destroyed.
  function syncModelFields(localModel, cloudModel) {
    const delta = { updatedPricing: 0, updatedContext: 0 };
    for (const key of Object.keys(cloudModel)) {
      if (key.indexOf("_user") === 0) continue;
      if (JSON.stringify(localModel[key]) !== JSON.stringify(cloudModel[key])) {
        localModel[key] = cloudModel[key];
        if (key === "costIn" || key === "costOut") delta.updatedPricing++;
        if (key === "contextWindow") delta.updatedContext++;
      }
    }
    return delta;
  }

  function mergeProviderModels(localProv, cloudProv, counts) {
    localProv.models = localProv.models || {};
    for (const modelId of Object.keys(cloudProv.models || {})) {
      const cloudModel = cloudProv.models[modelId];
      if (!localProv.models[modelId]) {
        localProv.models[modelId] = cloudModel;
        counts.addedModels++;
      } else {
        const delta = syncModelFields(localProv.models[modelId], cloudModel);
        counts.updatedPricing += delta.updatedPricing;
        counts.updatedContext += delta.updatedContext;
      }
    }
    // [2026-12-24] Prune models the cloud feed no longer lists. SCHEMA v1 makes the
    // cloud registry authoritative, so a model Alfred retires from the feed must leave
    // every installed app too — otherwise the merge is monotonic and stale entries
    // (old pricing, old capabilities) accumulate forever.
    for (const modelId of Object.keys(localProv.models)) {
      if (!cloudProv.models || !Object.prototype.hasOwnProperty.call(cloudProv.models, modelId)) {
        delete localProv.models[modelId];
        counts.removedModels = (counts.removedModels || 0) + 1;
      }
    }
  }

  /**
   * Deep merge two registry objects. Cloud wins for new models,
   * but user edits to existing models are preserved.
   * Thin orchestrator — every merge concern lives in exactly one helper.
   */
  function mergeRegistries(local, cloud) {
    const result = JSON.parse(JSON.stringify(local));
    const counts = {
      addedModels: 0,
      updatedPricing: 0,
      updatedContext: 0,
      removedModels: 0,
      removedProviders: 0,
    };

    for (const provId of Object.keys(cloud.providers || {})) {
      const cloudProv = cloud.providers[provId];
      if (!result.providers[provId]) {
        counts.addedModels += adoptCloudProvider(result, provId, cloudProv);
        continue;
      }
      const localProv = result.providers[provId];
      backfillProviderMeta(localProv, cloudProv);
      mergeProviderModels(localProv, cloudProv, counts);
    }

    // [2026-12-24] Drop providers the cloud feed no longer lists — same authority rule
    // as models (see mergeProviderModels). Guarded by the caller: a feed without a
    // providers object is rejected before merge, so an empty/broken feed cannot wipe us.
    for (const provId of Object.keys(result.providers || {})) {
      if (!cloud.providers || !Object.prototype.hasOwnProperty.call(cloud.providers, provId)) {
        delete result.providers[provId];
        counts.removedProviders++;
      }
    }

    result._meta = result._meta || {};
    result._meta.lastAutoUpdate = new Date().toISOString();
    result._meta.registryVersion = cloud._meta?.registryVersion || result._meta.registryVersion || 1;

    return {
      result: result,
      addedModels: counts.addedModels,
      updatedPricing: counts.updatedPricing,
      updatedContext: counts.updatedContext,
      removedModels: counts.removedModels,
      removedProviders: counts.removedProviders,
    };
  }

  /**
   * Load current registry from workspace or bundled fallback
   */
  function loadCurrentRegistry() {
    // Choose the newest VALID workspace copy. A newer truncated file must not
    // hide an older valid canonical/legacy copy or silently force bundled data.
    const candidates = [];
    for (const dir of WORKSPACE_DIRS) {
      const candidatePath = path.join(dir, "ai-model-registry.json");
      try {
        candidates.push({ path: candidatePath, mtimeMs: fs.statSync(candidatePath).mtimeMs });
      } catch (e) {
        warnStatOnce(candidatePath + ": " + e.message);
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const rejected = [];
    for (const candidate of candidates) {
      try {
        return JSON.parse(fs.readFileSync(candidate.path, "utf-8"));
      } catch (e) {
        rejected.push(candidate.path + ": " + e.message);
      }
    }
    if (rejected.length) console.warn("[registry] rejected workspace copies: " + rejected.join(" | "));
    try {
      return JSON.parse(fs.readFileSync(BUNDLED_REGISTRY, "utf-8"));
    } catch (e) {
      console.warn("[registry] bundled fallback unavailable: " + e.message);
      return { _meta: {}, providers: {} };
    }
  }

  /**
   * Specialist Model Sync — verifies that the registry contains models
   * for ALL specialist categories (image_generation, video_generation, etc.)
   * and reports any gaps so the SpecialistRouter can function correctly.
   */
  function deriveTrackedProviders(registry) {
    // SCHEMA v1: the scan list is DERIVED from the registry so it can never go
    // stale (the old hand-written list still referenced dall-e-4 / veo-4 / glm-4.7).
    const out = [];
    for (const [pid, prov] of Object.entries(registry?.providers || {})) {
      const models = Object.keys(prov.models || {});
      out.push({
        id: pid,
        name: prov.name || pid,
        models,
        visibleModels: models.filter((m) => prov.models[m] && prov.models[m].hidden !== true),
      });
    }
    return out;
  }

  function verifySpecialistModels(registry) {
    const REQUIRED_CATEGORIES = ["image_generation", "video_generation", "music_generation", "tts", "stt"];

    // Specialist sub-services (derived from video_generation + image_generation)
    const SPECIALIST_SUBSERVICES = ["image_to_video", "video_editing"];
    const REQUIRED_CAPABILITIES = [
      "visionChat",
      "imageGeneration",
      "textToVideo",
      "textToMusic",
      "textToSpeech",
      "speechToText",
      "imageToVideo",
      "imageToImage",
      "videoToVideo",
    ];
    // FIX 2026-09-12: registry uses providers.{id}.models DICT format (since v5.7).
    // Old array-only reader always saw 0 models -> weekly report showed false gaps.
    const models = [];
    if (Array.isArray(registry?.models)) {
      for (const m of registry.models) if (m && typeof m === "object") models.push(m);
    }
    for (const p of Object.values(registry?.providers || {})) {
      for (const m of Object.values(p.models || {})) {
        if (m && typeof m === "object") models.push(m);
      }
    }
    const catCounts = {};
    const capCounts = {};
    models.forEach((m) => {
      (m.categories || []).forEach((c) => {
        catCounts[c] = (catCounts[c] || 0) + 1;
      });
      if (m.capabilities && typeof m.capabilities === "object") {
        Object.keys(m.capabilities).forEach((k) => {
          if (m.capabilities[k]) capCounts[k] = (capCounts[k] || 0) + 1;
        });
      }
    });
    const missing = REQUIRED_CATEGORIES.filter((c) => !catCounts[c]);
    const missingCaps = REQUIRED_CAPABILITIES.filter((c) => !capCounts[c]);
    return {
      totalModels: models.length,
      categoryCounts: catCounts,
      capabilityCounts: capCounts,
      missingCategories: missing,
      missingCapabilities: missingCaps,
      healthy: missing.length === 0 && missingCaps.length === 0,
    };
  }

  return {
    fetchJSON,
    mergeRegistries,
    loadCurrentRegistry,
    deriveTrackedProviders,
    verifySpecialistModels,
  };
}

module.exports = { createRegistryDataPlane };
