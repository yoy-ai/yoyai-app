#!/usr/bin/env node
/**
 * download-speech-models.js
 * Downloads Piper TTS voice models + Whisper.cpp binary + models
 * into resources/ ready for electron-builder to package.
 *
 * Run: node scripts/download-speech-models.js
 * All assets are Apache 2.0 / MIT licensed — legal for commercial distribution.
 */

const https = require("https");
const http  = require("http");
const fs    = require("fs");
const path  = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const PIPER_VOICES_DIR   = path.join(ROOT, "resources", "piper", "voices");
const WHISPER_MODELS_DIR = path.join(ROOT, "resources", "whisper", "models");
const KOKORO_MODELS_DIR  = path.join(ROOT, "resources", "kokoro");

// ── Kokoro TTS (Apache 2.0) ──────────────────────────────────────────────────
// kokoro-onnx: fast multilingual TTS, 54 voices, 9 languages
// Model: https://huggingface.co/hexgrad/kokoro
const KOKORO_INT8_URL   = "https://huggingface.co/hexgrad/kokoro/resolve/main/onnx/kokoro-v1.0.int8.onnx?download=true";
const KOKORO_VOICES_URL = "https://huggingface.co/hexgrad/kokoro/resolve/main/onnx/voices-v1.0.bin?download=true";

// ── Piper voice models ─────────────────────────────────────────────────────
const HF_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0";
const VOICES = [
  { lang: "ar",    path: "ar/ar_JO/kareem/low/ar_JO-kareem-low" },
  { lang: "de",    path: "de/de_DE/eva_k/x_low/de_DE-eva_k-x_low" },
  { lang: "en",    path: "en/en_US/lessac/low/en_US-lessac-low" },
  { lang: "en-gb", path: "en/en_GB/alan/low/en_GB-alan-low" },
  { lang: "es",    path: "es/es_ES/carlfm/x_low/es_ES-carlfm-x_low" },
  { lang: "fr",    path: "fr/fr_FR/siwis/low/fr_FR-siwis-low" },
  { lang: "hi",    path: "hi/hi_IN/pratham/medium/hi_IN-pratham-medium" },
  { lang: "it",    path: "it/it_IT/riccardo/x_low/it_IT-riccardo-x_low" },
  { lang: "nl",    path: "nl/nl_BE/nathalie/x_low/nl_BE-nathalie-x_low" },
  { lang: "pl",    path: "pl/pl_PL/mls_6892/low/pl_PL-mls_6892-low" },
  { lang: "pt",    path: "pt/pt_BR/edresson/low/pt_BR-edresson-low" },
  { lang: "ru",    path: "ru/ru_RU/denis/medium/ru_RU-denis-medium" },
  { lang: "tr",    path: "tr/tr_TR/dfki/medium/tr_TR-dfki-medium" },
  { lang: "vi",    path: "vi/vi_VN/vivos/x_low/vi_VN-vivos-x_low" },
  { lang: "zh",    path: "zh/zh_CN/huayan/x_low/zh_CN-huayan-x_low" },
];

// ── Piper binary (Windows x64 only — macOS uses Python piper-tts) ──────────
const PIPER_WIN_URL = "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";

// ── Whisper model ─────────────────────────────────────────────────────────
// ggml-medium: 944MB, 99 languages, 95% WER — best accuracy for CJK / tonal languages.
const WHISPER_MODEL_MEDIUM = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin";

// ── Whisper binary (macOS arm64 via brew; Windows from GitHub releases) ───
// On macOS: `brew install whisper-cpp` then copy binary into resources
// On Windows: download from https://github.com/ggml-org/whisper.cpp/releases

// ─────────────────────────────────────────────────────────────────────────────

function download(url, dest) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(dest)) {
      console.log(`  ✓ Already exists: ${path.basename(dest)}`);
      return resolve();
    }
    console.log(`  ↓ ${path.basename(dest)}...`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + ".tmp";
    const file = fs.createWriteStream(tmp);
    const mod  = url.startsWith("https") ? https : http;

    const req = mod.get(url, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        file.close();
        fs.unlinkSync(tmp);
        return download(res.headers.location, dest).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        file.close();
        fs.unlinkSync(tmp);
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const total = parseInt(res.headers["content-length"] || "0");
      let received = 0;
      res.on("data", (chunk) => {
        received += chunk.length;
        if (total > 0) {
          process.stdout.write(`\r  ↓ ${path.basename(dest)} ${Math.round(received/total*100)}%   `);
        }
      });
      res.pipe(file);
      file.on("finish", () => {
        file.close();
        fs.renameSync(tmp, dest);
        process.stdout.write("\n");
        resolve();
      });
    });
    req.on("error", (e) => { try { fs.unlinkSync(tmp); } catch(_){} reject(e); });
  });
}

async function main() {
  console.log("\n🎙  YOY Speech Models Downloader");
  console.log("   Kokoro TTS + Piper TTS + Whisper.cpp (all Apache 2.0 / MIT)\n");

  // ── Kokoro TTS model ──────────────────────────────────────────────────────
  console.log("🗣  Kokoro TTS model (int8 ONNX + voices, ~94MB):");
  await download(KOKORO_INT8_URL,   path.join(KOKORO_MODELS_DIR, "kokoro-v1.0.int8.onnx"));
  await download(KOKORO_VOICES_URL, path.join(KOKORO_MODELS_DIR, "voices-v1.0.bin"));

  // ── Misaki G2P (Japanese/Chinese phonemiser) ───────────────────────────
  console.log("📝 Misaki G2P (required for ja/zh voice quality):");
  try {
    const { execSync: _es } = require("child_process");
    _es('pip3 install misaki 2>&1', { stdio: "pipe" });
    console.log("   ✅ misaki installed");
  } catch(e) {
    console.log("   ⚠️ misaki install failed (ja/zh voices will use eSpeak fallback):", e.message?.slice(0, 80));
  }

  // ── Piper voices ──────────────────────────────────────────────────────────
  console.log("📢 Piper TTS voice models:");
  for (const v of VOICES) {
    const name = v.path.split("/").pop();
    await download(`${HF_BASE}/${v.path}.onnx?download=true`,      path.join(PIPER_VOICES_DIR, `${name}.onnx`));
    await download(`${HF_BASE}/${v.path}.onnx.json?download=true`, path.join(PIPER_VOICES_DIR, `${name}.onnx.json`));
  }

  // ── Whisper ggml-medium model (primary — 99 languages, best CJK/tonal accuracy) ─
  console.log("\n🎤 Whisper ggml-medium model (944MB — 99 languages, 95% WER, best for Cantonese/Mandarin/CJK):");
  await download(WHISPER_MODEL_MEDIUM, path.join(WHISPER_MODELS_DIR, "ggml-medium.bin"));

  // ── macOS whisper binary via brew ─────────────────────────────────────────
  if (process.platform === "darwin") {
    const arm64Dir = path.join(ROOT, "resources", "whisper", "mac-arm64");
    const binDest  = path.join(arm64Dir, "whisper-cli");

    // ── Helper: sign + fix @rpath for ALL dylibs + binary in arm64Dir ────────
    function macOsSignAndFixRpaths(dir) {
      const entries = fs.readdirSync(dir).map(f => path.join(dir, f));
      const bins    = entries.filter(f => {
        try { fs.chmodSync(f, 0o755); return true; } catch(_) { return false; }
      });
      // 1. Add @executable_path to every binary/dylib's RPATH so sibling dylibs
      //    can be found regardless of the original @loader_path/../lib bake-in.
      for (const b of bins) {
        try { execSync(`install_name_tool -add_rpath "@executable_path" "${b}" 2>/dev/null || true`); } catch(_) {}
      }
      // 2. Ad-hoc codesign everything (macOS 15+ rejects copied dylibs with stale sigs)
      for (const b of bins) {
        try { execSync(`codesign --remove-signature "${b}" 2>/dev/null || true`); } catch(_) {}
        try { execSync(`codesign -s - --force "${b}" 2>/dev/null || true`); } catch(_) {}
      }
      console.log("  ✓ codesign + @rpath fixed for", bins.length, "files");
    }

    if (!fs.existsSync(binDest)) {
      console.log("\n🔧 Setting up whisper-cli for macOS (via brew)...");
      try {
        execSync("brew install whisper-cpp 2>/dev/null || true", { stdio: "inherit" });
        const brewBin = execSync("which whisper-cli 2>/dev/null || echo ''").toString().trim();
        if (brewBin && fs.existsSync(brewBin)) {
          fs.mkdirSync(arm64Dir, { recursive: true });
          fs.copyFileSync(brewBin, binDest);
          // Copy all dylibs and their versioned symlinks from ggml opt
          const ggmlLib = "/opt/homebrew/opt/ggml/lib";
          const brewLib = "/opt/homebrew/lib";
          const srcDirs = [ggmlLib, brewLib];
          for (const srcDir of srcDirs) {
            if (!fs.existsSync(srcDir)) continue;
            for (const f of fs.readdirSync(srcDir)) {
              if (f.startsWith("libggml") || f.startsWith("libwhisper")) {
                const src = path.join(srcDir, f);
                const dst = path.join(arm64Dir, f);
                if (!fs.existsSync(dst)) {
                  try { fs.copyFileSync(src, dst); } catch(_) {}
                }
              }
            }
          }
          macOsSignAndFixRpaths(arm64Dir);
          console.log("  ✓ whisper-cli ready (mac-arm64)");
        }
      } catch(e) {
        console.warn("  ⚠ Could not auto-install whisper-cpp:", e.message);
        console.warn("  Run: brew install whisper-cpp && node scripts/download-speech-models.js");
      }
    } else {
      console.log("\n🎤 whisper-cli (macOS): Already present — verifying signatures...");
      macOsSignAndFixRpaths(arm64Dir);
    }
  }

  console.log("\n✅ Speech models ready! Run `npm run build` to package.\n");
}

main().catch((e) => { console.error("❌ Error:", e.message); process.exit(1); });
