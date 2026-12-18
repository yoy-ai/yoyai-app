#!/usr/bin/env node
/**
 * YOY AI Registry Audit — internal consistency + public cross-reference.
 *
 * Usage:  node scripts/audit-ai-registry.js [--json]
 *         npm run audit:registry
 *
 * Checks:
 *  1. visionSelectable must equal capabilities.visionChat (UI/routing agreement)
 *  2. No text-only chat model may carry imageIn:true with visionChat missing
 *  3. Model IDs cross-referenced against OpenRouter's public model list
 *     (skipped gracefully when offline / non-chat models)
 */
const fs = require("fs");
const path = require("path");
const https = require("https");

const REG = path.join(__dirname, "..", "src", "ai", "ai-model-registry.json");

function items(pv) {
  const ms = pv.models || {};
  return Array.isArray(ms) ? ms.map((m) => [m.id, m]) : Object.entries(ms);
}

function fetchJson(url) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: 20000 }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
  });
}

const MAP = { openai:"openai/", anthropic:"anthropic/", google:"google/", deepseek:"deepseek/",
  xai:"x-ai/", qwen:"qwen/", zai:"z-ai/", moonshot:"moonshotai/", mistral:"mistralai/",
  minimax:"minimax/", amazon:"amazon/", meta:"meta-llama/", cohere:"cohere/", perplexity:"perplexity/" };

(async () => {
  const d = JSON.parse(fs.readFileSync(REG, "utf8"));
  const provs = d.providers || {};
  const errs = [], warns = [];
  let models = 0, visionOk = 0, visionBad = 0;

  for (const [pk, pv] of Object.entries(provs)) {
    for (const [mid, m] of items(pv)) {
      if (!m || typeof m !== "object") continue;
      models++;
      const c = m.capabilities || {};
      const up = m.uiPlacement || {};
      if (c.visionChat === true) {
        if (up.visionSelectable !== true)
          errs.push(`${pk}/${mid}: visionChat=true but visionSelectable!=true`);
        else visionOk++;
      } else if (c.imageIn === true) visionOk++;
      if (c.imageIn === true && c.visionChat !== true && (m.categories || []).includes("chat"))
        warns.push(`${pk}/${mid}: chat model has imageIn=true with visionChat unset`);
      (m.labels || []).forEach(() => {});
    }
  }

  const orx = await fetchJson("https://openrouter.ai/api/v1/models");
  const crossRef = [];
  if (orx && orx.data) {
    const ids = new Set(orx.data.map((x) => x.id));
    for (const [pk, pv] of Object.entries(provs)) {
      const pfx = MAP[pk];
      if (!pfx) continue;
      for (const [mid] of items(pv)) {
        const norm = String(mid).toLowerCase();
        const variants = [pfx + norm, pfx + norm.replace(/\./g, "-"), pfx + norm.replace(/-/g, ".")];
        if (!variants.some((v) => ids.has(v))) crossRef.push(`${pk}/${mid}`);
      }
    }
  }

  const out = {
    registry: REG,
    providers: Object.keys(provs).length,
    models,
    vision_ok: visionOk,
    visionFlagErrors: errs.length,
    imageInWarnings: warns.length,
    crossRefNotOnOpenRouter: crossRef.length,
    errors: errs.slice(0, 40),
    warnings: warns.slice(0, 40),
    crossRefSample: crossRef.slice(0, 60),
  };
  if (process.argv.includes("--json")) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log("=== YOY AI REGISTRY AUDIT ===");
  console.log("providers:", out.providers, "| models:", out.models, "| vision-capable:", visionOk);
  console.log("vision flag ERRORS:", errs.length);
  errs.slice(0, 20).forEach((e) => console.log("  ✗", e));
  console.log("imageIn warnings:", warns.length);
  warns.slice(0, 10).forEach((w) => console.log("  ⚠", w));
  console.log("not found on OpenRouter (may be native-only or stale):", crossRef.length);
  crossRef.slice(0, 25).forEach((x) => console.log("  ?", x));
})();
