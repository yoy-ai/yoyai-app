/**
 * FirstRunSetup — Guides new users to set up their free local AI
 *
 * On first launch, YOY checks if any AI is configured.
 * If not, presents the local-first option prominently.
 */

class FirstRunSetup {
  constructor(config) {
    // config: { ollamaBridge, configStore }
    this.ollamaBridge = config.ollamaBridge || null;
    this.configStore = config.configStore || null;
    this.userDataPath = config.userDataPath || "./user_memories";
  }

  /**
   * Check if setup is needed
   * @returns {Promise<{needsSetup: boolean, hasLocalAI: boolean, hasCloudAI: boolean}>}
   */
  async check() {
    // Check config for any AI configuration
    let hasLocalAI = false;
    let hasCloudAI = false;

    if (this.configStore) {
      const config = this.configStore.getConfig();

      // Check for local model config
      if (config.localModel || config.ollamaModel) {
        hasLocalAI = true;
      }

      // Check for cloud API keys
      if (config.openaiApiKey || config.anthropicApiKey || config.minimaxApiKey) {
        hasCloudAI = true;
      }
    }

    // If no AI configured, setup is needed
    const needsSetup = !hasLocalAI && !hasCloudAI;

    return {
      needsSetup,
      hasLocalAI,
      hasCloudAI,
    };
  }

  /**
   * Run the local AI setup flow — Wave 9: Qwen2.5 default (29+ languages, global product)
   * @param {function} onProgress - Progress callback({ step, status, model, downloadSize, autoUpgrade })
   * @returns {Promise<{success: boolean, model: string|null, tier: string, error: string|null}>}
   */
  async runLocalSetup(onProgress) {
    if (!this.ollamaBridge) {
      return { success: false, model: null, tier: null, error: "OllamaBridge not initialized" };
    }

    try {
      // Step 1: Detect hardware FIRST — determines which Qwen2.5 model to use
      if (onProgress) onProgress({ step: "detecting_hardware", status: "Checking your system..." });

      const hardware = await this.ollamaBridge.detectHardware();
      const recommendation = this.ollamaBridge.getRecommendedModel(hardware);

      if (onProgress)
        onProgress({
          step: "hardware_detected",
          status: hardware.autoUpgrade
            ? `✨ ${hardware.totalRamGB}GB RAM detected — downloading Qwen2.5-7B (best quality)`
            : `${hardware.totalRamGB}GB RAM detected — downloading Qwen2.5-3B`,
          model: recommendation.model,
          downloadSize: recommendation.downloadSize,
          autoUpgrade: hardware.autoUpgrade,
          lowRamWarning: recommendation.lowRamWarning || null,
        });

      // Step 2: Check if Ollama is running
      if (onProgress) onProgress({ step: "checking_ollama", status: "Starting local AI runtime..." });

      const ollamaStatus = await this.ollamaBridge.isAvailable();
      if (!ollamaStatus.available) {
        return {
          success: false,
          model: null,
          tier: null,
          error: "Local AI runtime not available. Please ensure Ollama is installed. Visit https://ollama.ai",
        };
      }

      if (onProgress)
        onProgress({
          step: "ollama_ready",
          status: `Local AI runtime ready (v${ollamaStatus.version || "?"})`,
        });

      // Step 3: Check if Qwen2.5 model already installed
      if (onProgress)
        onProgress({
          step: "checking_model",
          status: `Checking for ${recommendation.model}...`,
        });

      const hasModel = await this.ollamaBridge.hasModel(recommendation.model);

      if (hasModel) {
        if (onProgress)
          onProgress({
            step: "model_ready",
            status: `${recommendation.model} already installed — skipping download`,
          });
      } else {
        // Step 4: Download Qwen2.5
        if (onProgress)
          onProgress({
            step: "pulling_model",
            status: `Downloading ${recommendation.model} (${recommendation.downloadSize}) — one time only...`,
            progress: 0,
          });

        const pullResult = await this.ollamaBridge.pullModel(recommendation.model, (progress) => {
          if (onProgress)
            onProgress({
              step: "pulling_model",
              status: `Downloading ${recommendation.model} (${recommendation.downloadSize})...`,
              progress,
            });
        });

        if (!pullResult.success) {
          return {
            success: false,
            model: null,
            tier: null,
            error: pullResult.error || `Failed to download ${recommendation.model}`,
          };
        }
      }

      // Step 5: Save to config
      if (onProgress) onProgress({ step: "saving_config", status: "Saving your AI configuration..." });

      if (this.configStore) {
        this.configStore.updateConfig({
          provider: "ollama",
          model: recommendation.model,
          localModel: recommendation.model,
          localTier: recommendation.tier,
          qwenVersion: recommendation.model.includes("7b") ? "7b" : "3b",
        });
      }

      if (onProgress)
        onProgress({
          step: "complete",
          status: `✅ Your AI is ready — ${recommendation.model} (${recommendation.languages} languages)`,
          model: recommendation.model,
          tier: recommendation.tier,
        });

      return { success: true, model: recommendation.model, tier: recommendation.tier, error: null };
    } catch (error) {
      return { success: false, model: null, tier: null, error: error.message };
    }
  }

  /**
   * Returns user-facing welcome + setup message.
   * Updated for Wave 9 — Qwen2.5 multilingual story.
   * @returns {string}
   */
  getSetupMessage() {
    return `Welcome to YOY — You Own Your AI.

Your AI is ready to set up. No account. No subscription. No data leaves your device.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🌍 SET UP YOUR FREE LOCAL AI
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

YOY will download Qwen2.5 — a free, multilingual AI that runs entirely on your computer.
Supports 29+ languages. Works offline. Zero ongoing cost.

• 16GB+ RAM → Qwen2.5-7B downloaded automatically (best quality)
• 8GB RAM   → Qwen2.5-3B (fast + capable, ~2GB one-time download)

[Set Up My Free AI →]

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚡ I ALREADY HAVE AN API KEY
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Connect OpenAI, Anthropic, Google or any other provider.
YOY works with your existing keys — local AI still runs as a backup.

[Add My API Key →]
`;
  }

  /**
   * Get setup status message
   * @returns {string}
   */
  async getStatusMessage() {
    // [RUNTIM-12 2026-10-15] check() is async — calling without await returned a
    // Promise, so status.needsSetup was always undefined and the setup message
    // showed even when AI was fully configured.
    const status = await this.check();

    if (!status.needsSetup) {
      if (status.hasLocalAI) {
        return "✅ Local AI is configured and ready";
      } else if (status.hasCloudAI) {
        return "✅ Cloud AI is configured";
      }
    }

    return this.getSetupMessage();
  }

  /**
   * Quick setup for testing (uses phi3:mini regardless of hardware)
   * @returns {Promise<{success: boolean, model: string|null, error: string|null}>}
   */
  async quickSetup() {
    if (!this.ollamaBridge) {
      return { success: false, model: null, error: "OllamaBridge not initialized" };
    }

    try {
      // Quick check
      const ollamaStatus = await this.ollamaBridge.isAvailable();
      if (!ollamaStatus.available) {
        return { success: false, model: null, error: "Ollama not running" };
      }

      // Check for phi3:mini
      const hasModel = await this.ollamaBridge.hasModel("phi3:mini");

      if (!hasModel) {
        const pullResult = await this.ollamaBridge.pullModel("phi3:mini");
        // A failed download must not be reported as a ready local model.
        if (pullResult && pullResult.success === false) {
          return { success: false, model: null, error: pullResult.error || "Failed to download phi3:mini" };
        }
      }

      // Save config
      if (this.configStore) {
        this.configStore.updateConfig({
          provider: "ollama",
          model: "phi3:mini",
          localModel: "phi3:mini",
        });
      }

      return { success: true, model: "phi3:mini", error: null };
    } catch (error) {
      return { success: false, model: null, error: error.message };
    }
  }
}

module.exports = { FirstRunSetup };
