#!/usr/bin/env node
/**
 * gen-third-party-notices.js
 * Generates THIRD-PARTY-NOTICES.txt from the ACTUAL installed dependency tree
 * + the bundled binary components declared in electron-builder extraResources.
 *
 * Output ships inside the YOY installer via electron-builder extraResources.
 * Run: node scripts/gen-third-party-notices.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

// ── Bundled binary components (verified against resources/ + asarUnpack) ─────
// Each entry: [name, version, licence, bundlePath, note]
const BUNDLED = [
  ["Electron", "34.4.0", "MIT", "app runtime", "Chromium-based application runtime"],
  ["Chromium (embedded)", "M132", "BSD-3-Clause", "app runtime", "HTML rendering engine shipped inside Electron"],
  ["Node.js (embedded)", "20.x", "MIT", "app runtime", "JavaScript runtime shipped inside Electron"],
  ["FFmpeg (libffmpeg)", "shipped with Electron", "LGPL-2.1-or-later", "app runtime", "Audio/video codec library included in the Electron binary distribution"],
  ["whisper.cpp", "bundled binaries", "MIT", "resources/whisper/{mac-arm64,mac-x64,win-x64}", "Speech-to-text engine (on-device)"],
  ["OpenAI Whisper models (ggml)", "medium, small", "MIT", "resources/whisper/models", "On-device speech recognition model weights"],
  ["Piper TTS", "bundled binaries", "MIT", "resources/piper/win-x64/piper", "Neural text-to-speech engine (on-device)"],
  ["Piper voice models (rhasspy/piper-voices)", "v1.0.0", "MIT / Apache-2.0", "resources/piper/voices", "Multilingual on-device voice models"],
  ["espeak-ng", "bundled (espeak-ng.dll + espeak-ng-data)", "GPL-3.0-or-later", "resources/piper/win-x64/piper", "COPYLEFT: phonemisation library used by Piper. Distributed as a separate dynamically-linked library."],
  ["libtashkeel model", "bundled", "Apache-2.0", "resources/piper/win-x64/piper", "Arabic diacritisation model used by Piper"],
  ["ONNX Runtime (C++)", "bundled (onnxruntime-node)", "MIT", "asarUnpack: node_modules/onnxruntime-node/**", "Inference engine for on-device neural models"],
  ["Kokoro TTS (kokoro-onnx / hexgrad)", "v1.0 int8", "Apache-2.0", "resources/kokoro", "On-device high-quality TTS model (downloaded at build/first-run)"],
  ["libvips (via sharp / @img/sharp-libvips-*)", "1.2.4", "LGPL-3.0-or-later", "asarUnpack: node_modules/@img/**", "COPYLEFT: image processing library. Distributed as a separate dynamically-linked library."],
  ["LanceDB (@lancedb/lancedb)", "0.27.2", "Apache-2.0", "asarUnpack: node_modules/@lancedb/**", "Embedded vector database for on-device memory"],
  ["Hugging Face Transformers.js", "3.8.1", "Apache-2.0", "asarUnpack: node_modules/@huggingface/**", "On-device ML model runner (BGE-M3 embeddings)"],
  ["BGE-M3 embedding model", "ONNX", "MIT", "downloaded on first run", "Local multilingual embedding model (1024-dim)"],
  ["nuT (nut.js)", "5.2.0", "Apache-2.0", "asarUnpack: node_modules/@nut-tree/**", "Desktop automation (mouse/keyboard/screen)"],
  ["a11y-helper", "bundled", "MIT", "resources/a11y-helper", "Accessibility tree reader for app control"],
];

// ── Optional external tools (NOT bundled, NOT distributed by YOY) ───────────
const OPTIONAL = [
  ["Ollama", "MIT", "Optional local LLM runtime — installed separately by the user"],
  ["LibreOffice", "MPL-2.0", "Optional document conversion — installed separately by the user"],
  ["Mermaid CLI", "MIT", "Optional diagram renderer — installed separately by the user"],
  ["draw.io Desktop", "Apache-2.0", "Optional diagram editor — installed separately by the user"],
  ["Blender", "GPL-3.0-or-later", "Optional 3D tool — installed separately by the user. NOT bundled."],
  ["OBS Studio", "GPL-2.0-or-later", "Optional recorder — installed separately by the user. NOT bundled."],
  ["Audacity", "GPL-2.0-or-later", "Optional audio editor — installed separately by the user. NOT bundled."],
  ["GIMP", "GPL-3.0-or-later", "Optional image editor — installed separately by the user. NOT bundled."],
  ["Inkscape", "GPL-3.0-or-later", "Optional vector editor — installed separately by the user. NOT bundled."],
];

function readDeps() {  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const deps = Object.keys(pkg.dependencies || {});
  const rows = [];
  for (const d of deps) {
    let ver = "?", lic = "UNKNOWN";
    try {
      const m = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", d, "package.json"), "utf8"));
      ver = m.version || "?";
      lic = m.license || (Array.isArray(m.licenses) && m.licenses[0] && m.licenses[0].type) || "SEE PACKAGE";
    } catch (_) {
      ver = "not installed";
    }
    // dual-licence tidy-ups
    if (lic === "(MIT OR GPL-3.0-or-later)") lic = "MIT (YOY elects MIT)";
    if (lic === "UNKNOWN" && d === "exif-parser") lic = "MIT";
    rows.push([d, ver, lic]);
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return { count: deps.length, rows };
}

function line() { return "─".repeat(78); }

/**
 * [2026-11-30] Tell the truth about what is actually IN the bundle.
 *
 * The table above is hand-maintained, and it drifted: it claimed whisper models,
 * piper binaries/voices and the Kokoro model were "bundled" when those paths do
 * not exist in the repo (models are downloaded on first use and the whisper
 * extraResources filter excludes models/**). A licence notice that over-claims
 * what we ship is worse than useless: it hides a real redistribution the moment
 * someone stops maintaining the table.
 *
 * So every entry is now checked against disk before it is printed. Unverified
 * entries are not deleted — they are moved to a "downloaded on first use / not
 * bundled" section, which is the honest description of them.
 */
function bundlePathExists(loc) {
  const s = String(loc || "").trim();
  if (!s) return false;
  if (s.startsWith("app runtime")) return true;
  if (/^downloaded/i.test(s)) return false;

  // A cell can name several locations ("A + asarUnpack: B"); any one that exists wins.
  const parts = s.split("+").map((x) => x.trim()).filter(Boolean);
  for (const part of parts) {
    if (part.startsWith("asarUnpack:")) {
      const rel = part.replace("asarUnpack:", "").trim().replace(/\/\*\*$/, "");
      if (fs.existsSync(path.join(ROOT, rel))) return true;
      continue;
    }
    const first = part.split(",")[0].replace(/[{}]/g, "").trim();
    const seg = first.split("/").filter(Boolean);
    const probes = [];
    if (seg.length) {
      probes.push(seg.slice(0, Math.min(2, seg.length)).join("/"));
      probes.push(seg[seg.length - 1]); // e.g. "a11y-helper" lives under src/tools/
    }
    // known repo-layout aliases: extraResources copies OUT of src/tools into resources/
    if (seg[0] === "resources" && seg[1]) probes.push(`src/tools/${seg[1]}`);
    for (const p of probes) {
      if (p && fs.existsSync(path.join(ROOT, p))) return true;
    }
  }
  return false;
}

function build() {
  const { count, rows } = readDeps();
  const L = [];
  const push = (...x) => x.forEach((s) => L.push(s));

  push(
    "YOY AI AGENT — THIRD-PARTY SOFTWARE NOTICES",
    line(),
    "",
    "Product:   YOY AI Agent",
    "Publisher: YOY AI Limited",
    "Address:   Rm 819, 8/F Peninsula Centre, 67 Mody Road, TST East,",
    "           Kowloon, Hong Kong SAR",
    "Contact:   info@yoyai.io",
    "Website:   https://yoyai.io/licenses",
    "",
    "This file lists the third-party software components distributed with,",
    "or used by, the YOY AI Agent desktop application, together with their",
    "licence terms. YOY AI Limited acknowledges and thanks the open-source",
    "community. YOY's own source code is proprietary and is not licensed",
    "under any of the licences below.",
    "",
    line(),
    "1. THE YOY APPLICATION (PROPRIETARY)",
    line(),
    "",
    "The YOY AI Agent application — including its agent engine, tool",
    "executor, DCI memory system, user interface, routing and orchestration",
    "logic — is proprietary software owned by YOY AI Limited.",
    "",
    "  Licence:      All rights reserved (UNLICENSED)",
    "  Trademarks:   YOY, YOY AI, YOY AI Agent, You Own Your AI",
    "",
    "Nothing in this document grants any licence to YOY's proprietary code.",
    "",
    line(),
    "2. BUNDLED OPEN-SOURCE COMPONENTS",
    line(),
    "",
    "The following components are distributed together with the application.",
    "Components marked COPYLEFT are distributed as separate, dynamically",
    "linked libraries and are made available under their own licences.",
    "",
  );

  const _verified = [];
  const _notBundled = [];
  for (const entry of BUNDLED) {
    if (bundlePathExists(entry[3])) _verified.push(entry);
    else _notBundled.push(entry);
  }
  for (const [n, v, lic, loc, note] of _verified) {
    push(`  • ${n}  (${v})`);
    push(`      Licence:  ${lic}`);
    push(`      Bundled:  ${loc}`);
    push(`      ${note}`);
    push("");
  }

  if (_notBundled.length) {
    push(
      line(),
      "2b. DOWNLOADED ON FIRST USE — NOT BUNDLED",
      line(),
      "",
      "These components are NOT distributed inside the installer. They are",
      "fetched on the user's machine when the feature needs them (with the",
      "user's consent), or provided by the operating system. Their licences",
      "still apply to that copy.",
      "",
    );
    for (const [n, v, lic, loc, note] of _notBundled) {
      push(`  • ${n}  (${v})`);
      push(`      Licence:  ${lic}`);
      push(`      Not bundled: ${loc}`);
      push(`      ${note}`);
      push("");
    }
  }

  push(
    line(),
    `3. RUNTIME LIBRARIES (${count} npm packages)`,
    line(),
    "",
    "The following JavaScript libraries are required at runtime.",
    "",
    "  Package                              Version        Licence",
    "  " + "─".repeat(68),
  );
  for (const [n, v, lic] of rows) {
    push("  " + n.padEnd(36).slice(0, 36) + " " + String(v).padEnd(14).slice(0, 14) + " " + lic);
  }

  push(
    "",
    line(),
    "4. ON-DEVICE AI MODELS",
    line(),
    "",
    "YOY runs these models locally on the user's own computer. No user data",
    "is transmitted to the model authors.",
    "",
    "  • Whisper speech recognition models (MIT) — OpenAI",
    "  • BGE-M3 multilingual embedding model (MIT) — BAAI",
    "  • Kokoro TTS voice model (Apache-2.0) — hexgrad",
    "  • Piper voice models (MIT / Apache-2.0) — rhasspy / piper-voices",
    "  • tashkeel Arabic diacritisation model (Apache-2.0)",
    "",
    line(),
    "5. OPTIONAL EXTERNAL TOOLS (NOT BUNDLED)",
    line(),
    "",
    "YOY can optionally use tools that the user installs separately. These",
    "programs are NOT included in the YOY installer and are NOT distributed",
    "by YOY AI Limited. Users who install them do so under those programs'",
    "own licence terms.",
    "",
  );
  for (const [n, lic, note] of OPTIONAL) {
    push(`  • ${n} — ${lic}`);
    push(`      ${note}`);
    push("");
  }

  push(
    line(),
    "6. COPYLEFT (GPL / LGPL) COMPLIANCE — WRITTEN OFFER",
    line(),
    "",
    "The following copyleft components are distributed with YOY:",
    "",
    "  • espeak-ng — GNU General Public License v3.0 or later",
    "  • libvips (via sharp / @img) — GNU Lesser General Public License v3.0 or later",
    "  • FFmpeg (Electron build) — GNU Lesser General Public License v2.1 or later",
    "",
    "Each is included as a SEPARATE, DYNAMICALLY LINKED library. YOY's own",
    "code does not link against them statically and does not incorporate",
    "their source. Their presence does not place YOY's proprietary code",
    "under a copyleft licence.",
    "",
    "YOY AI Limited hereby offers, for a period of three (3) years from the",
    "date of distribution, to provide the complete corresponding source code",
    "of these copyleft components to any third party who requests it.",
    "",
    "  Requests:  info@yoyai.io  (subject: \"Copyleft source request\")",
    "  Cost:      Media and postage costs only (no charge for the source itself)",
    "",
    "Full licence texts: https://yoyai.io/licenses",
    "",
    line(),
    "7. TRADEMARKS",
    line(),
    "",
    "YOY, YOY AI, YOY AI Agent and \"You Own Your AI\" are trademarks of",
    "YOY AI Limited, registered in Hong Kong SAR, Australia, the European",
    "Union and the People's Republic of China.",
    "",
    "All other trademarks referenced in this document or in the application",
    "belong to their respective owners and are used for identification only.",
    "",
    line(),
    "8. COPYRIGHT NOTICES & INFRINGEMENT",
    line(),
    "",
    "Copyright (c) 2026 YOY AI Limited. All rights reserved.",
    "",
    "If you believe that material distributed with YOY infringes your",
    "copyright or other rights, please contact info@yoyai.io with:",
    "  (a) identification of the work;  (b) the location of the material;",
    "  (c) your contact details; and  (d) a statement of good-faith belief.",
    "YOY AI Limited will investigate promptly and act as required by law.",
    "",
    "YOY AI Limited reserves all rights and remedies available to it,",
    "including in the courts of Hong Kong SAR and any other competent",
    "jurisdiction, in respect of any unauthorised use of its software,",
    "trademarks or other intellectual property.",
    "",
    line(),
    "Generated by: scripts/gen-third-party-notices.js",
    "Document version: 1.0",
    line(),
    "",
  );

  return L.join("\n");
}

const out = build();
const target = path.join(ROOT, "THIRD-PARTY-NOTICES.txt");

// ── Safety guard ─────────────────────────────────────────────────────────────
// This runs automatically before every build/pack (see package.json).
// In a clean checkout without `npm install`, node_modules is absent and
// readDeps() would emit "not installed" for every package — silently
// overwriting a good, committed notices file with a degraded one.
// Abort in that case and keep the existing file untouched.
const stats = readDeps();
const missing = stats.rows.filter((r) => r[1] === "not installed").length;
if (stats.count > 0 && missing > stats.count * 0.5) {
  console.warn(
    `⚠️  Skipped: ${missing}/${stats.count} dependencies are not installed ` +
      `(node_modules missing?). Keeping existing THIRD-PARTY-NOTICES.txt unchanged.`,
  );
  process.exit(0);
}

// Atomic write (tmp → rename) so a crash mid-write can never truncate the
// notices file that ships inside the installer.
const tmp = `${target}.tmp`;
fs.writeFileSync(tmp, out, "utf8");
fs.renameSync(tmp, target);

const kb = (Buffer.byteLength(out, "utf8") / 1024).toFixed(1);
console.log(`✅ Written: ${target}`);
console.log(`   Size: ${kb} KB | Lines: ${out.split("\n").length} | npm packages listed: ${stats.count}`);
