/**
 * YOY Vision Client — Multi-Provider Visual Analysis
 *
 * Uses whatever API key the user has saved — OpenAI, Google Gemini, or Z.AI.
 * No forced OpenAI dependency. If the user's current chat model supports vision,
 * the image is sent inline with the message (zero extra cost).
 *
 * This module is used ONLY for screenshot analysis during desktop automation.
 * Normal image attachments go through the main chat pipeline.
 *
 * Techniques:
 *   1. A11y-Assisted SoM: Draw numbered labels on screenshot from a11y bounding boxes
 *   2. Pure Vision: Describe screenshot layout and find elements by description
 *   3. Coordinate Grid: Overlay a coordinate grid for precise targeting
 */

// Single owner for the optional sharp dependency (was required inline at 2 sites).
const _loadSharp = () => {
  try {
    return require("sharp");
  } catch (_e) {
    return null;
  }
};

// Single owner for provider → base URL and per-provider defaults. These 4 URLs
// were written out at 4 sites and the fallback had 3 near-identical return blocks.
const BASE_URLS = Object.freeze({
  openai: "https://api.openai.com/v1",
  zai: "https://api.z.ai/api/paas/v4",
  google: "https://generativelanguage.googleapis.com/v1beta",
  anthropic: "https://api.anthropic.com/v1",
  // [w1224 2026-12-19] DeepSeek's vision model (deepseek-v4.1-flash, imageIn)
  // speaks the OpenAI-compatible /chat/completions shape — the specialist
  // router routes single-provider users to it, so the client must address it
  // (without this the base URL fell back to api.openai.com → 401).
  deepseek: "https://api.deepseek.com/v1",
});
const PROVIDER_ALIASES = Object.freeze({ zhipu: "zai", "z.ai": "zai" });
const PROVIDER_DEFAULTS = Object.freeze({
  zai: { model: "glm-4v-flash", baseUrl: BASE_URLS.zai, free: true },
  google: { model: "gemini-2.0-flash", baseUrl: BASE_URLS.google, free: false },
  openai: { model: "gpt-4o-mini", baseUrl: BASE_URLS.openai, free: false },
});
const _normalizeProvider = (p) => {
  const k = String(p || "")
    .toLowerCase()
    .trim();
  return PROVIDER_ALIASES[k] || k;
};
// No silent OpenAI fallback: an unknown provider resolves to null so the caller
// can fall through / report honestly instead of posting to api.openai.com.
const _baseUrlForProvider = (p) => BASE_URLS[_normalizeProvider(p)] || null;

// ── Registry-driven vision defaults (only truth) ─────────────────────────────
// The registry decides which model is the cheapest vision-capable model on a
// given provider. PROVIDER_DEFAULTS above is a last resort for a missing file.
const _vrFs = require("fs");
const _vrPath = require("path");
const _vrOs = require("os");
const _VR_TTL_MS = 5 * 60 * 1000;
const _VR_COST_RANK = { free: 0, $: 1, $$: 2, $$$: 3 };
let _vrProviders = null;
let _vrAt = 0;
let _vrRegistryMisses = 0; // bounded stat: unreadable candidates seen this process

function _vrRegistryPaths() {
  const out = [];
  try {
    out.push(_vrPath.join(_vrOs.homedir(), "YOY", "workspace", "ai-model-registry.json"));
  } catch (_e) {
    _vrRegistryMisses += 1; // homedir unavailable — workspace copy skipped
    console.warn("[VisionClient] vision registry: homedir unavailable — workspace copy skipped:", _e && _e.message);
  }
  out.push(_vrPath.join(__dirname, "..", "ai", "ai-model-registry.json"));
  return out;
}

function _vrLoadProviders() {
  const now = Date.now();
  if (_vrProviders && now - _vrAt < _VR_TTL_MS) return _vrProviders;
  for (const p of _vrRegistryPaths()) {
    try {
      const j = JSON.parse(_vrFs.readFileSync(p, "utf8"));
      if (j && j.providers && Object.keys(j.providers).length) {
        _vrProviders = j.providers;
        _vrAt = now;
        return _vrProviders;
      }
    } catch (_e) {
      _vrRegistryMisses += 1; // missing/unreadable candidate — try the next one
      console.warn("[VisionClient] vision registry candidate unreadable:", p, _e && _e.message);
    }
  }
  _vrProviders = {};
  _vrAt = now;
  return _vrProviders;
}

/** Cheapest vision-capable model for a provider, from the registry. null = none known. */
function _registryVisionDefault(provider) {
  const entry = _vrLoadProviders()[_normalizeProvider(provider)];
  if (!entry || !entry.models) return null;
  const cands = [];
  for (const [id, m] of Object.entries(entry.models)) {
    if (!m || m.hidden === true) continue;
    const caps = m.capabilities || {};
    if (!(caps.visionChat === true || caps.imageIn === true)) continue;
    cands.push({
      id,
      tier: _VR_COST_RANK[m.costTier] === undefined ? 9 : _VR_COST_RANK[m.costTier],
      costIn: typeof m.costIn === "number" ? m.costIn : Infinity,
    });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => a.tier - b.tier || a.costIn - b.costIn);
  return { model: cands[0].id, free: cands[0].tier === 0 };
}

// Reverse lookup: which provider OWNS this model id? Registry first, then the
// model-id family prefix. null when nothing matches — never "openai by default".
const _MODEL_FAMILY_RULES = Object.freeze([
  [/^(gpt-|chatgpt-|o[1-9](-|$)|dall-e-|tts-|whisper-)/i, "openai"],
  [/^gemini/i, "google"],
  [/^glm/i, "zai"],
  [/^claude/i, "anthropic"],
  [/^deepseek/i, "deepseek"],
]);
function _providerForModel(modelId) {
  const id = String(modelId || "").trim();
  if (!id) return null;
  const providers = _vrLoadProviders();
  for (const [name, entry] of Object.entries(providers)) {
    if (entry && entry.models && Object.hasOwn(entry.models, id)) return _normalizeProvider(name);
  }
  for (const [re, prov] of _MODEL_FAMILY_RULES) {
    if (re.test(id)) return prov;
  }
  return null;
}

// SpecialistRouter for chat-provider-first vision routing
var _specialistRouter = null;
try {
  _specialistRouter = require("../ai/specialist-router.js");
} catch (e) {
  // Bounded log: module load happens once per process, so this fires at most once.
  console.warn("[VisionClient] specialist-router unavailable, using manual provider detection:", e.message);
}

// ── Provider detection ───────────────────────────────────────────────────────

function detectVisionProvider(apiKeys, currentProvider) {
  if (!Array.isArray(apiKeys)) return null;

  // ── Wave 1: Use SpecialistRouter for chat-provider-first routing ──
  if (_specialistRouter) {
    try {
      const srResult = _specialistRouter.resolve("vision", {
        currentProvider: currentProvider || "",
        apiKeys: apiKeys,
      });
      // Only accept a router result we can actually address (known base URL) —
      // never silently post a provider to api.openai.com.
      if (srResult?.apiKey && _baseUrlForProvider(srResult.provider)) {
        return {
          provider: srResult.provider,
          key: srResult.apiKey,
          model: srResult.model,
          baseUrl: _baseUrlForProvider(srResult.provider),
          free: srResult.costTier === "free",
        };
      }
    } catch (e) {
      // SR resolve failed — non-fatal, expected on chat-only providers: fall through to manual detection [W1110-A75]
    }
  }

  // ── Fallback: manual detection — registry-driven (only truth) ──
  // Every declared provider is eligible (not just the 3 in PROVIDER_DEFAULTS);
  // the cheapest vision-capable model comes from the registry.
  for (const entry of apiKeys) {
    if (!entry?.key) continue;
    const declared = _normalizeProvider(entry.provider);
    // Declared provider wins; key prefix is the last resort.
    const provider =
      declared || (entry.key.startsWith("AIza") ? "google" : entry.key.startsWith("sk-") ? "openai" : null);
    if (!provider) continue;
    const baseUrl = _baseUrlForProvider(provider);
    if (!baseUrl) continue;
    const reg = _registryVisionDefault(provider);
    const fb = Object.hasOwn(PROVIDER_DEFAULTS, provider) ? PROVIDER_DEFAULTS[provider] : null;
    const model = (reg && reg.model) || (fb && fb.model) || null;
    if (!model) continue; // this provider has no voice in vision — try the next saved key
    return { provider, key: entry.key, model, baseUrl, free: reg ? reg.free : !!(fb && fb.free) };
  }
  return null;
}

class VisionClient {
  constructor(options = {}) {
    this._apiKey = options.apiKey || null;
    // No OpenAI assumption: provider comes from the caller, or — when only a model
    // was supplied — is DERIVED from that model (registry owner first, then the
    // model-id family prefix). Nothing is ever defaulted to "openai".
    this._model = options.model || null;
    this._provider = options.provider || (this._model ? _providerForModel(this._model) : null);
    this._baseUrl = options.baseUrl || (this._provider ? _baseUrlForProvider(this._provider) : null);
    this._maxTokens = options.maxTokens || 1024;
    this._timeout = options.timeout || 15000;
    this._logger = options.logger || console;
  }

  // ── Configuration ──────────────────────────────────────────────────────

  setApiKey(key) {
    this._apiKey = key;
  }

  /**
   * Configure from detected provider info
   * @param {Object} providerInfo - { provider, key, model, baseUrl }
   */
  setProvider(providerInfo) {
    if (!providerInfo) return;
    this._apiKey = providerInfo.key || this._apiKey;
    // CRITICAL FIX: Only set model if it matches the provider
    // Accept the configured model as-is; per-call validation catches provider/model mismatches.
    // (Previously an if/else provider-match chain here assigned the same value in every branch.)
    if (providerInfo.model) {
      this._model = providerInfo.model;
    }
    this._provider = providerInfo.provider || this._provider;
    this._baseUrl = providerInfo.baseUrl || this._baseUrl;
  }

  isConfigured() {
    return !!this._apiKey;
  }

  getProvider() {
    return {
      provider: this._provider,
      model: this._model,
      baseUrl: this._baseUrl,
    };
  }

  // ── Main API: findElement ──────────────────────────────────────────────

  /**
   * Single owner for the two guards every screenshot entry point repeated:
   * unconfigured client, then image decode. Returns { imageBase64 } or
   * { error } so each caller keeps its own result shape.
   */
  _prepareScreenshot(screenshot) {
    if (!this.isConfigured()) {
      return { error: "No vision-capable API key configured. Add an OpenAI, Google, or Z.AI key in API Keys." };
    }
    const imageBase64 = this._prepareImage(screenshot);
    return imageBase64 ? { imageBase64 } : { error: "Could not process image." };
  }

  async findElement(screenshot, description, a11yElements = null) {
    const { imageBase64, error } = this._prepareScreenshot(screenshot);
    if (error) return { found: false, error };

    // Strategy 1: A11y-Assisted SoM (if a11y elements available)
    if (a11yElements && a11yElements.length > 0) {
      try {
        return await this._findWithSoM(imageBase64, description, a11yElements);
      } catch (e) {
        this._logger.warn?.("[VisionClient] SoM failed, falling back to pure vision:", e.message);
      }
    }

    // Strategy 2: Pure Vision with coordinate grid
    return await this._findWithGrid(imageBase64, description);
  }

  // ── Full Screen Analysis ───────────────────────────────────────────────

  async analyzeScreenshot(screenshot) {
    const { imageBase64, error } = this._prepareScreenshot(screenshot);
    if (error) return { elements: [], description: "", error };

    const prompt = `Analyze this desktop screenshot. List ALL interactive UI elements you can see.

For each element, provide:
- label: The text or tooltip visible on the element
- type: button, link, input, dropdown, checkbox, tab, menu, icon, text
- x: estimated X coordinate (pixels from left)
- y: estimated Y coordinate (pixels from top)
- confidence: how sure you are (0.0-1.0)

Respond in this exact JSON format:
{
  "description": "Brief description of what's on screen",
  "elements": [
    {"label": "...", "type": "...", "x": 123, "y": 456, "confidence": 0.9}
  ]
}`;

    try {
      const result = await this._callVision(prompt, imageBase64);
      return this._parseElementResponse(result);
    } catch (e) {
      this._logger.warn?.("[VisionClient] Analysis failed:", e.message);
      return { elements: [], description: "", error: e.message };
    }
  }

  // ── Describe Image (for non-vision chat models) ────────────────────────

  /**
   * Translate an image into a text description — used when the user's chat
   * model lacks vision but another saved key has a vision-capable model.
   * Cost-optimal: SpecialistRouter already picked the cheapest vision model
   * on the user's CURRENT provider (chat-provider-first), so users on
   * zai-coding/GLM-5.3 get glm-4v-flash (FREE) instead of paying for GPT-4o.
   */
  async describeImage(imageSource, context) {
    const { imageBase64, error } = this._prepareScreenshot(imageSource);
    if (error) return { description: "", error };

    const prompt = `Describe this image in detail for someone who cannot see it.${context ? ` The user asked about: ${context}` : ""}

Include:
- Overall scene / subject
- Key objects, people, text visible
- Layout, colors, notable details
- Anything actionable (buttons, UI elements, errors, data)

Be factual and specific. Respond in plain text (no JSON).`;

    try {
      const result = await this._callVision(prompt, imageBase64);
      return { description: (result || "").trim(), error: null };
    } catch (e) {
      this._logger.warn?.("[VisionClient] describeImage failed:", e.message);
      return { description: "", error: e.message };
    }
  }

  // ── Verify Action Result ───────────────────────────────────────────────

  async verifyAction(screenshot, expectedState) {
    const { imageBase64, error } = this._prepareScreenshot(screenshot);
    if (error) return { success: false, confidence: 0, error };

    const prompt = `Look at this screenshot. Does it show the following state?

Expected: "${expectedState}"

Respond in this exact JSON format:
{
  "success": true/false,
  "confidence": 0.0-1.0,
  "description": "What I actually see on screen",
  "evidence": "Why I think the state matches or doesn't match"
}`;

    try {
      const result = await this._callVision(prompt, imageBase64);
      return this._parseJsonResponse(result);
    } catch (e) {
      return { success: false, confidence: 0, error: e.message };
    }
  }

  // ── Private: A11y-Assisted SoM ─────────────────────────────────────────

  async _findWithSoM(imageBase64, description, a11yElements) {
    const elementList = a11yElements
      .slice(0, 30)
      .map((el, i) => {
        let desc = `${i + 1}. ${el.role}`;
        if (el.label) desc += ` "${el.label}"`;
        if (el.value) desc += ` = "${String(el.value).substring(0, 40)}"`;
        return desc;
      })
      .join("\n");

    const prompt = `You are looking at a desktop screenshot. The following interactive UI elements have been detected:

${elementList}

Which element number best matches: "${description}"?

Respond in this exact JSON format:
{
  "found": true/false,
  "elementNumber": <number from the list above>,
  "element": {"label": "...", "type": "...", "x": <x>, "y": <y>},
  "confidence": 0.0-1.0,
  "reasoning": "Why this element matches"
}

If no element matches, respond with:
{"found": false, "confidence": 0.0, "reasoning": "..."}`;

    const result = await this._callVision(prompt, imageBase64);
    const parsed = this._parseJsonResponse(result);

    if (parsed.found && parsed.elementNumber) {
      const a11yEl = a11yElements[parsed.elementNumber - 1];
      if (a11yEl?.position && a11yEl.size) {
        parsed.element = {
          label: a11yEl.label || parsed.element?.label,
          type: a11yEl.role,
          x: Math.round(a11yEl.position[0] + a11yEl.size[0] / 2),
          y: Math.round(a11yEl.position[1] + a11yEl.size[1] / 2),
          width: Math.round(a11yEl.size[0]),
          height: Math.round(a11yEl.size[1]),
          ref: a11yEl.ref,
        };
      }
    }

    return {
      found: parsed.found || false,
      element: parsed.element || null,
      confidence: parsed.confidence || 0,
      elements: a11yElements,
    };
  }

  // ── Private: Pure Vision with Grid ─────────────────────────────────────

  async _findWithGrid(imageBase64, description, opts = {}) {
    // ── W97 FIX ──────────────────────────────────────────────────────────
    // This method is called "_findWithGrid" but it never drew a grid, and it
    // told the model "the screenshot resolution is standard" — i.e. it handed
    // over a 3420x2214 retina bitmap WITHOUT stating its size and asked for
    // pixel coordinates anyway. The model was guessing. That is why YOY kept
    // "zooming into" the wrong part of an image: the coordinates it aimed at
    // were fabricated, not read off anything.
    //
    // Now: (1) we measure the real bitmap, (2) we overlay a LABELLED grid so
    // coordinates can be read rather than guessed, (3) we state the exact
    // resolution and grid step in the prompt, (4) we tell it the coordinate
    // space to answer in.
    let dims = opts.imageSize || this._imageSizeFromBase64(imageBase64);
    let prepared = imageBase64;
    let gridStep = 0;

    if (dims && dims.width > 0 && dims.height > 0) {
      try {
        const overlaid = await this._gridOverlay(imageBase64, dims);
        if (overlaid) {
          prepared = overlaid.base64;
          gridStep = overlaid.step;
        }
      } catch (e) {
        this._logger.warn?.("[VisionClient] grid overlay failed:", e.message);
      }
    }

    const sizeLine =
      dims && dims.width
        ? `The image is EXACTLY ${dims.width} x ${dims.height} pixels.`
        : "The image dimensions are unknown to you — estimate proportionally.";
    const gridLine = gridStep
      ? `A labelled reference grid is drawn on the image: red lines every ${gridStep}px, each labelled with its exact pixel value (x labels along the top, y labels down the left edge). READ the coordinates off those labels — do NOT guess.`
      : "No grid is available; estimate proportionally and say your confidence is low.";

    const prompt = `You are locating one element in a screenshot so a mouse can click it.

TARGET: "${description}"

${sizeLine}
${gridLine}

Answer in the image's own pixel space (0,0 = top-left corner of the image you were given).
x/y must be the CENTRE of the element. be precise to within a few pixels.

Respond in this exact JSON format:
{
  "found": true/false,
  "element": {"label": "...", "type": "...", "x": <x pixel>, "y": <y pixel>, "width": <w>, "height": <h>},
  "confidence": 0.0-1.0,
  "reasoning": "Which grid labels you used to read the position",
  "elements": [{"label": "...", "type": "...", "x": 0, "y": 0}]
}

Also list up to 10 other visible interactive elements in the "elements" array.`;

    const result = await this._callVision(prompt, prepared);
    const parsed = this._parseElementResponse(result);
    if (parsed && dims && dims.width) parsed.imageSize = dims;
    return parsed;
  }

  // ── W97 helpers: real image measurement + labelled grid ────────────────

  /** Read width/height from a base64 PNG or JPEG without decoding pixels. */
  _imageSizeFromBase64(b64) {
    try {
      if (!b64 || typeof b64 !== "string") return null;
      const head = Buffer.from(b64.slice(0, 4096), "base64");
      // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width @16, height @20 (big endian)
      if (head.length > 24 && head[0] === 0x89 && head[1] === 0x50) {
        return { width: head.readUInt32BE(16), height: head.readUInt32BE(20), type: "png" };
      }
      // JPEG: scan for SOFn markers
      if (head.length > 4 && head[0] === 0xff && head[1] === 0xd8) {
        let i = 2;
        while (i < head.length - 9) {
          if (head[i] !== 0xff) {
            i++;
            continue;
          }
          const m = head[i + 1];
          const len = head.readUInt16BE(i + 2);
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
            return {
              width: head.readUInt16BE(i + 7),
              height: head.readUInt16BE(i + 5),
              type: "jpeg",
            };
          }
          if (len <= 0) break;
          i += 2 + len;
        }
      }
      // WebP (VP8X / VP8 / VP8L) — best effort
      if (head.length > 30 && head.slice(0, 4).toString("ascii") === "RIFF") {
        if (head.slice(12, 16).toString("ascii") === "VP8X") {
          const w = 1 + head.readUIntLE(24, 3);
          const h = 1 + head.readUIntLE(27, 3);
          return { width: w, height: h, type: "webp" };
        }
      }
      return null;
    } catch (e) {
      this._logger.warn?.("[VisionClient] image size sniff failed:", e.message);
      return null;
    }
  }

  /**
   * W98 — TWO-STAGE LOCATE ("sweep in" that actually knows where to sweep).
   *
   * The old flow was: look at the whole screen → guess coordinates → click.
   * On a dense screenshot the guess was worth ±hundreds of pixels, which is
   * exactly why YOY kept "zooming into" the top-left corner of whatever the
   * user cared about.
   *
   * This does it the way a human does:
   *   PASS 1  coarse labelled grid over the whole image → rough bounding box
   *   CROP    that box + generous padding, upscaled 2-3x
   *   PASS 2  fine labelled grid over the crop → precise coordinates, mapped
   *           back into the ORIGINAL image's coordinate space
   *
   * Returns the same shape as _findWithGrid plus `stages` telemetry, and
   * `element.x/y` are always in the ORIGINAL image coordinate space, so they
   * can be fed straight into take_screenshot({x,y,width,height}) or mouse_click.
   */
  async locateWithZoom(imageBase64, description, opts = {}) {
    const dims = opts.imageSize || this._imageSizeFromBase64(imageBase64);
    if (!dims || !dims.width) {
      // Can't measure → fall back to the single-pass path
      return await this._findWithGrid(imageBase64, description, opts);
    }

    const stages = [];

    // ── PASS 1: coarse ──
    const coarse = await this._findWithGrid(imageBase64, description, {
      imageSize: dims,
    });
    stages.push({
      stage: "coarse",
      found: !!coarse?.element,
      element: coarse?.element || null,
      confidence: coarse?.confidence ?? null,
    });

    const el = coarse?.element;
    if (!el || Number(el.x) <= 0 || Number(el.y) <= 0) {
      // Nothing trustworthy to zoom into — return the honest coarse answer.
      return { ...coarse, stages, zoomed: false };
    }

    // ── CROP maths: element box + padding, clamped to the image ──
    const padFactor = Math.min(3, Math.max(0.5, Number(opts.padding) || 1.2));
    const ew = Math.max(40, Number(el.width) || Math.round(dims.width * 0.12));
    const eh = Math.max(24, Number(el.height) || Math.round(dims.height * 0.06));
    const padX = Math.round(ew * padFactor);
    const padY = Math.round(eh * padFactor);

    let cx = Math.round(Number(el.x) - ew / 2 - padX);
    let cy = Math.round(Number(el.y) - eh / 2 - padY);
    let cw = Math.round(ew + padX * 2);
    let ch = Math.round(eh + padY * 2);

    cx = Math.max(0, Math.min(cx, dims.width - 1));
    cy = Math.max(0, Math.min(cy, dims.height - 1));
    cw = Math.max(32, Math.min(cw, dims.width - cx));
    ch = Math.max(32, Math.min(ch, dims.height - cy));

    const sharp = _loadSharp();
    if (!sharp) return { ...coarse, stages, zoomed: false };

    // Upscale so small glyphs survive the API's own downscale.
    const targetWidth = Math.min(1600, Math.max(600, cw * 2));
    const up = Math.max(1, Math.min(4, targetWidth / cw));

    let cropBuf;
    try {
      cropBuf = await sharp(Buffer.from(imageBase64, "base64"))
        .extract({ left: cx, top: cy, width: cw, height: ch })
        .resize(Math.round(cw * up), Math.round(ch * up), { fit: "fill" })
        .png()
        .toBuffer();
    } catch (e) {
      this._logger.warn?.("[VisionClient] zoom crop failed:", e.message);
      return { ...coarse, stages, zoomed: false };
    }

    const cropDims = { width: Math.round(cw * up), height: Math.round(ch * up), type: "png" };

    // ── PASS 2: fine, inside the crop ──
    const fine = await this._findWithGrid(cropBuf.toString("base64"), description, {
      imageSize: cropDims,
    });
    stages.push({
      stage: "fine",
      found: !!fine?.element,
      element: fine?.element || null,
      confidence: fine?.confidence ?? null,
      crop: { x: cx, y: cy, width: cw, height: ch, upscale: Number(up.toFixed(2)) },
    });

    const fel = fine?.element;
    if (!fel || Number(fel.x) <= 0 || Number(fel.y) <= 0) {
      return { ...coarse, stages, zoomed: false };
    }

    // ── Map crop-space coordinates back into ORIGINAL image space ──
    const origX = Math.round(cx + Number(fel.x) / up);
    const origY = Math.round(cy + Number(fel.y) / up);

    return {
      found: true,
      element: {
        label: fel.label || el.label || description,
        type: fel.type || el.type || "unknown",
        x: origX,
        y: origY,
        width: Math.max(1, Math.round((Number(fel.width) || ew * up) / up)),
        height: Math.max(1, Math.round((Number(fel.height) || eh * up) / up)),
      },
      confidence: Math.max(Number(fine?.confidence) || 0, Number(coarse?.confidence) || 0),
      reasoning:
        `coarse: ${el.label || "?"} @ ${el.x},${el.y} → ` +
        `zoomed crop ${cx},${cy} ${cw}x${ch} @${up.toFixed(1)}x → ` +
        `fine: ${fel.label || "?"} @ ${fel.x},${fel.y} (crop space) → ` +
        `mapped to ${origX},${origY}`,
      imageSize: dims,
      zoomed: true,
      stages,
      // Handy for the caller: crop straight to the element for a clean OCR read
      suggestedCapture: {
        x: Math.max(0, Math.round(origX - Math.max(60, ew) / 2)),
        y: Math.max(0, Math.round(origY - Math.max(30, eh) / 2)),
        width: Math.max(60, Math.round(Math.max(120, ew * 2))),
        height: Math.max(30, Math.round(Math.max(60, eh * 2))),
      },
    };
  }

  /** Pick a readable grid step for the given pixel width. */
  _pickGridStep(width) {
    // ~16 columns across the image: fine enough that the model can read a
    // position to roughly one-sixteenth of the width instead of guessing,
    // coarse enough that the labels stay legible after the API downscales.
    const target = Math.max(50, Math.round(width / 16));
    const nice = [25, 50, 100, 200, 250, 500, 1000, 2000];
    return nice.find((n) => n >= target) || 2000;
  }

  /**
   * Composite a labelled coordinate grid onto the image so the vision model can
   * READ positions instead of estimating them. Returns { base64, step }.
   * Uses sharp when available; silently returns null when it is not.
   */
  async _gridOverlay(imageBase64, dims) {
    const sharp = _loadSharp();
    if (!sharp || !dims?.width) return null;

    const w = dims.width;
    const h = dims.height;
    const step = this._pickGridStep(w);

    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">`);
    const line = 'stroke="rgba(230,0,0,0.42)" stroke-width="1"';
    const label =
      'font-family="Menlo,Consolas,monospace" font-size="14" fill="#e00000" ' +
      'stroke="#ffffff" stroke-width="3" paint-order="stroke"';

    for (let x = 0; x <= w; x += step) {
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" ${line}/>`);
      if (x + 8 < w) parts.push(`<text x="${x + 3}" y="18" ${label}>${x}</text>`);
    }
    for (let y = 0; y <= h; y += step) {
      parts.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" ${line}/>`);
      if (y + 20 < h) parts.push(`<text x="3" y="${y + 17}" ${label}>${y}</text>`);
    }
    parts.push("</svg>");

    const buf = Buffer.from(imageBase64, "base64");
    const out = await sharp(buf)
      .composite([{ input: Buffer.from(parts.join("")), top: 0, left: 0 }])
      .png()
      .toBuffer();

    return { base64: out.toString("base64"), step };
  }

  // ── Private: Multi-Provider Vision Call ────────────────────────────────

  async _callVision(prompt, imageBase64, imageMime = null) {
    // [W80] optional MIME override — video frames are JPEG, not PNG.
    if (this._provider === "google") {
      return await this._callGoogleVision(prompt, imageBase64, imageMime);
    }
    // zai + every other OpenAI-compatible provider share this owner (was a duplicate branch).
    return await this._callOpenAIVision(prompt, imageBase64, imageMime);
  }

  /**
   * Which budget parameter name this client should send. Learned once from a
   * provider 400, then reused — so the doomed first attempt is paid at most once
   * per client instead of on every screenshot.
   */
  _tokenParamKey() {
    return this._budgetParam === "max_completion_tokens" ? "max_completion_tokens" : "max_tokens";
  }

  /**
   * Read a provider 400 and return a repaired payload, or null when the error is
   * not a known parameter-name mismatch (so real failures still surface as-is).
   * Only body-shape disagreements are repaired: budget parameter name, and
   * `temperature` on reasoning models that only accept the default.
   */
  _repairPayloadFromError(err, params) {
    const msg = String((err && err.message) || "");
    if (!/^HTTP 400/.test(msg)) return null;

    // max_tokens <-> max_completion_tokens
    if (/max_tokens/i.test(msg) && /max_completion_tokens/i.test(msg)) {
      const from = params.max_completion_tokens !== undefined ? "max_completion_tokens" : "max_tokens";
      const to = from === "max_tokens" ? "max_completion_tokens" : "max_tokens";
      if (params[to] !== undefined) return null;
      const next = { ...params };
      delete next[from];
      next[to] = this._maxTokens;
      this._budgetParam = to;
      return next;
    }

    // temperature rejected (fixed-value reasoning models)
    if (params.temperature !== undefined && /temperature/i.test(msg) && /unsupported|not supported/i.test(msg)) {
      const next = { ...params };
      delete next.temperature;
      return next;
    }

    return null;
  }

  // ── Generic image analysis ([W80] video frame understanding) ────────────
  //
  // describeImage() hardcodes a screenshot-oriented prompt and _callVision()
  // hardcodes image/png. Video frames are JPEG and need a QUESTION-focused
  // prompt ("how many bird species are visible?"), so we need a generic entry
  // point with correct MIME sniffing. Without this, watch_video can only hand
  // back frame *paths* — the model sees filenames, not pixels.
  async analyzeImageWithPrompt(imageSource, prompt, opts = {}) {
    const { imageBase64, error } = this._prepareScreenshot(imageSource);
    if (error) return { text: "", error };
    try {
      const text = await this._callVision(
        String(prompt || "Describe this image factually and specifically."),
        imageBase64,
        opts.imageMime || null,
      );
      return { text: (text || "").trim(), error: null };
    } catch (e) {
      this._logger.warn?.("[VisionClient] analyzeImageWithPrompt failed:", e.message);
      return { text: "", error: e.message };
    }
  }
}

// SpecialistRouter available via _specialistRouter variable for vision routing
// ── HTTP transport + response parsing (AME u307 seam-1) ─────────────
const _visionHttpMethods = require("./vision-client-http");
const _visionHttpDescriptors = Object.getOwnPropertyDescriptors(_visionHttpMethods);
delete _visionHttpDescriptors.constructor;
Object.defineProperties(VisionClient.prototype, _visionHttpDescriptors);

module.exports = { VisionClient, detectVisionProvider };
