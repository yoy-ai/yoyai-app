/*
 * enhancement-stt-data.js -- pure-data KB family (AME Cycle 105, 2026-10-20)
 * Byte-verbatim zones extracted from enhancement-stt.js @ 93f77eae:
 *   Z1 lines 23-74:    STT_LANGUAGES (45+ Web Speech languages, emoji flags)
 *   Z2 lines 609-1133: SKILL_PROVIDERS (SKILLS TAB v2 provider/model tables)
 * Load order (index.html, load-bearing): this file loads AFTER
 * enhanced-capabilities.js and BEFORE enhancement-stt-settings.js and
 * enhancement-stt.js -- the head rider "window.SKILL_PROVIDERS =
 * SKILL_PROVIDERS" binds at head load time, so the part global must exist
 * first. Consumers (all call-time): speech-to-text.js showSTTLangPicker
 * (STT_LANGUAGES), capabilities-skills.js + enhanced-functions.js
 * (window.SKILL_PROVIDERS fallback tables).
 * Guard: src/tests/unit/r104-enhancement-stt-data-split.test.js
 */
      const STT_LANGUAGES = [
        { code: "en-US", label: "🇺🇸 English (US)" },
        { code: "en-AU", label: "🇦🇺 English (Australia)" },
        { code: "en-GB", label: "🇬🇧 English (UK)" },
        { code: "zh-CN", label: "🇨🇳 Chinese Mandarin (CN)" },
        { code: "zh-TW", label: "🇹🇼 Chinese Taiwanese (TW)" },
        { code: "zh-HK", label: "🇭🇰 Chinese Cantonese (HK)" },
        { code: "ja-JP", label: "🇯🇵 Japanese" },
        { code: "ko-KR", label: "🇰🇷 Korean" },
        { code: "hi-IN", label: "🇮🇳 Hindi" },
        { code: "ar-SA", label: "🇸🇦 Arabic" },
        { code: "fr-FR", label: "🇫🇷 French" },
        { code: "de-DE", label: "🇩🇪 German" },
        { code: "es-ES", label: "🇪🇸 Spanish (Spain)" },
        { code: "es-MX", label: "🇲🇽 Spanish (Mexico)" },
        { code: "pt-BR", label: "🇧🇷 Portuguese (Brazil)" },
        { code: "pt-PT", label: "🇵🇹 Portuguese (Portugal)" },
        { code: "it-IT", label: "🇮🇹 Italian" },
        { code: "ru-RU", label: "🇷🇺 Russian" },
        { code: "nl-NL", label: "🇳🇱 Dutch" },
        { code: "pl-PL", label: "🇵🇱 Polish" },
        { code: "tr-TR", label: "🇹🇷 Turkish" },
        { code: "th-TH", label: "🇹🇭 Thai" },
        { code: "vi-VN", label: "🇻🇳 Vietnamese" },
        { code: "id-ID", label: "🇮🇩 Indonesian" },
        { code: "ms-MY", label: "🇲🇾 Malay" },
        { code: "fil-PH", label: "🇵🇭 Filipino" },
        { code: "ta-IN", label: "🇮🇳 Tamil" },
        { code: "uk-UA", label: "🇺🇦 Ukrainian" },
        { code: "el-GR", label: "🇬🇷 Greek" },
        { code: "he-IL", label: "🇮🇱 Hebrew" },
        { code: "sv-SE", label: "🇸🇪 Swedish" },
        { code: "da-DK", label: "🇩🇰 Danish" },
        { code: "fi-FI", label: "🇫🇮 Finnish" },
        { code: "nb-NO", label: "🇳🇴 Norwegian" },
        { code: "cs-CZ", label: "🇨🇿 Czech" },
        { code: "ro-RO", label: "🇷🇴 Romanian" },
        { code: "hu-HU", label: "🇭🇺 Hungarian" },
        { code: "af-ZA", label: "🇿🇦 Afrikaans" },
        { code: "sw-KE", label: "🇰🇪 Swahili" },
        // Eastern European extras
        { code: "hr-HR", label: "🇭🇷 Croatian" },
        { code: "bg-BG", label: "🇧🇬 Bulgarian" },
        { code: "sk-SK", label: "🇸🇰 Slovak" },
        { code: "sl-SI", label: "🇸🇮 Slovenian" },
        { code: "lt-LT", label: "🇱🇹 Lithuanian" },
        { code: "lv-LV", label: "🇱🇻 Latvian" },
        { code: "et-EE", label: "🇪🇪 Estonian" },
        // Other
        { code: "ca-ES", label: "🇪🇸 Catalan" },
        { code: "cy-GB", label: "🏴󠁧󠁢󠁷󠁬󠁳󠁿 Welsh" },
      ];

      // SKILLS TAB v2 — SKILL_PROVIDERS + auto-detect (PR #93)
      // ═══════════════════════════════════════════════════════════
      const SKILL_PROVIDERS = {
        search: [
          {
            value: "duckduckgo",
            label: "Built-in Web Search (free)",
            endpoint: "internal",
            keyId: null,
            models: [{ value: "ddg", label: "Built-in" }],
          },
          {
            value: "google",
            label: "Google — Gemini search grounding",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "gemini-2.0-flash", label: "Gemini 2.0 Flash" },
              { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
              { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
            ],
          },
          {
            value: "openai",
            label: "OpenAI — GPT search",
            endpoint: "https://api.openai.com/v1",
            keyId: "openai",
            models: [
              {
                value: "gpt-4o-search-preview",
                label: "GPT-4o Search Preview",
              },
              {
                value: "gpt-4o-mini-search-preview",
                label: "GPT-4o Mini Search Preview",
              },
            ],
          },
          {
            value: "xai",
            label: "xAI Grok — web + X/Twitter search",
            endpoint: "https://api.x.ai/v1",
            keyId: "xai",
            models: [
              { value: "grok-3", label: "Grok 3" },
              { value: "grok-3-mini", label: "Grok 3 Mini" },
            ],
          },
          {
            value: "perplexity",
            label: "Perplexity — Sonar (AI + citations)",
            endpoint: "https://api.perplexity.ai",
            keyId: "perplexity",
            models: [
              { value: "sonar", label: "Sonar" },
              { value: "sonar-pro", label: "Sonar Pro" },
              { value: "sonar-reasoning", label: "Sonar Reasoning" },
              { value: "sonar-reasoning-pro", label: "Sonar Reasoning Pro" },
            ],
          },
          {
            value: "brave",
            label: "Brave Search API",
            endpoint: "https://api.search.brave.com/res/v1/web/search",
            keyId: "brave",
            models: [{ value: "web", label: "Brave Web Search" }],
          },
          {
            value: "serpapi",
            label: "SerpAPI (Google results)",
            endpoint: "https://serpapi.com/search",
            keyId: "serpapi",
            models: [
              { value: "google", label: "Google via SerpAPI" },
              { value: "bing", label: "Bing via SerpAPI" },
            ],
          },
        ],
        imagegen: [
          {
            value: "openai",
            label: "OpenAI — DALL-E",
            endpoint: "https://api.openai.com/v1/images/generations",
            keyId: "openai",
            // Registry truth 2026-11-20: 1.5/1/1-mini shut down; alive set locked by w1110-a135.
            models: [
              { value: "gpt-image-2", label: "GPT Image 2 (recommended)" },
              { value: "gpt-image-2.6-flare", label: "GPT Image 2.6 Flare — latest" },
              { value: "gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst — high quality" },
              { value: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare" },
              { value: "gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst" },
            ],
          },
          {
            value: "google",
            label: "Google — Nano Banana (Gemini Image)",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "gemini-3.1-flash-image", label: "Nano Banana 2 (recommended)" },
              { value: "gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite (fast)" },
              { value: "gemini-3-pro-image", label: "Nano Banana Pro" },
            ],
          },
          {
            value: "xai",
            label: "xAI — Aurora (Grok image gen)",
            endpoint: "https://api.x.ai/v1/images/generations",
            keyId: "xai",
            models: [{ value: "grok-imagine-image-2.0", label: "Grok Imagine Image 2.0" }],
          },
          {
            value: "together",
            label: "Together AI — image models",
            endpoint: "https://api.together.xyz/v1/images/generations",
            keyId: "together",
            models: [
              {
                value: "black-forest-labs/FLUX.1-schnell-Free",
                label: "FLUX Schnell (free)",
              },
              { value: "black-forest-labs/FLUX.1-dev", label: "FLUX Dev" },
            ],
          },
          {
            value: "fal",
            label: "fal.ai — FLUX, SD, Recraft",
            endpoint: "https://fal.run",
            keyId: "fal",
            models: [
              { value: "fal-ai/flux-pro", label: "FLUX Pro" },
              { value: "fal-ai/flux/dev", label: "FLUX Dev" },
              { value: "fal-ai/flux/schnell", label: "FLUX Schnell" },
              { value: "fal-ai/flux-realism", label: "FLUX Realism" },
              {
                value: "fal-ai/stable-diffusion-3.5-large",
                label: "SD 3.5 Large",
              },
              { value: "fal-ai/recraft-v3", label: "Recraft v3" },
            ],
          },
          {
            value: "stability",
            label: "Stability AI — Stable Diffusion",
            endpoint: "https://api.stability.ai/v2beta/stable-image/generate",
            keyId: "stability",
            models: [
              { value: "sd3.5-large", label: "SD 3.5 Large" },
              { value: "sd3.5-large-turbo", label: "SD 3.5 Large Turbo" },
              { value: "sd3-medium", label: "SD3 Medium" },
              { value: "core", label: "Stable Image Core" },
            ],
          },
          {
            value: "replicate",
            label: "Replicate — FLUX, SDXL, others",
            endpoint: "https://api.replicate.com/v1/models",
            keyId: "replicate",
            models: [
              {
                value: "black-forest-labs/flux-schnell",
                label: "FLUX Schnell",
              },
              { value: "stability-ai/sdxl", label: "SDXL" },
              { value: "ideogram-ai/ideogram-v2", label: "Ideogram v2" },
            ],
          },
        ],
        videogen: [
          {
            value: "google",
            label: "Google — Veo (video from text)",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "veo-3.1-generate-preview", label: "Veo 3.1 — video from text (recommended)" },
              { value: "veo-3.1-fast-generate-preview", label: "Veo 3.1 Fast — quicker drafts" },
            ],
          },
          {
            value: "openai",
            label: "OpenAI — Sora (video from text · photo)",
            endpoint: "https://api.openai.com/v1/videos/generations",
            keyId: "openai",
            models: [
              { value: "sora-2", label: "Sora 2 — video from text · photo" },
              { value: "sora-2-pro", label: "Sora 2 Pro — higher fidelity" },
            ],
          },
          {
            value: "fal",
            label: "fal.ai — Kling, Wan, Hunyuan, MiniMax",
            endpoint: "https://fal.run",
            keyId: "fal",
            models: [
              {
                value: "fal-ai/kling-video/v1.6/standard/text-to-video",
                label: "Kling v1.6 Standard — video from text",
              },
              {
                value: "fal-ai/kling-video/v2.1/master/text-to-video",
                label: "Kling v2.1 Master — video from text (premium)",
              },
              {
                value: "fal-ai/kling-video/v2.1/pro/text-to-video",
                label: "Kling v2.1 Pro — video from text",
              },
              {
                value: "fal-ai/kling-video/v2.1/standard/image-to-video",
                label: "Kling v2.1 Standard — video from photo",
              },
              {
                value: "fal-ai/kling-video/v2.1/pro/image-to-video",
                label: "Kling v2.1 Pro — video from photo",
              },
              { value: "fal-ai/wan/v2.1/1.3b", label: "Wan v2.1 — video from text" },
              { value: "fal-ai/hunyuan-video", label: "Hunyuan Video — video from text" },
              { value: "fal-ai/minimax-video", label: "MiniMax Video — video from text" },
            ],
          },
          {
            value: "runway",
            label: "Runway — Gen-3 / Gen-4 (video from text · photo)",
            endpoint: "https://api.dev.runwayml.com/v1",
            keyId: "runway",
            models: [
              { value: "gen4_5", label: "Gen-4.5 — best quality (recommended)" },
              { value: "gen4_turbo", label: "Gen-4 Turbo — video from text · photo" },
              { value: "gen4_standard", label: "Gen-4 Standard" },
            ],
          },
          {
            value: "kling",
            label: "Kling AI (video from text · photo)",
            endpoint: "https://api.klingai.com/v1",
            keyId: "kling",
            models: [
              { value: "kling-v2.0-standard", label: "Kling v2.0 Standard — video from text · photo" },
              { value: "kling-v2.0-pro", label: "Kling v2.0 Pro — video from text · photo" },
            ],
          },
          {
            value: "hailuo",
            label: "Hailuo / MiniMax",
            endpoint: "https://api.minimaxi.chat/v1",
            keyId: "hailuo",
            models: [
              { value: "video-01", label: "MiniMax Video-01 — video from text" },
              { value: "video-01-live2d", label: "Video-01 Live2D — video from photo" },
            ],
          },
        ],
        musicgen: [
          {
            value: "google",
            label: "Google — Lyria",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "lyria-3.5", label: "Lyria 3.5" },
              { value: "lyria-3", label: "Lyria 3" },
            ],
          },
          {
            value: "fal",
            label: "fal.ai — MMAudio, Stable Audio",
            endpoint: "https://fal.run",
            keyId: "fal",
            models: [
              { value: "fal-ai/mmaudio", label: "MMAudio" },
              { value: "fal-ai/stable-audio", label: "Stable Audio" },
              { value: "fal-ai/audiogen", label: "AudioGen" },
            ],
          },
          {
            value: "elevenlabs",
            label: "ElevenLabs — Sound Generation",
            endpoint: "https://api.elevenlabs.io/v1",
            keyId: "elevenlabs",
            models: [
              { value: "sound-generation", label: "Sound Effects / Music Gen" },
            ],
          },
        ],
        tts: [
          {
            value: "edge",
            label: "Edge TTS (built-in · coming soon)",
            endpoint: "local",
            keyId: null,
            models: [{ value: "edge-default", label: "Edge Default Voice" }],
          },
          {
            value: "webspeech",
            label: "Web Speech API (browser built-in)",
            endpoint: "local",
            keyId: null,
            models: [{ value: "webspeech", label: "Browser Default Voice" }],
          },
          {
            value: "openai",
            label: "OpenAI — TTS-1 / TTS-1-HD",
            endpoint: "https://api.openai.com/v1/audio/speech",
            keyId: "openai",
            models: [
              { value: "gpt-4o-mini-tts", label: "GPT-4o mini TTS (recommended)" },
              { value: "tts-1", label: "TTS-1 (fast)" },
              { value: "tts-1-hd", label: "TTS-1-HD (quality)" },
            ],
          },
          {
            value: "google",
            label: "Google — Gemini TTS / Chirp3",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "gemini-2.5-flash-preview-tts", label: "Gemini TTS" },
              { value: "chirp3-hd", label: "Chirp3 HD" },
            ],
          },
          {
            value: "xai",
            label: "xAI — Grok TTS",
            endpoint: "https://api.x.ai/v1/audio/speech",
            keyId: "xai",
            models: [{ value: "grok-tts-1", label: "Grok TTS" }],
          },
          {
            value: "together",
            label: "Together AI — Orpheus / Cartesia",
            endpoint: "https://api.together.xyz/v1/audio/speech",
            keyId: "together",
            models: [
              { value: "cartesia/sonic-2", label: "Cartesia Sonic 2" },
              {
                value: "togethercomputer/Orpheus-3b-0.1-ft-q8_0",
                label: "Orpheus 3B",
              },
            ],
          },
          {
            value: "elevenlabs",
            label: "ElevenLabs — Premium voices",
            endpoint: "https://api.elevenlabs.io/v1/text-to-speech",
            keyId: "elevenlabs",
            models: [
              { value: "eleven-v3", label: "Eleven v3 (latest, most expressive)" },
              {
                value: "eleven_multilingual_v2",
                label: "Multilingual v2 (quality)",
              },
              { value: "eleven_flash_v2_5", label: "Flash v2.5 (ultra fast)" },
            ],
          },
                  {
            value: "minimax",
            label: "MiniMax — Speech-02 (multilingual)",
            endpoint: "https://api.minimax.chat/v1/t2a_v2",
            keyId: "minimax",
            models: [
              { value: "speech-02-hd", label: "Speech-02 HD" },
              { value: "speech-02-turbo", label: "Speech-02 Turbo" },
            ],
          },
],
        stt: [
          {
            value: "edge",
            label: "Edge STT (built-in · coming soon)",
            endpoint: "local",
            keyId: null,
            models: [{ value: "edge-stt", label: "Edge Speech Recognition" }],
          },
          {
            value: "webspeech",
            label: "Web Speech API (browser built-in)",
            endpoint: "local",
            keyId: null,
            models: [
              { value: "webspeech-stt", label: "Browser Speech Recognition" },
            ],
          },
          {
            value: "openai",
            label: "OpenAI — Whisper / GPT transcribe",
            endpoint: "https://api.openai.com/v1/audio/transcriptions",
            keyId: "openai",
            models: [
              { value: "whisper-1", label: "Whisper-1" },
              { value: "gpt-4o-transcribe", label: "GPT-4o Transcribe" },
              {
                value: "gpt-4o-mini-transcribe",
                label: "GPT-4o Mini Transcribe",
              },
            ],
          },
          {
            value: "google",
            label: "Google — Gemini STT / Chirp3",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "gemini-2.0-flash", label: "Gemini 2.0 Flash (audio)" },
              { value: "chirp3-hd", label: "Chirp3 HD" },
            ],
          },
          {
            value: "together",
            label: "Together AI — Whisper Large",
            endpoint: "https://api.together.xyz/v1/audio/transcriptions",
            keyId: "together",
            models: [
              {
                value: "openai/whisper-large-v3-turbo",
                label: "Whisper Large v3 Turbo",
              },
            ],
          },
          {
            value: "elevenlabs",
            label: "ElevenLabs — Scribe",
            endpoint: "https://api.elevenlabs.io/v1/speech-to-text",
            keyId: "elevenlabs",
            models: [
              { value: "scribe_v2", label: "Scribe v2" },
              {
                value: "scribe_v2_realtime",
                label: "Scribe v2 Realtime",
              },
            ],
          },
          {
            value: "deepgram",
            label: "Deepgram — Nova",
            endpoint: "https://api.deepgram.com/v1/listen",
            keyId: "deepgram",
            models: [
              { value: "nova-2", label: "Nova-2 (best accuracy)" },
              { value: "nova-2-general", label: "Nova-2 General" },
              { value: "nova-2-meeting", label: "Nova-2 Meeting" },
            ],
          },
        ],
        vision: [
          {
            value: "openai",
            label: "OpenAI — GPT-4o Vision",
            endpoint: "https://api.openai.com/v1",
            keyId: "openai",
            models: [
              { value: "gpt-4o", label: "GPT-4o (Best Vision)" },
              { value: "gpt-4o-mini", label: "GPT-4o Mini (Fast + Cheap)" },
            ],
          },
          {
            value: "google",
            label: "Google — Gemini Vision",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
              { value: "gemini-2.0-flash", label: "Gemini 2.0 Flash" },
            ],
          },
          {
            value: "anthropic",
            label: "Anthropic — Claude Vision",
            endpoint: "https://api.anthropic.com",
            keyId: "anthropic",
            models: [
              { value: "claude-sonnet-5", label: "Claude Sonnet 5" },
              { value: "claude-haiku-4.5", label: "Claude Haiku 4.5" },
            ],
          },
          {
            value: "zai",
            label: "Z.AI — GLM-4V Plus Vision",
            endpoint: "https://open.bigmodel.cn/api/paas/v4",
            keyId: "zai",
            models: [
              { value: "glm-4v-plus", label: "GLM-4V Plus" },
              { value: "glm-4v-flash", label: "GLM-4V Flash (Free)" },
            ],
          },
          {
            value: "qwen",
            label: "Qwen — QVQ Vision",
            endpoint: "https://dashscope.aliyuncs.com",
            keyId: "qwen",
            models: [
              { value: "qwen-vl-max", label: "Qwen VL Max" },
              { value: "qwen-vl-plus", label: "Qwen VL Plus" },
            ],
          },
        ],
        imageedit: [
          {
            value: "openai",
            label: "OpenAI — GPT Image Edit",
            endpoint: "https://api.openai.com/v1",
            keyId: "openai",
            models: [
              { value: "gpt-image-2", label: "GPT Image 2" },
              { value: "gpt-image-1", label: "GPT Image 1" },
            ],
          },
          {
            value: "google",
            label: "Google — Gemini Image Edit",
            endpoint: "https://generativelanguage.googleapis.com",
            keyId: "google",
            models: [
              { value: "gemini-3.1-flash-image", label: "Nano Banana 2" },
              { value: "gemini-3-pro-image", label: "Nano Banana Pro" },
            ],
          },
          {
            value: "stability",
            label: "Stability AI — SD Edit",
            endpoint: "https://api.stability.ai/v1",
            keyId: "stability",
            models: [
              { value: "stable-image-ultra", label: "Stable Image Ultra" },
            ],
          },
        ],
      };
