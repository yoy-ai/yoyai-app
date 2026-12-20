// creative-media-av-family.js — AV generation family extracted from creative-media-methods.js (AME C547)
// Methods: _generateVideo, _editVideo, _generateMusic, _musicResultWithAttachment
// [AME C547] verbatim extraction — origin zone sha1 cc3934005caf @ 73ebfb25e (creative-media-methods.js L441-902)
// Verbatim move — same-directory extraction, all relative requires resolve identically.
// Applied from within applyCreativeMediaMethods (facade-internal delegation, caller surface unchanged).
// Module deps (C546 lesson): _editVideo references module-scope fs/path; logger used across the band.

const path = require("path");
const boundary = require("../runtime/util/boundary-fs");
let logger; try { logger = require("../runtime/logger"); } catch(e) { /* optional: logger module load is best-effort — console fallback keeps AV tools logging */ logger = console; }

// Single fs owner (debt row: 9 fs warnings, one cause — download band pasted 3x).
// App-internal args only (_outputDir roots + Date.now() names); suppressions are
// scoped to these 2 lines per the debt-row contract.
function _avEnsureDir(dir) {
  boundary.mkdir(dir, { recursive: true });
}
function _avWriteFile(destPath, buf) {
  boundary.write(destPath, buf);
}
// Best-effort local download owner (was pasted 3x); returns null on failure.
async function _avDownloadToLocal(rootDir, fileName, url) {
  try {
    _avEnsureDir(rootDir);
    const destPath = path.join(rootDir, fileName);
    const resp = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (resp.ok) {
      _avWriteFile(destPath, Buffer.from(await resp.arrayBuffer()));
      return destPath;
    }
  } catch (e) {
    /* best-effort: local download is optional enrichment */
  }
  return null;
}

// Legacy music fallback owner (extracted verbatim from _generateMusic band 3 to
// bring the parent under the sonarjs/cognitive-complexity budget). Tries every
// saved music-capable main key; returns the first successful attachment result
// or null — the caller keeps its own 'nothing worked' error path.
async function _musicTryMainKeys(self, config, prompt, duration, regKey) {
  const musicGen = require("../tools/music-gen");
  const MUSIC_CAPABLE = ["google", "fal", "elevenlabs", "replicate", "minimax"];
  for (const entry of config.apiKeys || []) {
    if (!entry?.key || !entry?.provider) continue;
    if (!MUSIC_CAPABLE.includes(entry.provider)) continue;
    logger.debug(`[MusicGen] Trying main key: ${entry.provider}`);
    const result = await musicGen.runTool("music_generate", {
      provider: entry.provider,
      model: "", // use provider default
      apiKey: entry.key,
      prompt,
      duration,
    });
    if (result.ok) {
      const _mr = await self._musicResultWithAttachment(result, entry.provider);
      if (_mr.filePath && self._genRegistry) self._genRegistry().markCompleted(regKey, { localPath: _mr.filePath, url: result.url });
      return _mr;
    }
    logger.debug(`[MusicGen] Main key ${entry.provider} failed: ${result.error}`);
  }
  return null;
}

function applyCreativeMediaAvFamily(ToolExecutor) {
ToolExecutor.prototype._generateVideo = async function(args) {
    const { prompt, duration, style, imageUrl } = args || {};
    if (!prompt)
      return {
        success: false,
        error: "No prompt provided for video generation",
      };
    try {
      // CRITICAL: use this.config (in-memory decrypted) — loadConfig() returns
      // safeStorage-encrypted keys from disk that can't be used for API calls
      const config = this.config || this.loadConfig();
      const vgCfg =
        config.enhanced?.videoGen ||
        config.security?.enhancements?.videogen ||
        config.skills?.videogen ||
        {};
      const vgProvider = vgCfg.provider || "minimax";
      const vgApiKey = vgCfg.key || vgCfg.apiKey;

      // ── Priority 0: user's explicit Capabilities-tab (Video Studio) selection ──
      const vgModel = vgCfg.model || null;

      // ── Generation dedup: never fire a 2nd job for the same request ──
      const _vgGuard = await this._genDedupGuard({
        type: "video",
        prompt,
        model: vgModel || "",
        duration: duration || "",
        style: style || "",
        imageUrl: imageUrl || "",
      });
      if (_vgGuard.dedup) return _vgGuard;
      const _vgKey = _vgGuard.key;
      const keyChain = [];
      const seenKeys = new Set();
      if (vgApiKey && vgProvider) {
        keyChain.push({
          key: vgApiKey,
          source: "SkillsTab",
          provider: vgProvider,
          modelOverride: vgModel,
        });
        seenKeys.add(vgApiKey);
      }

      // ── Fallback pool (used ONLY if the dedicated key fails) ──
      // 1. SpecialistRouter video_editing resolution
      // 2. ALL other saved video-capable keys
      // Mirrors _generateVideo/_generateImage so a scoped key (e.g. Kling
      // T2V-only) doesn't hard-block video editing. Providers use their own
      // video model defaults (sora-2 / veo-3.0 / kling v2.1 V2V / gen4-5).
      try {
        const srVideo = this._getSpecialistResolution("video_editing");
        if (srVideo && srVideo.apiKey && !seenKeys.has(srVideo.apiKey)) {
          keyChain.push({
            key: srVideo.apiKey,
            source: "SpecialistRouter:" + srVideo.source,
            provider: srVideo.provider,
            modelOverride: null,
          });
          seenKeys.add(srVideo.apiKey);
        }
      } catch (e) { /* SR is best-effort — never block the edit */ }

      const videoCapable = new Set([
        "minimax", "hailuo", "fal", "kling", "wan", "hunyuan",
        "runway", "google", "veo", "openai", "sora", "replicate",
      ]);
      if (config.apiKeys && Array.isArray(config.apiKeys)) {
        for (const k of config.apiKeys) {
          const prov = (k.provider || "").toLowerCase();
          if (k.key && !seenKeys.has(k.key) && videoCapable.has(prov)) {
            keyChain.push({
              key: k.key,
              source: "SavedAPIKey:" + prov,
              provider: prov,
              modelOverride: null,
            });
            seenKeys.add(k.key);
          }
        }
      }

      if (keyChain.length === 0) {
        return {
          success: false,
          error: "Video generation is not configured. Go to Capabilities → Video Studio, choose a provider and model, and enter your API key.",
        };
      }

      const videoGen = require("../tools/video-gen");
      let lastError = null;

      for (let i = 0; i < keyChain.length; i++) {
        const entry = keyChain[i];
        const useProvider = entry.provider || "minimax";
        const result = await videoGen.runTool("video_generate", {
          provider: useProvider,
          apiKey: entry.key,
          prompt,
          duration,
          style,
          model: entry.modelOverride || null,
          imageUrl: imageUrl || null,
        });

        if (result.ok) {
          // ── Download video locally for rich card preview + Telegram delivery ──
          const localPath = await _avDownloadToLocal(this._outputDir("generatedVideo"), `video_${Date.now()}.mp4`, result.url);

          const returnObj = {
            success: true,
            url: result.url,
            provider: useProvider,
            source: entry.source,
            message: `Video generated successfully (${entry.source})!`,
          };
          if (localPath) {
            returnObj.localPath = localPath;
            returnObj.filePath = localPath;
            returnObj.attachments = [
              {
                path: localPath,
                name: require("path").basename(localPath),
                mimeType: "video/mp4",
              },
            ];
            // CRITICAL: push to desktop chatroom rich card + phone + Telegram via
            // _notifyFileSaved — same dual-delivery as _generateImage. Without this,
            // videos download locally but the desktop chatroom NEVER receives them.
            await this._notifyFileSaved(localPath, require("path").basename(localPath));
          }
          // v1.6.1 fix: mark completed even when the local download failed
          // (url-only delivery) — otherwise a SUCCESSFUL video wedged the
          // registry entry in-flight and the dedup guard blocked re-asks.
          if (this._genRegistry) this._genRegistry().markCompleted(_vgKey, { localPath, url: result.url });
          return returnObj;
        }

        lastError = result.error || "Unknown video generation error";
        if (i < keyChain.length - 1) {
          logger.warn(
            `[VideoGen] Key ${i + 1}/${keyChain.length} (${entry.source}) failed: ${lastError}. Trying next key...`,
          );
        }
      }

            if (this._genRegistry) this._genRegistry().markFailed(_vgKey, lastError);
      return {
        success: false,
        error:
          lastError ||
          "Video generation failed: all configured providers returned errors.",
      };
    } catch (e) {
      return { success: false, error: "Video generation error: " + e.message };
    }
  }

  // ============================================
  // VIDEO EDITING (V2V) — v6
  // ============================================
ToolExecutor.prototype._editVideo = async function(args) {
    const { videoUrl, prompt, style } = args || {};
    if (!videoUrl)
      return { success: false, error: "No video URL provided for video editing" };
    if (!prompt)
      return { success: false, error: "No edit instructions provided" };

    try {
      // CRITICAL: use this.config (in-memory decrypted) — same as _generateVideo
      const config = this.config || this.loadConfig();
      const vgCfg =
        config.enhanced?.videoGen ||
        config.security?.enhancements?.videogen ||
        config.skills?.videogen ||
        {};
      const vgProvider = vgCfg.provider || "";
      const vgApiKey = vgCfg.key || vgCfg.apiKey;

      // ── User-specific only (no auto key chain) ──
      // Video editing ALWAYS uses the user's explicit Capabilities-tab
      // (Video Studio) selection. No fallthrough to main chat keys.
      const vgModel = vgCfg.model || null;
      const keyChain = [];
      if (vgApiKey && vgProvider) {
        keyChain.push({
          key: vgApiKey,
          source: "SkillsTab",
          provider: vgProvider,
          modelOverride: vgModel,
        });
      }

      if (keyChain.length === 0) {
        return {
          success: false,
          error: "Video editing is not configured. Go to Capabilities → Video Studio, choose a provider and model, and enter your API key.",
        };
      }

      const videoGen = require("../tools/video-gen");
      let lastError = null;

      for (let i = 0; i < keyChain.length; i++) {
        const entry = keyChain[i];
        const useProvider = entry.provider || "openai";
        const result = await videoGen.runTool("video_edit", {
          provider: useProvider,
          apiKey: entry.key,
          prompt,
          style,
          videoUrl,
          model: entry.modelOverride || null,
        });

        if (result.ok) {
          const localPath = await _avDownloadToLocal(this._outputDir("generatedVideo"), `edited_video_${Date.now()}.mp4`, result.url);

          if (this.onFileSaved && localPath) {
            // CRITICAL FIX: pass REAL filename with .mp4 extension — the relay's
            // onFileSaved handler uses the extension to fire rich-card-ready for
            // the desktop chatroom. Passing "video" (no ext) silently drops it.
            await this.onFileSaved(localPath, require("path").basename(localPath));
            // Also push via _notifyFileSaved for full dual-delivery (phone + telegram)
            await this._notifyFileSaved(localPath, require("path").basename(localPath));
          }

          return {
            success: true,
            videoUrl: result.url,
            localPath: localPath,
            provider: result.provider || useProvider,
            source: entry.source,
            message: `Video edited via ${result.provider || useProvider} (${entry.source})${localPath ? " and saved locally" : ""}.`,
          };
        }

        lastError = result.error || "Video editing failed. The provider may not support video-to-video editing.";
        if (i < keyChain.length - 1) {
          logger.warn(
            `[VideoEdit] Key ${i + 1}/${keyChain.length} (${entry.source}) failed: ${lastError}. Trying next key...`,
          );
        }
      }

      return {
        success: false,
        error: lastError || "Video editing failed: all configured providers returned errors.",
      };
    } catch (e) {
      logger.error(`[VideoEdit] Error: ${e.message}`);
      return { success: false, error: "Video editing error: " + e.message };
    }
  }

  // ============================================
  // MUSIC GENERATION — v1.6.4
  // ============================================
ToolExecutor.prototype._generateMusic = async function(args) {
    const { prompt, duration, style } = args || {};
    if (!prompt)
      return {
        success: false,
        error: "No prompt provided for music generation",
      };

    // v1.6.1 fix: _mgKey must live OUTSIDE try — the catch handler references
    // it, so a const inside try made the catch itself throw ReferenceError.
    let _mgKey = null;
    try {
      const config = this.config || this.loadConfig();
      // UI saves music key to enhanced.musicGen (capital G); legacy path is enhancements.musicgen
      const mgCfg = config.enhanced?.musicGen || config.security?.enhancements?.musicgen || {};
      const musicGen = require("../tools/music-gen");

      // ── Generation dedup: never fire a 2nd music job for the same request ──
      const _mgGuard = await this._genDedupGuard({
        type: "music",
        prompt,
        model: (mgCfg.model || "") + (mgCfg.provider || ""),
        duration: duration || "",
        style: style || "",
      });
      if (_mgGuard.dedup) return _mgGuard;
      _mgKey = _mgGuard.key;

      // ── 1. Dedicated skills key (user explicitly configured music gen) ──
      if (mgCfg.apiKey) {
        const result = await musicGen.runTool("music_generate", {
          provider: mgCfg.provider || "minimax",
          model: mgCfg.model || "",
          apiKey: mgCfg.apiKey,
          prompt,
          duration,
        });
        // v1.6.1 fix: music-gen returns { ok } — check BEFORE wrapping.
        // Old code returned unconditionally (even on failure), killing the
        // whole fallback chain; the fall-through below was unreachable.
        if (result.ok) {
          const _mr = await this._musicResultWithAttachment(result, mgCfg.provider);
          if (_mr.filePath && this._genRegistry) this._genRegistry().markCompleted(_mgKey, { localPath: _mr.filePath, url: result.url });
          return _mr;
        }
        // Dedicated key failed — fall through to SR / main key fallback
        logger.debug(
          `[MusicGen] Dedicated key failed (${mgCfg.provider}): ${result.error}`,
        );
      }

      // ── 2. SpecialistRouter: chat-provider-first music key resolution ──
      const srMusic = this._getSpecialistResolution("music_generation");
      if (srMusic?.apiKey) {
        logger.debug(`[MusicGen] SR routed to: ${srMusic.provider}/${srMusic.model}`);
        const result = await musicGen.runTool("music_generate", {
          provider: srMusic.provider,
          model: srMusic.model || "",
          apiKey: srMusic.apiKey,
          prompt,
          duration,
        });
        if (result.ok) {
          const _mr = await this._musicResultWithAttachment(result, srMusic.provider);
          if (_mr.filePath && this._genRegistry) this._genRegistry().markCompleted(_mgKey, { localPath: _mr.filePath, url: result.url });
          return _mr;
        }
        logger.debug(`[MusicGen] SR provider failed: ${result.error}`);
      }

      // ── 2b. [w1224] Skills-tab keys from ANY media capability — a fal key
      // saved for video (skills.videogen) is a valid music provider too
      // (fal stable-audio). Design intent: one saved key serves every
      // specialty its provider supports; the user shouldn't re-enter it.
      const _skillKeyPool = [];
      const _sc = config.skills || {};
      for (const _capName of Object.keys(_sc)) {
        const _s = _sc[_capName] || {};
        const _k = _s.key || _s.apiKey;
        if (_k && _s.provider) _skillKeyPool.push({ provider: _s.provider, key: _k });
      }
      if (_skillKeyPool.length) {
        const _mr2 = await _musicTryMainKeys(
          this,
          { ...config, apiKeys: [..._skillKeyPool, ...(config.apiKeys || [])] },
          prompt,
          duration,
          _mgKey,
        );
        if (_mr2) return _mr2;
      }

      // ── 3. Legacy fallback: try main API keys for music-capable providers ──
      const _mainKeyMr = await _musicTryMainKeys(this, config, prompt, duration, _mgKey);
      if (_mainKeyMr) return _mainKeyMr;

      // ── 3. Nothing worked ──────────────────────────────────────────────
      return {
        success: false,
        error: [
          "Music generation is not set up.",
          "If you have a Google Gemini key saved, it will be used automatically.",
          "Or go to Skills → 🎵 Music Generation to add a dedicated key.",
        ].join(" "),
      };
    } catch (e) {
      // v1.6.1 fix: registry bookkeeping must never mask the real error
      try {
        if (this._genRegistry && _mgKey) this._genRegistry().markFailed(_mgKey, e.message);
      } catch (_) { /* cleanup: registry bookkeeping is non-fatal — the real error is returned below */ }
      return { success: false, error: "Music generation error: " + e.message };
    }
  }

  // ── Shared helper: download music file + build attachment result ─────────
ToolExecutor.prototype._musicResultWithAttachment = async function(result, providerName) {
    let localPath = null;
    // [FIX 2026-09-12] hoist ext out of try{} — mimeType builder below
    // referenced it outside its scope → ReferenceError "ext is not defined"
    // killed every successful music download at attachment-build time.
    let ext = "mp3";
    try {
      const audioDir = this._outputDir("generatedAudio");
      _avEnsureDir(audioDir);
      // Detect extension from URL or default to mp3
      const urlExt = (result.url || "").split("?")[0].split(".").pop() || "mp3";
      ext = ["mp3", "wav", "ogg", "m4a", "flac"].includes(urlExt)
        ? urlExt
        : "mp3";
      const audioFileName = `music_${Date.now()}.${ext}`;
      const destPath = require("path").join(audioDir, audioFileName);
      const resp = await fetch(result.url, { signal: AbortSignal.timeout(120000) });
      if (resp.ok) {
        _avWriteFile(destPath, Buffer.from(await resp.arrayBuffer()));
        localPath = destPath;
        await this._notifyFileSaved(destPath, audioFileName);
      }
    } catch (dlErr) {
      logger.debug("[MusicGen] Download to local failed:", dlErr.message);
    }

    const message = localPath
      ? `🎵 Music generated and saved to chat.\nProvider: ${result.provider || providerName}\nFile: ${require("path").basename(localPath)}`
      : `🎵 Music generated!\nProvider: ${result.provider || providerName}\nURL: ${result.url}`;

    const returnObj = {
      success: true,
      message,
      audioUrl: result.url,
    };
    if (localPath) {
      returnObj.filePath = localPath;
      returnObj.attachments = [
        {
          type: "audio",
          path: localPath,
          name: require("path").basename(localPath),
          mimeType:
            ext === "wav"
              ? "audio/wav"
              : ext === "ogg"
                ? "audio/ogg"
                : ext === "m4a"
                  ? "audio/mp4"
                  : ext === "flac"
                    ? "audio/flac"
                    : "audio/mpeg",
        },
      ];
    }
    return returnObj;
  }
}

module.exports = { applyCreativeMediaAvFamily };
