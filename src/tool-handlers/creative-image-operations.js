/**
 * IMAGE OPERATIONS — the two _editImage lanes, one owner each.
 * [2026-11-17 debt beat, queue row 7.5 COMPLEXITY BATCH 2] These were inline
 * branches of _editImage (cognitive-complexity 111, eslint threshold 30) in
 * creative-media-family.js. Verbatim extraction, byte-identical behaviour:
 *   _editImageAI        — ai_edit multi-provider key-chain lane (orchestrator)
 *   _buildEditKeyChain  — failsafe key chain construction (was inline)
 *   _editImageOpenAI    — gpt-image-2 -> gpt-image-1.5 model chain (was inline)
 *   _editImageStability — image-to-image fallback (was inline)
 *   _editImageSharp     — local sharp lane; 11-op dispatch via table (was switch)
 * sharp stays lazily required in creative-media-family.js (W1110-A106 sentinel
 * pin) and is injected here as io.sharp(); logger/boundary likewise, so the
 * family module-scope W50 idiom is untouched.
 */
"use strict";
const path = require("path");
// [LAUNCH-READINESS 2026-11-27] Same write-back owner as the imagegen lane —
// one owner must cover BOTH generation cards.
const { recordGenerationFailure } = require("./creative-image-health-writeback");

function applyImageOperations(ToolExecutor, io) {
  const { sharp, logger, boundary } = io;

  // ── Failsafe key chain (SAME pattern as _generateImage) ──────────────────
  ToolExecutor.prototype._buildEditKeyChain = function (config) {
    const imgConfig = config.enhanced?.imageGen || config.security?.enhancements?.imagegen || {};
    const keyChain = [];
    const seenKeys = new Set();

    // ── Wave 2: SpecialistRouter chat-provider-first ──
    const srEdit = this._getSpecialistResolution("image_editing");
    if (srEdit?.apiKey && srEdit.model) {
      keyChain.push({
        key: srEdit.apiKey,
        source: "SpecialistRouter:" + srEdit.source,
        provider: srEdit.provider,
        modelOverride: srEdit.model,
      });
      seenKeys.add(srEdit.apiKey);
    }

    // 1. Dedicated Enhanced Capabilities API key
    if (imgConfig.apiKey) {
      keyChain.push({
        key: imgConfig.apiKey,
        source: "Enhanced Capabilities",
        provider: imgConfig.provider || "openai",
      });
      seenKeys.add(imgConfig.apiKey);
    }
    // 2. ALL saved API keys
    if (config.apiKeys && Array.isArray(config.apiKeys)) {
      for (const k of config.apiKeys) {
        if (k.key && !seenKeys.has(k.key)) {
          keyChain.push({
            key: k.key,
            source: k.name || k.provider,
            provider: k.provider || "openai",
          });
          seenKeys.add(k.key);
        }
      }
    }
    return keyChain;
  };

  // ── OpenAI lane: model chain, not hardcoded model ────────────────────────
  ToolExecutor.prototype._editImageOpenAI = async function (
    entry,
    imgBuf,
    { edit_prompt, input_fidelity, size, ext, mimeType },
  ) {
    // gpt-image-1 was DECOMMISSIONED by OpenAI ("model does not
    // exist" — Boss E2E 2026-10-27). gpt-image-2 is the current
    // flagship (proven E2E via _generateImage on the same keychain);
    // gpt-image-1.5 kept as in-chain fallback if 2 gets retired.
    const EDIT_MODELS = ["gpt-image-2", "gpt-image-1.5"];
    let _editDone = false;
    let _editResp = null;
    let _editLastError = null;
    // input_fidelity is NOT supported by every model — gpt-image-2 answers
    // 400 "The model 'gpt-image-2' does not support the 'input_fidelity'
    // parameter" (Boss E2E 2026-12-23). Self-heal instead of hardcoding a
    // capability table: send the param once, and if the model rejects it,
    // retry the SAME model without it (one extra attempt, zero cost).
    let _stopChain = false;
    for (const _editModel of EDIT_MODELS) {
      let _sendFidelity = true;
      for (let _attempt = 0; _attempt < 2 && !_stopChain; _attempt++) {
        const form = new globalThis.FormData();
        form.append("model", _editModel);
        form.append("prompt", edit_prompt);
        form.append("image", new Blob([imgBuf], { type: mimeType }), `image.${ext}`);
        form.append("n", "1");
        // input_fidelity=high preserves the input subject (default
        // "low" redraws the subject — caused official-character drift).
        if (_sendFidelity) form.append("input_fidelity", input_fidelity || "high");
        if (size) form.append("size", size);

        const resp = await fetch("https://api.openai.com/v1/images/edits", {
          method: "POST",
          headers: { Authorization: `Bearer ${entry.key}` },
          body: form,
          // image edits take 45-180s (Boss E2E: 47.5s OK). No
          // timeout previously — could hang forever on stalls.
          signal: AbortSignal.timeout(600000),
        });

        if (resp.ok) {
          _editResp = resp;
          _editDone = true;
          break;
        }
        // Model-retired -> try next model in chain;
        // auth/quota/rate-limit -> break to next KEY in keyChain.
        const _errText = await resp.text().catch(() => "");
        try {
          _editLastError = JSON.parse(_errText).error?.message || _errText;
        } catch (_e) {
          _editLastError =
            _errText; /* expected: non-JSON error body — raw-text fallback, surfaced in logger.warn below */
        }
        logger.warn(`[ImgEdit] ${_editModel} failed (${resp.status}): ${String(_editLastError).slice(0, 200)}`);
        // Unsupported-parameter error is NOT fatal: drop the param and retry
        // the same model once.
        const _fidelityUnsupported =
          _sendFidelity &&
          /input_fidelity/i.test(_editLastError || "") &&
          /not support|unsupported/i.test(_editLastError || "");
        if (_fidelityUnsupported) {
          _sendFidelity = false;
          continue;
        }
        const _isModelGone = /does not exist|invalid model|model_not_found|decommissioned/i.test(_editLastError || "");
        if (!_isModelGone) {
          _stopChain = true;
          break;
        }
        break; // model gone -> break inner loop, try next model in chain
      }
      if (_editDone || _stopChain) break;
    }
    return { done: _editDone, resp: _editResp, lastError: _editLastError };
  };

  ToolExecutor.prototype._editImageAI = async function (args) {
    const { input_path, output_path, edit_prompt, size, input_fidelity } = args || {};
    if (!edit_prompt)
      return {
        success: false,
        error: "edit_prompt is required for ai_edit operation.",
      };
    if (!boundary.exists(input_path)) return { success: false, error: `Input file not found: ${input_path}` };

    const config = this.config || this.loadConfig();
    const keyChain = this._buildEditKeyChain(config);

    // Providers that support image editing
    // Only providers with an ACTUAL ai_edit implementation belong here.
    // (fal/replicate/google/ideogram/xai have no edit endpoint wired below —
    //  listing them caused silent failures. Add an implementation before re-adding.)
    const EDIT_CAPABLE = new Set(["openai", "stability"]);
    keyChain.sort((a, b) => {
      const aImg = EDIT_CAPABLE.has(a.provider) ? 0 : 1;
      const bImg = EDIT_CAPABLE.has(b.provider) ? 0 : 1;
      return aImg - bImg;
    });

    if (keyChain.length === 0) {
      return {
        success: false,
        error: [
          "AI image editing requires an API key from a provider that supports image editing (OpenAI, Stability, Google, etc.).",
          "Add a key in Settings → API Keys or Skills → Image Generation.",
        ].join(" "),
      };
    }

    const imgBuf = boundary.read(input_path);
    const ext = path.extname(input_path).toLowerCase().replace(".", "") || "jpeg";
    const mimeType = ext === "png" ? "image/png" : "image/jpeg";

    // Try each key — OpenAI gpt-image-1 is the primary, others as fallback
    let lastError = null;
    for (const entry of keyChain) {
      if (!EDIT_CAPABLE.has(entry.provider)) {
        logger.debug(`[ImgEdit] Skip ${entry.source} (${entry.provider} — no image edit API)`);
        continue;
      }

      try {
        if (entry.provider === "openai") {
          const {
            done,
            resp,
            lastError: laneError,
          } = await this._editImageOpenAI(entry, imgBuf, {
            edit_prompt,
            input_fidelity,
            size,
            ext,
            mimeType,
          });
          if (done && resp) {
            const data = await resp.json();
            const imgData = data.data?.[0];
            if (imgData?.b64_json) {
              return await this._persistEditedImage(imgData.b64_json, output_path, entry.source);
            }
          }
          lastError =
            (typeof laneError === "string" && laneError.slice(0, 300)) || "OpenAI edit failed — model chain exhausted";
          // Badge honesty: a failed edit is the only evidence a defunded account gives.
          recordGenerationFailure(entry, lastError);
          logger.warn(`[ImgEdit] ${entry.source} FAILED prompt=${String(edit_prompt).slice(0, 80)} err=${lastError}`);
        } else if (entry.provider === "stability") {
          // Stability AI image-to-image
          const sform = new globalThis.FormData();
          sform.append("prompt", edit_prompt);
          sform.append("image", new Blob([imgBuf], { type: mimeType }));
          const sresp = await fetch("https://api.stability.ai/v2beta/stable-image/edit/image-to-image", {
            signal: AbortSignal.timeout(300000),
            method: "POST",
            headers: {
              Authorization: `Bearer ${entry.key}`,
              Accept: "application/json",
            },
            body: sform,
          });
          if (sresp.ok) {
            const sdata = await sresp.json();
            if (sdata.image) {
              return await this._persistEditedImage(sdata.image, output_path, "Stability AI");
            }
          }
          lastError = `Stability edit failed: ${sresp.status}`;
        }
      } catch (e) {
        lastError = e.message;
        logger.warn(
          `[ImgEdit] ${entry.source} EXCEPTION name=${e.name} err=${e.message} isTimeout=${e.name === "TimeoutError" || e.name === "AbortError"}`,
        );
      }
    } // end keyChain loop

    return {
      success: false,
      error: lastError || "All API keys failed for image editing.",
    };
  };

  // ── Local lane: sharp ops dispatch table (was a switch in _editImage) ─────
  // Each op receives (pipeline, params) — the same ctx the switch branches
  // received — and returns the next pipeline, or { __reject } to mirror the
  // branches' early returns byte-identically.
  const OPS = {
    resize: (pipeline, params) => {
      const w = Math.max(1, parseInt(params.width, 10) || 800);
      const h = Math.max(1, parseInt(params.height, 10) || 600);
      return pipeline.resize(w, h, { fit: "fill" });
    },
    crop: async (pipeline, params) => {
      const meta = await pipeline.metadata();
      const l = Math.max(0, parseInt(params.left, 10) || 0);
      const t = Math.max(0, parseInt(params.top, 10) || 0);
      const r = Math.min(meta.width, parseInt(params.right, 10) || meta.width);
      const b = Math.min(meta.height, parseInt(params.bottom, 10) || meta.height);
      return pipeline.extract({
        left: l,
        top: t,
        width: r - l,
        height: b - t,
      });
    },
    rotate: (pipeline, params) => pipeline.rotate(parseInt(params.degrees, 10) || 90),
    grayscale: (pipeline) => pipeline.grayscale(),
    convert: (pipeline) => {
      // Format auto-detected from output extension
      return pipeline;
    },
    brightness: (pipeline, params) => {
      const factor = parseFloat(params.factor) || 1.5;
      return pipeline.modulate({ brightness: factor });
    },
    contrast: (pipeline, params) => {
      const factor = parseFloat(params.factor) || 1.5;
      return pipeline.linear(factor, -(128 * (factor - 1)));
    },
    blur: (pipeline, params) => {
      const sigma = Math.max(0.3, parseFloat(params.radius) || 5);
      return pipeline.blur(sigma);
    },
    text_overlay: async (pipeline, params) => {
      const text = params.text || "";
      const fontSize = parseInt(params.font_size, 10) || 48;
      const color = params.color || "white";
      const x = parseInt(params.x, 10) || 10;
      const y = parseInt(params.y, 10) || 10;
      const meta = await pipeline.metadata();
      const svgBuf = Buffer.from(
        `<svg width="${meta.width}" height="${meta.height}"><text x="${x}" y="${y + fontSize}" font-family="PingFang SC,Hiragino Sans GB,Microsoft YaHei,Helvetica,Arial,sans-serif" font-size="${fontSize}" fill="${color}">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</text></svg>`,
      );
      const textLayer = await sharp(svgBuf).png().toBuffer();
      return pipeline.composite([{ input: textLayer, blend: "over" }]);
    },
    composite: async (pipeline, params) => {
      if (!params.overlay_path || !boundary.exists(params.overlay_path))
        return {
          __reject: { success: false, error: "overlay_path is required for composite." },
        };
      const overlayBuf = await sharp(params.overlay_path).toBuffer();
      return pipeline.composite([
        {
          input: overlayBuf,
          top: parseInt(params.y, 10) || 0,
          left: parseInt(params.x, 10) || 0,
          blend: "over",
        },
      ]);
    },
    adjust: (pipeline, params) => {
      const mod = {};
      if (params.brightness) mod.brightness = parseFloat(params.brightness);
      if (params.saturation) mod.saturation = parseFloat(params.saturation);
      if (params.hue) mod.hue = parseInt(params.hue, 10);
      if (Object.keys(mod).length) pipeline = pipeline.modulate(mod);
      if (params.sharpen) pipeline = pipeline.sharpen(parseFloat(params.sharpen));
      if (params.median) pipeline = pipeline.median(parseInt(params.median, 10));
      if (params.normalize) pipeline = pipeline.normalize();
      return pipeline;
    },
  };

  ToolExecutor.prototype._editImageSharp = async function (args) {
    const { operation, input_path, output_path, params = {} } = args || {};

    // ── Local image editing (Sharp.js — resize, crop, rotate, etc.) ──────────
    if (!boundary.exists(input_path)) return { success: false, error: `Input file not found: ${input_path}` };
    const outFile =
      output_path ||
      (() => {
        const ext = path.extname(input_path);
        const base = path.basename(input_path, ext);
        return path.join(path.dirname(input_path), `${base}_edited${ext}`);
      })();

    // Sharp.js — in-process image editing (replaces Pillow/Python subprocess)
    // ~50ms vs ~500ms, no Python dependency, supports webp/avif/gif output
    if (!sharp) {
      return {
        success: false,
        error:
          "Image editing library (sharp) not available. Try ai_edit operation instead — uses OpenAI/Stability API for intelligent edits.",
      };
    }
    try {
      let pipeline = sharp(input_path);

      const op = OPS[operation];
      if (!op) {
        return { success: false, error: `Unknown operation: ${operation}` };
      }
      const next = await op(pipeline, params);
      if (next && next.__reject) return next.__reject;
      pipeline = next;

      const ext = path.extname(outFile).toLowerCase();
      if (ext === ".png") pipeline = pipeline.png();
      else if (ext === ".webp") pipeline = pipeline.webp();
      else if (ext === ".gif") pipeline = pipeline.gif();
      else if (ext === ".avif") pipeline = pipeline.avif();
      else pipeline = pipeline.jpeg({ quality: 92 });

      await pipeline.toFile(outFile);
      await this._notifyFileSaved(outFile, path.basename(outFile));
      return {
        success: true,
        path: outFile,
        message: `🖼️ Image saved: ${outFile}`,
      };
    } catch (e) {
      return { success: false, error: "edit_image error: " + e.message };
    }
  };
}

module.exports = { applyImageOperations };
