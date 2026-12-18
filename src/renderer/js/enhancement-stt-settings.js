/**
 * enhancement-stt-settings.js — skill-models settings family (AME Cycle 20)
 *
 * Owner of the skill-models settings family (extracted 19c07ddb3 from enhancement-stt.js
 * 5367ee67 lines 18-407): populateSkillModels / updateModelsForCapability /
 * update{ImgGen,VideoGen,MusicGen,TTS,STT,Vision}Models / updateAllEnhancedModels /
 * on{ImgGen,VideoGen,MusicGen}ProviderChange / _onTTSUpdateModels /
 * on{STT,Vision}ProviderChange / flashKeySaved / save{ImageGen,VideoGen,TTS,MusicGen}.
 *
 * 跨檔語義: 兩檔都係 defer classic script，本檔排 enhancement-stt 之前載入
 * (index.html load-order load-bearing)。函數為 classic-script global declarations:
 * - 佢哋消費嘅外部符號 (SKILL_PROVIDER_MODELS@enhanced-capabilities, showToast/
 *   restoreChatInput@ui-utilities, flashSaveButton@index-inline-1, resolveRefreshApiKey
 *   @api-keys) 全部 defer 更早或 call time (post-DCL) 取值 — 順序安全。
 * - 剩餘 enhancement-stt.js 的 window.X = X export riders 及 onTTSProviderChange
 *   內部對 _onTTSUpdateModels 的 call 在 load 後經 global scope 解析到本檔。
 *
 * 契約由 src/tests/unit/r26-enhancement-stt-split.test.js 鎖死 (zone sha256 +
 * head round-trip lossless + defer 順序)。
 */
      function populateSkillModels(capability) {
        const providerMap = {
          imagegen: "cap-imagegen-provider",
          videogen: "cap-videogen-provider",
          tts: "cap-tts-provider",
          stt: "cap-stt-provider",
          musicgen: "cap-musicgen-provider",
        };
        const modelMap = {
          imagegen: "cap-imagegen-model",
          videogen: "cap-videogen-model",
          tts: "cap-tts-model",
          stt: "cap-stt-model",
          musicgen: "cap-musicgen-model",
        };
        const groupMap = {
          imagegen: "cap-imagegen-model-group",
          videogen: "cap-videogen-model-group",
          tts: "cap-tts-model-group",
          stt: "cap-stt-model-group",
          musicgen: "cap-musicgen-model-group",
        };
        const providerEl = document.getElementById(providerMap[capability]);
        const modelEl = document.getElementById(modelMap[capability]);
        const groupEl = document.getElementById(groupMap[capability]);
        if (!providerEl || !modelEl) return;

        const provider = providerEl.value;
        const models =
          SKILL_PROVIDER_MODELS[capability]?.[provider] || [];

        // Clear existing options
        modelEl.innerHTML = "";

        if (models.length === 0) {
          // No specific models — hide the group or show default
          if (groupEl) groupEl.style.display = "none";
          return;
        }

        if (groupEl) groupEl.style.display = "";
        const defaultOpt = document.createElement("option");
        defaultOpt.value = "";
        defaultOpt.textContent = "— Default for provider —";
        modelEl.appendChild(defaultOpt);
        models.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m.value;
          opt.textContent = m.label;
          modelEl.appendChild(opt);
        });
        // Auto-select first real model (recommended)
        if (models.length > 0) modelEl.value = models[0].value;
      }

      // Auto-populate on page ready
      document.addEventListener("DOMContentLoaded", () => {
        ["imagegen", "videogen", "tts", "stt", "musicgen", "vision", "imageedit"].forEach(
          populateSkillModels,
        );
      });

      async function updateModelsForCapability(
        capabilityId,
        providerSelectId,
        apiKeyId,
        modelSelectId,
      ) {
        const provider = document.getElementById(providerSelectId).value;
        const providerMap = {
          openai: "openai",
          stability: "stability",
          together: "together",
          fal: "fal",
          replicate: "replicate",
          google: "google",
          minimax: "minimax",
          elevenlabs: "elevenlabs",
          deepgram: "deepgram",
          assemblyai: "assemblyai",
          azure: "azure",
          anthropic: "anthropic",
          stableaudio: "stability",
          "openai-whisper": "openai",
          runway: "runway",
          kling: "kling",
          luma: "luma",
          pika: "pika",
          suno: "suno",
          udio: "udio",
          auto: "openai",
        };
        const mappedProvider = providerMap[provider] || provider;
        const useChatKey =
          capabilityId === "vision" &&
          document.getElementById("vision-use-chat-key")?.checked;
        const preferredFallbackProviders = useChatKey
          ? ["openai", "anthropic", "google", "minimax"]
          : [mappedProvider];
        const keyResolution = resolveRefreshApiKey({
          typedApiKey: document.getElementById(apiKeyId)?.value?.trim(),
          provider: mappedProvider,
          allowAnySavedKey: true,
          preferredFallbackProviders,
          useChatKey,
        });
        const apiKey = keyResolution.apiKey;

        if (!apiKey) {
          showToast(
            "No API key found - add one in the API tab or paste one above",
            "error",
          );
          return;
        }

        showToast(
          "Fetching latest models... (" + keyResolution.source + ")",
          "success",
        );

        try {
          const result = await window.YOY.fetchModels({ provider, apiKey });
          if (result.success && result.models) {
            discoveredModelCache[provider] = {
              models: Array.isArray(result.models) ? result.models.slice() : [],
              buckets: result.buckets || {},
              source: result.source || "provider-fetch",
            };
            const select = document.getElementById(modelSelectId);
            const filtered = getSurfaceModels(provider, capabilityId);
            renderSurfaceModelOptions(select, provider, capabilityId);
            showToast(
              "Models updated! Found " +
                result.models.length +
                " models • showing " +
                filtered.length +
                " matched for " +
                capabilityId,
              "success",
            );
          } else {
            showToast(
              "Could not fetch models: " + (result.error || "Unknown error"),
              "error",
            );
          }
        } catch (e) {
          showToast("Error fetching models: " + e.message, "error");
        }
      }

      // Individual update functions
      function updateImgGenModels() {
        updateModelsForCapability(
          "imggen",
          "imggen-provider",
          "imggen-apikey",
          "imggen-model",
        );
      }

      function updateVideoGenModels() {
        updateModelsForCapability(
          "videogen",
          "videogen-provider",
          "videogen-apikey",
          "videogen-model",
        );
      }

      function updateMusicGenModels() {
        updateModelsForCapability(
          "musicgen",
          "musicgen-provider",
          "musicgen-apikey",
          "musicgen-model",
        );
      }

      function updateTTSModels() {
        updateModelsForCapability(
          "tts",
          "tts-provider",
          "tts-apikey",
          "tts-model",
        );
      }

      function updateSTTModels() {
        updateModelsForCapability(
          "stt",
          "stt-provider",
          "stt-apikey",
          "stt-model",
        );
      }

      function updateVisionModels() {
        updateModelsForCapability(
          "vision",
          "vision-provider",
          "vision-apikey",
          "vision-model",
        );
      }

      // Master button to update all
      async function updateAllEnhancedModels() {
        showToast("Refreshing all model lists...", "success");
        // Try each one - they'll show individual toasts
        await updateImgGenModels();
        await updateVideoGenModels();
        await updateMusicGenModels();
        await updateTTSModels();
        await updateSTTModels();
        await updateVisionModels();
      }

      // Provider change handlers - update model dropdown options based on provider
      function onImgGenProviderChange() {
        const provider = document.getElementById("imggen-provider").value;
        const modelSelect = document.getElementById("imggen-model");
        renderSurfaceModelOptions(modelSelect, provider, "imggen");
      }

      function onVideoGenProviderChange() {
        const provider = document.getElementById("videogen-provider").value;
        const modelSelect = document.getElementById("videogen-model");
        renderSurfaceModelOptions(modelSelect, provider, "videogen");
        // Show fal.ai sign-up hint
        let hintDiv = document.getElementById("videogen-provider-hint");
        if (provider === "fal") {
          if (!hintDiv) {
            hintDiv = document.createElement("p");
            hintDiv.id = "videogen-provider-hint";
            hintDiv.style = "font-size:12px;color:var(--gray);margin-top:4px;";
            modelSelect.parentNode.insertBefore(
              hintDiv,
              modelSelect.nextSibling,
            );
          }
          hintDiv.innerHTML =
            '💡 Get your fal.ai key at <a href="#" onclick="openExternal(\'https://fal.ai/dashboard\')" style="color:var(--primary);">fal.ai/dashboard</a> — supports Kling 3.0, Wan, Runway';
        } else if (hintDiv) {
          hintDiv.remove();
        }
      }

      function onMusicGenProviderChange() {
        const provider = document.getElementById("musicgen-provider").value;
        const modelSelect = document.getElementById("musicgen-model");
        renderSurfaceModelOptions(modelSelect, provider, "musicgen");
      }

      function _onTTSUpdateModels() {
        const provider = document.getElementById("tts-provider")?.value;
        const modelSelect = document.getElementById("tts-model");
        if (
          provider &&
          modelSelect &&
          typeof renderSurfaceModelOptions === "function"
        )
          renderSurfaceModelOptions(modelSelect, provider, "tts");
      }

      function onSTTProviderChange() {
        const provider = document.getElementById("stt-provider").value;
        const modelSelect = document.getElementById("stt-model");
        renderSurfaceModelOptions(modelSelect, provider, "stt");
      }

      function onVisionProviderChange() {
        const provider = document.getElementById("vision-provider").value;
        const modelSelect = document.getElementById("vision-model");
        renderSurfaceModelOptions(modelSelect, provider, "vision");
      }

      // Flash a visible "✓ Saved" state on a key input field so the user gets
      // clear inline confirmation after saving (button flash alone isn't enough).
      function flashKeySaved(keyId) {
        const el = document.getElementById(keyId);
        if (!el) return;
        el.style.borderColor = "#059669";
        el.style.boxShadow = "0 0 0 2px rgba(5,150,105,0.25)";
        setTimeout(() => {
          el.style.borderColor = "";
          el.style.boxShadow = "";
        }, 1600);
      }

      // Save functions for enhanced capabilities
      async function saveImageGen() {
        const config = {
          provider: document.getElementById("imggen-provider").value,
          apiKey: document.getElementById("imggen-apikey").value,
          model: document.getElementById("imggen-model").value,
        };
        try {
          const fullConfig = (await window.YOY.loadConfig?.()) || {};
          if (!fullConfig.enhanced) fullConfig.enhanced = {};
          fullConfig.enhanced.imageGen = config;
          assertIpcOk(await window.YOY.saveConfig(fullConfig), "save image generation settings");
          try {
            await window.YOY.qaLogEvent?.(
              "settings_saved",
              {
                settingsGroup: "imageGen",
                keysChanged: Object.keys(config || {}),
              },
              { process: "renderer" },
            );
          } catch (e) { console.warn("[renderer:enhancement-stt-settings:imggen-telemetry]", e); }
          showToast("Image Generation saved!", "success");
          flashSaveButton(event?.target);
          flashKeySaved("imggen-apikey");
        } catch (e) {
          showToast("Error saving: " + e.message, "error");
        }
        restoreChatInput();
      }

      async function saveVideoGen() {
        const config = {
          provider: document.getElementById("videogen-provider").value,
          apiKey: document.getElementById("videogen-apikey").value,
          model: document.getElementById("videogen-model").value,
        };
        try {
          const fullConfig = (await window.YOY.loadConfig?.()) || {};
          if (!fullConfig.enhanced) fullConfig.enhanced = {};
          fullConfig.enhanced.videoGen = config;
          assertIpcOk(await window.YOY.saveConfig(fullConfig), "save video generation settings");
          showToast("Video Generation saved!", "success");
          flashSaveButton(event?.target);
          flashKeySaved("videogen-apikey");
        } catch (e) {
          showToast("Error saving: " + e.message, "error");
        }
        restoreChatInput();
      }

      async function saveTTS() {
        const provider = document.getElementById("tts-provider")?.value || "webspeech";
        const config = {
          provider: provider,
          apiKey: document.getElementById("tts-apikey")?.value || "",
          model: document.getElementById("tts-model")?.value || "",
          voice: document.getElementById("tts-voice")?.value || "",
        };
        try {
          const fullConfig = (await window.YOY.loadConfig?.()) || {};
          if (!fullConfig.enhanced) fullConfig.enhanced = {};
          fullConfig.enhanced.tts = config;
          assertIpcOk(await window.YOY.saveConfig(fullConfig), "save TTS settings");
          try {
            await window.YOY.qaLogEvent?.(
              "settings_saved",
              { settingsGroup: "tts", keysChanged: Object.keys(config || {}) },
              { process: "renderer" },
            );
          } catch (e) { console.warn("[renderer:enhancement-stt-settings:tts-telemetry]", e); }
          showToast("TTS settings saved!", "success");
          flashSaveButton(event?.target);
          flashKeySaved("tts-apikey");
        } catch (e) {
          showToast("Error saving: " + e.message, "error");
        }
        restoreChatInput();
      }

      async function saveMusicGen() {
        const config = {
          provider: document.getElementById("musicgen-provider").value,
          apiKey: document.getElementById("musicgen-apikey").value,
          model: document.getElementById("musicgen-model").value,
        };
        try {
          const fullConfig = (await window.YOY.loadConfig?.()) || {};
          if (!fullConfig.enhanced) fullConfig.enhanced = {};
          fullConfig.enhanced.musicGen = config;
          assertIpcOk(await window.YOY.saveConfig(fullConfig), "save music generation settings");
          showToast("Music Generation saved!", "success");
          flashSaveButton(event?.target);
          flashKeySaved("musicgen-apikey");
        } catch (e) {
          showToast("Error saving: " + e.message, "error");
        }
        restoreChatInput();
      }
