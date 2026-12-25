/**
 * enhanced-capabilities.js — ENHANCED CAPABILITIES tail of email-lang-lists.js
 * Split verbatim at pinned line 1144 (AME Cycle 17, 2026-10-18, pin d2c7f033).
 * Contents: openExternal, filterModelsForCapability, SKILL_PROVIDER_MODELS
 * registry, _enhanceSkillsFromRegistry (with DOM-ready auto-run), and the two
 * window-export rider blocks.
 * Load order (defer chain): email-lang-lists.js then this file then
 * enhancement-stt.js — the export riders bind head functions at load time via
 * global lexical scope, so this file MUST stay after email-lang-lists.js.
 * Consumers of SKILL_PROVIDER_MODELS (enhancement-stt.js, api-keys.js) call it
 * at runtime post-DOMContentLoaded — unchanged semantics.
 */
// ============ ENHANCED CAPABILITIES FUNCTIONS ============

// Open external URL in default browser
function openExternal(url) {
  if (window.YOY?.openExternal) {
    window.YOY.openExternal(url);
  } else {
    // Fallback for browser testing
    window.open(url, "_blank");
  }
  return false;
}

function filterModelsForCapability(capabilityId, models) {
  return (models || []).filter((m) => {
    const placement = m.uiPlacement || {};
    if (capabilityId === "imggen") return placement.imageGenSelectable === true;
    if (capabilityId === "videogen") return placement.videoGenSelectable === true;
    if (capabilityId === "vision") return placement.visionSelectable === true;
    if (capabilityId === "tts") return placement.ttsSelectable === true;
    if (capabilityId === "stt") return placement.sttSelectable === true;
    if (capabilityId === "musicgen") return placement.musicGenSelectable === true;
    return true;
  });
}

// Master function to update models for a capability

// ══════════════════════════════════════════════════════════════════════════
// SKILL PROVIDER MODELS — openai imagegen bucket = registry alive set (2026-11-20)
// Maps: capability → provider → [ {value, label} ]
// Only lists models relevant to that skill function.
// ══════════════════════════════════════════════════════════════════════════
const SKILL_PROVIDER_MODELS = {
  imagegen: {
    openai: [
      // Registry truth: runtime registry src/ai/ai-model-registry.json v5.9.18 (audited 2026-12-13) has
      // exactly ONE alive OpenAI image model. gpt-image-1 shut down 2026-11-07, dall-e-3 removed
      // 2026-05-12, dall-e-2 never served, and gpt-image-2.5/2.6 flare+sunburst are NOT in the audited
      // registry at all — they only ever existed in the legacy duplicate copy, so they were dead options
      // (2.6-flare was even starred "Recommended"). Locked by w1110-a135 G1/G2/G3/G5 vs the runtime registry.
      { value: "gpt-image-2", label: "GPT Image 2 — Recommended" },
    ],
    fal: [
      {
        value: "fal-ai/flux-pro/v1.1-ultra",
        label: "⭐ FLUX Pro 1.1 Ultra — Highest quality (Recommended)",
      },
      {
        value: "fal-ai/flux-pro/v1.1",
        label: "FLUX Pro 1.1 — Best quality",
      },
      {
        value: "fal-ai/flux/schnell",
        label: "FLUX Schnell — Fast & low cost",
      },
      { value: "fal-ai/flux/dev", label: "FLUX Dev — Open source" },
      {
        value: "fal-ai/flux-kontext/dev",
        label: "FLUX Kontext Dev — Image editing",
      },
      {
        value: "fal-ai/flux-kontext/max",
        label: "FLUX Kontext Max — Advanced editing",
      },
      {
        value: "fal-ai/stable-diffusion-xl-base-1-0",
        label: "SDXL Base 1.0",
      },
      {
        value: "fal-ai/stable-diffusion-v3-medium",
        label: "SD 3 Medium",
      },
      { value: "fal-ai/aura-flow", label: "AuraFlow — Open alternative" },
      {
        value: "fal-ai/pixart-sigma",
        label: "PixArt-Σ — High resolution",
      },
    ],
    stability: [
      {
        value: "sd3.5-large",
        label: "⭐ SD 3.5 Large — Best quality (Recommended)",
      },
      {
        value: "sd3.5-large-turbo",
        label: "SD 3.5 Large Turbo — Fast, no CFG",
      },
      { value: "sd3.5-medium", label: "SD 3.5 Medium — Balanced" },
      {
        value: "stable-image-ultra",
        label: "Stable Image Ultra — Premium ($0.14/image)",
      },
      {
        value: "stable-image-core",
        label: "Stable Image Core — Fast ($0.03/image)",
      },
      { value: "sd3-large", label: "SD 3 Large" },
      { value: "sd3-medium", label: "SD 3 Medium" },
    ],
    google: [
      {
        value: "imagen-3.0-generate-002",
        label: "⭐ Imagen 3 (Recommended)",
      },
      {
        value: "imagen-2.0-generate-001",
        label: "Imagen 2 — Previous gen",
      },
    ],
    together: [
      {
        value: "black-forest-labs/FLUX.1-schnell-Free",
        label: "⭐ FLUX.1 Schnell Free — Fastest (Recommended)",
      },
      {
        value: "black-forest-labs/FLUX.1.1-pro",
        label: "FLUX.1.1 Pro — Best quality",
      },
      {
        value: "black-forest-labs/FLUX.1-schnell",
        label: "FLUX.1 Schnell — Fast",
      },
      {
        value: "black-forest-labs/FLUX.1-dev",
        label: "FLUX.1 Dev — Open source",
      },
      {
        value: "stabilityai/stable-diffusion-xl-base-1.0",
        label: "SDXL 1.0",
      },
      {
        value: "stabilityai/stable-diffusion-3-medium-diffusers",
        label: "SD 3 Medium",
      },
    ],
    replicate: [
      {
        value: "black-forest-labs/flux-1.1-pro-ultra",
        label: "⭐ FLUX 1.1 Pro Ultra — Highest quality (Recommended)",
      },
      {
        value: "black-forest-labs/flux-1.1-pro",
        label: "FLUX 1.1 Pro — High quality",
      },
      {
        value: "black-forest-labs/flux-schnell",
        label: "FLUX Schnell — Fast & cheap",
      },
      {
        value: "black-forest-labs/flux-dev",
        label: "FLUX Dev — Open source",
      },
      {
        value: "stability-ai/stable-diffusion-3.5-large",
        label: "SD 3.5 Large",
      },
      { value: "stability-ai/sdxl", label: "SDXL 1.0" },
      {
        value: "ideogram-ai/ideogram-v2",
        label: "Ideogram v2 — Typography",
      },
      {
        value: "recraft-ai/recraft-v3",
        label: "Recraft v3 — Vector & design",
      },
    ],
    ideogram: [
      { value: "V_2", label: "⭐ Ideogram v2 (Recommended)" },
      { value: "V_2_TURBO", label: "v2 Turbo — Faster" },
    ],
    leonardo: [
      {
        value: "6bef9f1b-29cb-40c7-b9df-32b51c1f67d3",
        label: "Leonardo Diffusion XL",
      },
      {
        value: "b24e16ff-06e3-43eb-8d33-4416c2d75876",
        label: "Leonardo Lightning XL — Fast",
      },
    ],
    midjourney: [{ value: "6", label: "Midjourney v6 (API via proxy)" }],
  },

  videogen: {
    runway: [
      {
        value: "gen4_5",
        label: "⭐ Gen 4.5 — Latest (Recommended)",
      },
      { value: "gen4_turbo", label: "Gen 4 Turbo — Faster" },
    ],
    // Registry truth (ai-model-registry.json, audited 2026-12-15): sora-2 / sora-2-pro are
    // hidden/retired (D41-F001) and the sora-1 era was removed — there are NO selectable
    // OpenAI video models. Offering them produced 404s for every user, so keep the bucket empty.
    openai: [],
    fal: [
      {
        value: "fal-ai/hunyuan-video",
        label: "⭐ HunyuanVideo — Open source",
      },
      { value: "fal-ai/cogvideox-5b", label: "CogVideoX 5B" },
      {
        value: "fal-ai/wan/v2.1/1.3b",
        label: "Wan v2.1 1.3B — Fast & cheap",
      },
      { value: "fal-ai/ltx-video", label: "LTX Video — Realtime" },
    ],
    minimax: [
      { value: "video-01", label: "⭐ MiniMax Video 01 (Recommended)" },
      { value: "video-01-live2", label: "Video 01 Live2 — With motion" },
    ],
    google: [{ value: "veo-3.1-generate-preview", label: "⭐ Veo 3.1 (Recommended)" }],
    kling: [
      { value: "kling-v1-5", label: "⭐ Kling v1.5 — High quality" },
      { value: "kling-v1", label: "Kling v1 — Standard" },
    ],
    luma: [{ value: "dream-machine", label: "Dream Machine" }],
    pika: [{ value: "pika-1.5", label: "Pika 1.5" }],
    replicate: [
      { value: "minimax/video-01", label: "MiniMax Video 01" },
      { value: "tencent/hunyuan-video", label: "HunyuanVideo" },
      { value: "wan-video/wan2.1-t2v-480p", label: "Wan 2.1 480p" },
    ],
  },

  tts: {
    webspeech: [],
    elevenlabs: [
      {
        value: "eleven_multilingual_v2",
        label: "⭐ Multilingual v2 — Best quality (Recommended)",
      },
      {
        value: "eleven_flash_v2_5",
        label: "Flash v2.5 — Ultra-fast, low latency",
      },
      {
        value: "eleven_turbo_v2_5",
        label: "Turbo v2.5 — Fast & high quality",
      },
      {
        value: "eleven_monolingual_v1",
        label: "Monolingual v1 — English only",
      },
    ],
    openai: [
      {
        value: "gpt-4o-mini-tts",
        label: "⭐ GPT-4o Mini TTS — Expressive, latest (Recommended)",
      },
      { value: "tts-1-hd", label: "TTS-1 HD — High quality" },
      { value: "tts-1", label: "TTS-1 — Standard, fastest" },
    ],
    minimax: [
      { value: "speech-02-hd", label: "⭐ Speech 02 HD (Recommended)" },
      { value: "speech-01-turbo", label: "Speech 01 Turbo — Fast" },
    ],
    google: [
      {
        value: "chirp3-hd",
        label: "⭐ Chirp 3 HD — Ultra-realistic (Recommended)",
      },
      { value: "chirp3", label: "Chirp 3 — Next gen TTS" },
      { value: "studio", label: "Studio — Premium voices" },
      { value: "neural2", label: "Neural2 — Natural voices" },
      { value: "standard", label: "Standard — Free tier" },
      { value: "wavenet", label: "WaveNet — Classic natural" },
    ],
    azure: [],
  },

  stt: {
    webspeech: [],
    openai: [
      {
        value: "whisper-1",
        label: "⭐ Whisper-1 — Best accuracy (Recommended)",
      },
      {
        value: "gpt-4o-transcribe",
        label: "GPT-4o Transcribe — Latest, highest accuracy",
      },
      {
        value: "gpt-4o-mini-transcribe",
        label: "GPT-4o Mini Transcribe — Fast & cheap",
      },
    ],
    groq: [
      {
        value: "whisper-large-v3",
        label: "⭐ Whisper Large v3 — Best accuracy (Recommended)",
      },
      {
        value: "distil-whisper-large-v3-en",
        label: "Distil Whisper — Fast English-only",
      },
    ],
    deepgram: [
      {
        value: "nova-2",
        label: "⭐ Nova 2 — Best accuracy (Recommended)",
      },
      { value: "nova-2-meeting", label: "Nova 2 Meeting — For meetings" },
      { value: "enhanced", label: "Enhanced — Previous gen" },
      { value: "base", label: "Base — Fastest & cheapest" },
    ],
    assemblyai: [
      { value: "best", label: "⭐ Best (Recommended)" },
      { value: "nano", label: "Nano — Fast & cheap" },
    ],
    google: [
      {
        value: "latest_long",
        label: "⭐ Latest Long — Best for long audio (Recommended)",
      },
      { value: "latest_short", label: "Latest Short — Short clips" },
    ],
    azure: [],
  },

  musicgen: {
    elevenlabs: [
      {
        value: "sound-generation",
        label: "⭐ Sound Effects / Music (Recommended)",
      },
    ],
    suno: [
      {
        value: "chirp-v4",
        label: "⭐ Suno v4 — Best quality (Recommended)",
      },
      { value: "chirp-v3-5", label: "Suno v3.5 — Stable" },
      { value: "chirp-v3-0", label: "Suno v3 — Classic" },
    ],
    udio: [
      {
        value: "udio130",
        label: "⭐ Udio 130 steps — Best quality (Recommended)",
      },
      { value: "udio32", label: "Udio 32 steps — Fast" },
    ],
    fal: [
      {
        value: "fal-ai/stable-audio",
        label: "⭐ Stable Audio — Up to 47s (Recommended)",
      },
      { value: "fal-ai/musicgen-large", label: "MusicGen Large" },
      { value: "fal-ai/ace-step", label: "ACE-Step — Lyric-to-song" },
    ],
    replicate: [
      {
        value: "meta/musicgen:large",
        label: "⭐ MusicGen Large (Recommended)",
      },
      { value: "meta/musicgen:stereo-large", label: "MusicGen Stereo" },
      {
        value: "stackadoc/stable-audio-open",
        label: "Stable Audio Open",
      },
    ],
  },
};

// ── Registry Enhancer for SKILL_PROVIDER_MODELS (Wave 3) ──────────
// Dynamically merges specialized models (imagegen, videogen, TTS, STT, musicgen)
// from ai-model-registry.json into the hardcoded SKILL_PROVIDER_MODELS.
// Registry is the single source of truth; hardcoded entries are fallback.
async function _enhanceSkillsFromRegistry() {
  try {
    if (!window.YOY?.registry?.getAllVisible) return;
    const regModels = await window.YOY.registry.getAllVisible();
    const truth = {}; // [surface\\0prov] → registry ids
    if (!regModels || regModels.length === 0) return;
    // Map registry categories → SKILL_PROVIDER_MODELS surfaces. [2026-12-23 D42-F002] registry writes *_generation.
    const catToSurface = {
      image: "imagegen",
      imagegen: "imagegen",
      video: "videogen",
      videogen: "videogen",
      tts: "tts",
      audio: "tts",
      stt: "stt",
      transcription: "stt",
      music: "musicgen",
      musicgen: "musicgen",
    };
    for (const m of regModels) {
      const cats = m.categories || [],
        prov = m.provider || (m.id || "").split("/")[0];
      for (const cat of cats) {
        const surface = catToSurface[cat.toLowerCase().replace(/_generation$/, "")] || catToSurface[cat];
        if (!surface) continue;
        const S = (SKILL_PROVIDER_MODELS[surface] ||= {});
        const k = surface + "|" + prov,
          L = (S[prov] ||= []);
        if (!truth[k]) truth[k] = L.length = 0; // registry is the only truth
        const modelId = m.id || m.providerModelId;

        // Skip if already present (dedup by value)
        if (L.some((e) => e.value === modelId)) continue;

        const costLabel = m.costTier ? " · " + m.costTier : "",
          rf = m.riskFlags || [];
        const riskSuffix = rf.includes("deprecated") ? " ⛔ Retired" : rf.includes("retiring") ? " ⚠️ Retiring" : "";
        L.push({
          value: modelId,
          label: (m.label || modelId) + costLabel + riskSuffix,
          riskFlags: rf,
        });
      }
    }
  } catch (e) {
    console.log("[Registry Skills] Enhance skipped:", e.message);
  }
}

// Auto-run after DOM ready
if (document.readyState !== "loading") {
  _enhanceSkillsFromRegistry();
} else {
  document.addEventListener("DOMContentLoaded", () => _enhanceSkillsFromRegistry());
}

// ── Window exports for HTML onclick access ──
window.closeResetGate = closeResetGate;
window.editCurrentChannel = editCurrentChannel;
window.kbAddPath = kbAddPath;
window.kbCloseSourceDetail = kbCloseSourceDetail;
window.kbOpenSourceFolder = kbOpenSourceFolder;
window.kbScanNow = kbScanNow;
window.kbScanSource = kbScanSource;
window.openExternal = openExternal;
window.openMemoryFolder = openMemoryFolder;
window.openResetGate = openResetGate;
window.toggleChannelCard = toggleChannelCard;
window.toggleKbSkipped = toggleKbSkipped;
window.loadMemoryStats = loadMemoryStats;

// ── Auto-export to window (for cross-file scope sharing) ──
window._prefillProviderSimple = _prefillProviderSimple;
window._renderSourceFiles = _renderSourceFiles;
window._sanitizeTTSText = _sanitizeTTSText;
window.browseDataPath = browseDataPath;
window.checkLocalAIStatus = checkLocalAIStatus;
window.collapseChannelCard = collapseChannelCard;
window.filterModelsForCapability = filterModelsForCapability;
window.kbFilterSourceFiles = kbFilterSourceFiles;
window.kbRemovePath = kbRemovePath;
window.kbShowSourceDetail = kbShowSourceDetail;
window.loadKbStatus = loadKbStatus;
window.loadSpeechLanguage = loadSpeechLanguage;
window.onResetInputChange = onResetInputChange;
window.openWorkspaceFolder = openWorkspaceFolder;
window.populateFailoverDropdowns = populateFailoverDropdowns;
window.saveEmail = saveEmail;
window.saveFailoverPrefs = saveFailoverPrefs;
window.saveSpeechLanguage = saveSpeechLanguage;
window.selectChinaApp = selectChinaApp;
window.stripForSpeech = stripForSpeech;
window.timeAgo = timeAgo;
