// ── Provider key-ID → saved key lookup ──────────────────────────────────
const SK_KEY_ALIASES = {
  openrouter: ["openrouter", "openRouter"],
  google: ["google", "gemini"],
  openai: ["openai", "openAI"],
  xai: ["xai", "x.ai", "grok"],
  perplexity: ["perplexity"],
  together: ["together", "togetherAI"],
  fal: ["fal", "fal.ai"],
  stability: ["stability", "stabilityai"],
  replicate: ["replicate"],
  runway: ["runway", "runwayml"],
  kling: ["kling"],
  hailuo: ["hailuo", "minimax"],
  elevenlabs: ["elevenlabs", "eleven"],
  suno: ["suno"],
  udio: ["udio"],
  brave: ["brave"],
  tavily: ["tavily"],
  serper: ["serper"],
  serpapi: ["serpapi"],
  deepgram: ["deepgram"],
  zai: ["zai", "z.ai", "glm", "zai-coding"],
  anthropic: ["anthropic", "claude"],
  qwen: ["qwen", "dashscope", "alibaba", "model-studio"],
  moonshot: ["moonshot", "kimi"],
  deepseek: ["deepseek"],
  groq: ["groq"],
  cerebras: ["cerebras"],
  doubao: ["doubao", "volcengine", "seedream", "seedance"],
  mistral: ["mistral"],
  cohere: ["cohere"],
};

// ── Provider auto-detect priority per capability ─────────────────────────
// [2026-11-16] deepseek is routed for VISION only, and the reason is measured rather than read.
//
// The official pricing page lists Search & Fetch, OCR, TTS and ASR with per-use prices, so I wired
// deepseek into search/tts/stt on that basis. Eric then made one real call per capability (T2-BI):
//   chat 200, vision 200 (correctly identified a test image), and **search 404, tts 404, asr 404**
//   on both candidate paths; GET /v1/models lists only deepseek-flash and deepseek-v4-pro.
// Those endpoints are not exposed on api.deepseek.com, whatever the price list says. A routing
// entry for them is a green badge that always fails — the exact failure this file keeps guarding
// against — so they are removed. Vision stays: it was verified with a real image.
const SK_AUTO_PRIORITY = {
  search: ["google", "openai", "xai", "zai", "perplexity", "anthropic", "qwen", "brave", "duckduckgo"],
  imagegen: ["openai", "google", "xai", "together", "fal", "stability"],
  videogen: ["google", "fal", "runway", "kling", "minimax"],
  musicgen: ["google", "fal", "elevenlabs"],
  tts: ["openai", "google", "xai", "together", "elevenlabs", "edge", "webspeech"],
  vision: ["openai", "google", "anthropic", "zai", "qwen", "deepseek"],
  // [w1224 2026-12-19] only openai + stability have an ai_edit implementation
  // (creative-image-operations EDIT_CAPABLE); google was listed but never wired.
  imageedit: ["openai", "stability"],
  stt: ["openai", "groq", "google", "together", "elevenlabs", "deepgram", "edge", "webspeech"],
};

// [AME C582] Caps that are manual-only: they never fall back to a chat
// key (see the Video Studio card copy "does not fall back to your main
// chat key"). Declared once, used by skBuildAutoChain + the badge suffix.
const SK_MANUAL_CAPS = new Set(["videogen", "videoedit", "i2v"]);

// ── Providers whose ENTIRE product is the capability ─────────────────────
// Why this exists: a saved key only proves entitlement when the provider sells that product and
// nothing else. A fal key IS a video-generation key, so auto-detecting videogen from it is safe and
// is what the user expects. A Google or OpenAI chat key is NOT proof of video entitlement — those
// providers sell video on a separate product line — so a chat key must never light up a video
// badge. This distinction is what the old blanket manual-only guard was approximating; encoding it
// per provider lets the safe cases auto-detect while keeping the unsafe ones barred.
const SK_PRODUCT_ONLY = {
  videogen: ["fal", "runway", "kling", "minimax", "luma", "haiper", "pika", "replicate"],
  videoedit: ["fal", "runway", "replicate"],
  i2v: ["fal", "runway", "kling", "luma"],
  musicgen: ["suno", "udio", "elevenlabs", "fal"],
  imagegen: ["stability", "fal", "together", "replicate"],
  imageedit: ["stability", "fal", "replicate"],
  tts: ["elevenlabs", "deepgram"],
  stt: ["deepgram", "elevenlabs"],
};
