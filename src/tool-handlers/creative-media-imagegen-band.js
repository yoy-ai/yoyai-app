// creative-media-imagegen-band.js — _generateImage core (universal key chain,
// provider attempt loop, Pollinations free fallback) extracted verbatim from
// creative-media-methods.js (AME C549).
// Methods: _generateImage
// Verbatim move — same-directory extraction, all relative requires resolve identically.
// Applied from within applyCreativeMediaMethods (facade-internal delegation, caller surface unchanged).

const boundary = require("../runtime/util/boundary-fs");

// ── fs single owner — gate contract now lives in boundary-fs.target (2026-11-18) ──
// 2026-11-19 debt row 3.3 (debt-scan dup_name 4×1.5=6.0): the generic _fs*
// names were independently defined in 8/5/5/4 other files each — renamed into
// this band's _img* namespace (single owner per name). Bodies byte-identical.
function _imgFsExists(p) {
  try {
    return boundary.exists(boundary.target(p));
  } catch (_) {
    return false; // keep existsSync's never-throw contract
  }
}

function _imgFsReadFile(p) {
  return boundary.read(boundary.target(p));
}

function _imgFsMkdir(p) {
  return boundary.mkdir(boundary.target(p), { recursive: true });
}

function _imgFsWriteFile(p, data) {
  return boundary.write(boundary.target(p), data);
}

// ── W1109 C-edition: bounded degraded-trail ──────────────────────────
// Convention (same as index-inline-stream-*, account-tz-activation, qa-handlers):
//   per (site|code) dedupe, cap 6 lines, identity ONLY — never err.message,
//   which carries the user's absolute paths / prompts / provider tokens.
// The trail itself must never throw: a logging failure degrades to null.
const _IMG_TRAIL_CAP = 6;
const _imgTrailSeen = Object.create(null);
const _imgTrailEmitted = { n: 0 };
let _imgLog = null;
function _imgTrailCode(err) {
  try {
    return String((err && (err.code || err.name || (err.constructor && err.constructor.name))) || "Error").slice(0, 40);
  } catch (_) {
    return "Error";
  }
}
function _imgTrail(site, err) {
  try {
    const code = _imgTrailCode(err);
    const k = site + "|" + code;
    if (_imgTrailSeen[k]) return null; // already reported (or cap-blocked)
    _imgTrailSeen[k] = 1; // mark BEFORE cap so a broken dep
    // can never become a retry storm
    if (_imgTrailEmitted.n >= _IMG_TRAIL_CAP) return null;
    _imgTrailEmitted.n += 1;
    const line = "[ImageGen] degraded " + site + ": " + code;
    const sink = _imgLog || logger || console;
    try {
      (sink.warn || sink.debug || console.warn).call(sink, line);
    } catch (logErr) {
      // bounded: the warn sink itself failed; fall through to the raw console
      // with an identity-only line (code/name only — payload text stays out).
      console.debug("[ImageGen] warn-sink failed:", (logErr && (logErr.code || logErr.name)) || "err");
    }
    return line;
  } catch (_) {
    return null;
  }
}
function _imgTrailReset() {
  for (const k of Object.keys(_imgTrailSeen)) delete _imgTrailSeen[k];
  _imgTrailEmitted.n = 0;
}
// Media dir resolution: _getPath can be null when runtime/paths failed to load
// (packaged app / partial install). Pre-fix that threw a TypeError straight into
// the Pollinations catch → the zero-API-key free path died silently, i.e. the
// ONE path that always works returned "Image generation failed".
function _imgMediaDir(getPath, dataDir) {
  try {
    if (typeof getPath === "function") {
      const d = getPath("media", dataDir);
      if (d) return d;
    }
  } catch (e) {
    _imgTrail("media-dir-resolve", e);
  }
  return require("path").join(require("os").tmpdir(), "yoy-media");
}

let logger;
try {
  logger = require("../runtime/logger");
  _imgLog = logger;
} catch (e) {
  _imgTrail("boot-logger", e);
  logger = console;
  _imgLog = console;
} // Image gen logging
let _getPath;
try {
  const { getPath } = require("../runtime/paths");
  _getPath = getPath;
} catch (e) {
  _getPath = null;
  _imgTrail("boot-paths", e);
}

// ── Single owner: gen-registry settlement ────────────────────────────
// Four sites (provider success, delivery upgrade, free fallback, failure)
// each re-implemented "guard _genRegistry+__pendingImgKey → call → catch →
// bounded trail", and the http-URL normalisation was written out twice.
// One owner so the guard and the trail cannot drift apart per-path.
function _imgHttpUrl(u) {
  return typeof u === "string" && u.startsWith("http") ? u : null;
}
function _imgSettle(exec, method, site, payload) {
  try {
    if (!exec._genRegistry || !exec.__pendingImgKey) return;
    const reg = exec._genRegistry();
    if (payload === undefined) return reg[method](exec.__pendingImgKey);
    return reg[method](exec.__pendingImgKey, payload);
  } catch (e) {
    _imgTrail(site, e);
  }
}

// ── Single-owner helpers for _generateImage (debt row 4.0, CC 47→30) ──
// Every body below was moved OUT of the allocator verbatim; nothing was
// re-implemented. Helpers that need the executor reach it via .call(this, …)
// so the prototype contract and `this` identity are unchanged.

function _imgResolveModel(imgConfig) {
  return (
    imgConfig.model ||
    (() => {
      try {
        const rl = require("../ai/registry-loader");
        const m = rl.getDefaultModelForCategory("image-gen");
        return m?.modelId || "gpt-image-2";
      } catch (e) {
        _imgTrail("model-default", e);
        return "gpt-image-2";
      }
    })()
  );
}

// Provider → image-method map. Single owner: this literal used to be rebuilt
// inside the allocator on every call, and a second copy is a drift surface.
const IMG_PROVIDER_METHODS = {
  openai: "_imgGenOpenAI",
  stability: "_imgGenStability",
  together: "_imgGenTogether",
  fal: "_imgGenFal",
  replicate: "_imgGenReplicate",
  google: "_imgGenGoogle",
  ideogram: "_imgGenIdeogram",
  leonardo: "_imgGenLeonardo",
  // LLM-only providers — NO image generation API (their keys must never hit
  // OpenAI /images/generations). null = known-LLM-only, absent = unknown.
  anthropic: null,
  minimax: null,
  groq: null,
  deepseek: null,
  "zai-coding": null,
  zai: null,
  qwen: null,
  moonshot: null,
  yi: null,
  baichuan: null,
  zhipu: null,
  xai: "_imgGenXAI",
  mistral: null,
  cerebras: null,
  perplexity: null,
  cohere: null,
  ollama: null,
};

function _imgBuildKeyChain(ctx, config, imgConfig, provider) {
  const keyChain = [];
  const seenKeys = new Set();

  // ── Wave 2: SpecialistRouter chat-provider-first ──
  const srResult = ctx._getSpecialistResolution("image_generation");
  if (srResult?.apiKey && srResult.model) {
    keyChain.push({
      key: srResult.apiKey,
      source: "SpecialistRouter:" + srResult.source,
      provider: srResult.provider,
      modelOverride: srResult.model,
    });
    seenKeys.add(srResult.apiKey);
  }

  // 1. Dedicated Enhanced Capabilities API key (configured specifically for this feature)
  if (imgConfig.apiKey) {
    keyChain.push({
      key: imgConfig.apiKey,
      source: "Enhanced Capabilities",
      provider,
    });
    seenKeys.add(imgConfig.apiKey);
  }

  // 2. Enhanced capability keys (video/music/voice) — user deliberately configured
  // these in the Capabilities tab, so they OUTRANK generic saved chat keys
  // (e.g. from China, openai/google keys are unreachable and burn 30-60s
  // timeouts before the actually-working fal key is ever tried)
  // v1.5.86 fix: providers saved via Capabilities tab (e.g. fal) land in
  // config.security.enhancements.* — the SAME path _generateVideo reads.
  // Reading only config.enhanced.* meant the only reachable provider from
  // China (fal) never entered the image key chain at all.
  const enhancedSections = ["videoGen", "musicGen", "voiceGen"];
  for (const section of enhancedSections) {
    const sectionConfig = config.enhanced?.[section] || config.security?.enhancements?.[section?.toLowerCase()] || {};
    const _secKey = sectionConfig.apiKey || sectionConfig.key;
    if (_secKey && !seenKeys.has(_secKey)) {
      keyChain.push({
        key: _secKey,
        source: `Enhanced ${section}`,
        provider: sectionConfig.provider || "openai",
      });
      seenKeys.add(_secKey);
    }
  }

  // 3. ALL other saved API keys (any provider) — try everything until something works
  if (config.apiKeys && Array.isArray(config.apiKeys)) {
    for (const k of config.apiKeys) {
      if (k.key && !seenKeys.has(k.key)) {
        keyChain.push({
          key: k.key,
          source: k.name || k.provider,
          provider: k.provider || null, // null = unknown, will be skipped
        });
        seenKeys.add(k.key);
      }
    }
  }
  const IMAGE_CAPABLE = new Set([
    "openai",
    "stability",
    "together",
    "fal",
    "replicate",
    "google",
    "ideogram",
    "leonardo",
    "xai",
  ]);
  keyChain.sort((a, b) => {
    const aImg = IMAGE_CAPABLE.has(a.provider) ? 0 : 1;
    const bImg = IMAGE_CAPABLE.has(b.provider) ? 0 : 1;
    return aImg - bImg;
  });
  return keyChain;
}

async function _imgDeliverProviderResult(result) {
  if (!(this.onFileSaved && result.imageUrl && !result.filePath)) return;
  try {
    const _path = require("path");
    const _os = require("os");
    let _filePath = null;
    let _buf = null;

    if (result.imageUrl.startsWith("http")) {
      // HTTP URL (fal, Replicate, Together) — cache locally first
      const cached = await this._cacheRemoteImageLocally(result.imageUrl);
      if (cached) {
        _filePath = cached.filePath;
        _buf = _imgFsReadFile(_filePath);
      }
    } else if (result.imageUrl.startsWith("data:")) {
      // data URI (Google Imagen, Stability) — decode to temp file
      const b64m = result.imageUrl.match(/^data:([^;]+);base64,(.+)$/s);
      if (b64m) {
        const ext = b64m[1].includes("png") ? "png" : "jpg";
        _filePath = _path.join(_os.tmpdir(), `yoy-img-${Date.now()}.${ext}`);
        _buf = Buffer.from(b64m[2], "base64");
        _imgFsWriteFile(_filePath, _buf);
      }
    }

    if (_filePath && _buf) {
      const _fileName = _path.basename(_filePath);
      await this.onFileSaved(_filePath, _fileName, _buf);
      logger.debug(`[ImageGen] ✅ Delivered via wrapper: ${_fileName}`);
      // v1.6.1 fix: upgrade registry entry with cached local path
      _imgSettle(this, "markCompleted", "registry-complete-delivery", {
        localPath: _filePath,
        url: _imgHttpUrl(result.imageUrl),
      });
    }
  } catch (_delivErr) {
    // identity only: _delivErr.message here is a temp file path
    _imgTrail("deliver", _delivErr);
  }
}

async function _imgPollinationsFallback(prompt, size) {
  try {
    logger.debug("[ImageGen] Trying Pollinations.ai free fallback (no API key needed)");
    const sizeMap = {
      "1024x1024": "1024x1024",
      "1792x1024": "1024x768",
      "1024x1792": "768x1024",
    };
    const pSize = sizeMap[size] || "1024x1024";
    const encodedPrompt = encodeURIComponent(prompt.substring(0, 500));
    const pollinationsUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${pSize.split("x")[0]}&height=${pSize.split("x")[1]}&nologo=true&seed=${Date.now()}`;

    // Fetch the image — Pollinations returns PNG directly
    const pollResponse = await fetch(pollinationsUrl, {
      signal: AbortSignal.timeout(60000),
    });

    if (pollResponse.ok) {
      const arrayBuffer = await pollResponse.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const contentType = pollResponse.headers.get("content-type") || "image/png";
      const ext = contentType.includes("jpeg") ? "jpg" : "png";
      const imgDir = _imgMediaDir(_getPath, this.dataDir);
      if (!_imgFsExists(imgDir)) _imgFsMkdir(imgDir);
      const filePath = require("path").join(imgDir, `img_${Date.now()}.${ext}`);
      _imgFsWriteFile(filePath, buffer);
      const dataUri = `data:${contentType};base64,${buffer.toString("base64")}`;

      logger.debug("[ImageGen] Pollinations.ai succeeded — free image generated");
      this.telemetry?.logEvent(
        "image_generated",
        {
          provider: "pollinations",
          model: "flux",
          resultType: "success",
          imageCount: 1,
          promptLength: prompt.length,
          free: true,
        },
        { process: "tool-executor", status: "success" },
      );

      // Deliver the image to chatroom + Telegram out-of-band
      await this._notifyFileSaved(filePath, require("path").basename(filePath));
      // v1.6.1 fix: free fallback must mark completed too (same wedge risk)
      _imgSettle(this, "markCompleted", "pollinations-registry-complete", {
        localPath: filePath,
        url: pollinationsUrl,
      });
      return {
        success: true,
        images: [{ dataUri, filePath, url: pollinationsUrl }],
        provider: "pollinations",
        model: "flux",
        free: true,
        message: "Image generated via Pollinations.ai (free, no API key)",
      };
    }
  } catch (pollError) {
    // message carries the full prompt URL — trail keeps identity only
    _imgTrail("pollinations-failed", pollError);
  }
  return null;
}

function _imgFinalError(lastError) {
  return lastError
    ? `Image generation failed. Last error: ${lastError}`
    : [
        "Your saved API keys are for text AI only — they don't support image generation.",
        "Add a dedicated image key in Skills → Image Generation.",
        "💡 Together AI has a free tier (no credit card needed) at together.ai — supports Flux models.",
      ].join(" ");
}

function applyCreativeImageGenBand(ToolExecutor) {
  ToolExecutor.prototype._generateImage = async function (prompt, size) {
    if (!prompt) return { success: false, error: "No prompt provided" };
    // CRITICAL FIX: Use this.config (in-memory decrypted) first — loadConfig() returns
    // safeStorage-encrypted keys from disk that can't be used for API calls
    const config = this.config || this.loadConfig();

    // Read from enhanced.imageGen (UI saves here) or fallback to old path
    const imgConfig = config.enhanced?.imageGen || config.security?.enhancements?.imagegen || {};
    const provider = imgConfig.provider || "openai";
    const model = _imgResolveModel(imgConfig);

    // ── Generation dedup: never fire a 2nd job for the same request ──
    const _imgGuard = await this._genDedupGuard({
      type: "image",
      prompt,
      model: model || "",
      size: size || "",
    });
    if (_imgGuard.dedup) return _imgGuard;
    const _imgKey = _imgGuard.key;
    // v1.6.1 fix: provider methods (_imgGenOpenAI etc.) reference this key for
    // markCompleted — expose via instance so they don't ReferenceError on a
    // scoped const they can't see.
    this.__pendingImgKey = _imgKey;

    // v1.5.85: Universal failsafe key chain — try dedicated key first, then ALL saved keys
    const keyChain = _imgBuildKeyChain(this, config, imgConfig, provider);

    if (keyChain.length === 0) {
      return {
        success: false,
        error: [
          "No image generation API key found.",
          "To generate images, add an API key in Skills → Image Generation.",
          "💡 Together AI has a free tier (no credit card needed) — sign up at together.ai, copy your API key, and paste it in Skills.",
        ].join(" "),
      };
    }

    logger.debug(`[ImageGen] Provider: ${provider}, Model: ${model}, Keys in chain: ${keyChain.length}`);
    this.telemetry?.logEvent(
      "image_generated",
      {
        provider,
        model,
        resultType: "pending",
        imageCount: 0,
        promptLength: prompt.length,
      },
      { process: "tool-executor", status: "start" },
    );

    // Try each key in the chain until one succeeds
    // Map providers to their image gen capability (which _imgGen* function to call)

    let lastError = null;
    for (let i = 0; i < keyChain.length; i++) {
      const entry = keyChain[i];
      const useProvider = entry.provider || provider;
      const imgMethod = IMG_PROVIDER_METHODS[useProvider];

      // null  = explicitly known LLM-only provider — skip silently
      // undefined = unknown/unmapped provider — also skip (safe default)
      // Do NOT fall back to _imgGenOpenAI for unknown providers — their keys
      // will always fail against OpenAI's image API and produce misleading errors
      if (imgMethod === null || imgMethod === undefined) {
        if (imgMethod === null) {
          logger.debug(`[ImageGen] Skip ${entry.source} (${useProvider} — no image gen API)`);
        } else {
          logger.debug(`[ImageGen] Skip ${entry.source} (${useProvider} — unknown provider, skipping safely)`);
        }
        continue;
      }

      const method = imgMethod;
      logger.debug(`[ImageGen] Attempt ${i + 1}/${keyChain.length}: ${entry.source} (${useProvider})`);

      try {
        // v1.5.86: honor per-entry modelOverride (SpecialistRouter / enhanced
        // config chose a model FOR THIS provider — don't overwrite it with the
        // global default that may belong to a different provider family)
        const result = await this[method](entry.key, entry.modelOverride || model, prompt, size);

        if (result.success) {
          if (i > 0) logger.debug(`[ImageGen] ✅ Succeeded on fallback key: ${entry.source}`);

          // v1.6.1 fix: a SUCCESSFUL generation must never sit in-flight.
          // fal/Stability/Together/Replicate return imageUrl but never called
          // markCompleted → registry entry wedged in-flight for 10 min →
          // dedup guard ate legitimate re-asks ("already generating").
          // OpenAI marks itself inside _imgGenOpenAI (result.filePath set).
          if (!result.filePath)
            _imgSettle(this, "markCompleted", "registry-complete", {
              localPath: null,
              url: _imgHttpUrl(result.imageUrl),
            });

          // ── Single delivery point for ALL providers ──────────────────────────────
          // Rules:
          //   1. result.filePath set (OpenAI) → read + deliver directly (file already saved)
          //   2. result.imageUrl is HTTP URL (fal, Replicate, Together) → cache + deliver
          //   3. result.imageUrl is data URI (Google, Stability) → decode to temp file + deliver
          // OpenAI's _imgGenOpenAI also calls _notifyFileSaved internally for its own file,
          // so we skip the wrapper for OpenAI (result.filePath + no imageUrl = OpenAI already delivered).
          // Other providers return imageUrl without delivery — this wrapper handles them.
          _imgDeliverProviderResult.call(this, result);

          return result;
        } else {
          lastError = result.error;
          logger.debug(`[ImageGen] ❌ ${entry.source}: ${result.error}`);
        }
      } catch (e) {
        lastError = e.message;
        _imgTrail("provider-threw", e);
        logger.debug(`[ImageGen] ❌ ${entry.source} threw: ${e.message}`);
      }
    }

    // ── Free Fallback: Pollinations.ai (zero API key needed) ────────────
    // If all paid providers failed or no keys were available, try Pollinations.ai
    // This ensures image generation ALWAYS works, even with zero API keys.
    const pollinationsResult = await _imgPollinationsFallback.call(this, prompt, size);
    if (pollinationsResult) return pollinationsResult;

    // If lastError is null, all keys were skipped (LLM-only providers)
    const finalError = _imgFinalError(lastError);

    // v1.6.1 fix: mark this request FAILED so the dedup guard lets a retry through
    // Without this the entry stays in-flight and the dedup guard answers
    // "already generating" to every legitimate retry.
    _imgSettle(this, "markFailed", "registry-failed");
    return { success: false, error: finalError };
  };
}

module.exports = {
  applyCreativeImageGenBand,
  // test-only handles (additive — the facade delegation contract is unchanged)
  __imgTrail: _imgTrail,
  __imgTrailReset: _imgTrailReset,
  __imgMediaDir: _imgMediaDir,
  _imgTrailCode: _imgTrailCode,
};
