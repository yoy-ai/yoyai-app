/**
 * YOY Case File — Local Document Intelligence
 *
 * Process entire folders of PDFs, images, and documents locally.
 * Zero cloud upload — files stay on disk. Vision API used for OCR only.
 *
 * Supports:
 *   - Text PDFs           → built-in extractor (no API needed)
 *   - Scanned/image PDFs  → Anthropic vision (native PDF base64, via router)
 *   - Images (jpg/png)    → any vision-capable provider the user has keyed
 *                           (SpecialistRouter chat-first + VisionClient)
 *   - DOCX, TXT, CSV, MD  → built-in extractor (no API needed)
 *
 * Storage: <AppData>/yoyai/cases/{caseName}/
 *   index.json          — case metadata + file list
 *   docs/{id}.json      — extracted content per file
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const fetch = (...args) => import("node-fetch").then(({ default: f }) => f(...args));

const { extractPdfTextFromBuffer, extractDocxTextFromBuffer } = require("../ai/document-extractor");
const { VisionClient, detectVisionProvider } = require("../tools/vision-client");

// ── Storage path ──────────────────────────────────────────────────────────────
// dataDir is passed from ToolExecutor (= app.getPath("userData") = HQ-aware root)
// Falls back to platform default if not provided (dev/standalone use)
function getCasesDir(dataDir) {
  const base =
    dataDir ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support", "yoyai")
      : process.platform === "win32"
        ? path.join(process.env.APPDATA || os.homedir(), "yoyai")
        : path.join(os.homedir(), ".yoyai"));
  const dir = path.join(base, "cases");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getCaseDir(caseName, dataDir) {
  const dir = path.join(getCasesDir(dataDir), sanitizeName(caseName));
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  return dir;
}

// Unicode-safe: keep letters/digits of ALL languages (CJK included).
// Only strip path separators, control chars, and Windows-reserved chars.
// Matches _safeFileName policy in src/chatroom/telegram.js —
// a case named 克里斯提酒店 must stay readable, not become "_______".
function sanitizeName(name) {
  return (
    String(name || "case")
      // strip path separators & null bytes (dir names must never contain these)
      .replace(/[\/\\\u0000]/g, "")
      // strip Windows-reserved + control chars
      .replace(/[<>:"|?*\u0001-\u001f]/g, "")
      // trim leading dots/spaces, collapse runs of spaces
      .replace(/^[.\s]+/, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || "case"
  );
}

// ── File type detection ───────────────────────────────────────────────────────
const SUPPORTED_EXTENSIONS = new Set([
  ".pdf",
  ".docx",
  ".doc",
  ".txt",
  ".md",
  ".csv",
  ".json",
  ".rtf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".bmp",
  ".tiff",
  ".tif",
]);

function fileCategory(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if ([".docx", ".doc"].includes(ext)) return "docx";
  if ([".txt", ".md", ".csv", ".json", ".rtf"].includes(ext)) return "text";
  if ([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tiff", ".tif"].includes(ext)) return "image";
  return null;
}

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".tiff": "image/tiff",
    ".tif": "image/tiff",
    ".pdf": "application/pdf",
  };
  return map[ext] || "image/jpeg";
}

// ── Walk folder ───────────────────────────────────────────────────────────────
function walkFolder(folderPath, maxFiles = 200) {
  const results = [];
  function walk(dir, depth) {
    if (depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const full = path.join(dir, entry);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (_) {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full, depth + 1);
      } else if (stat.isFile() && fileCategory(full) && results.length < maxFiles) {
        results.push({ path: full, name: entry, size: stat.size });
      }
    }
  }
  walk(folderPath, 0);
  return results;
}

// ── Vision OCR via the HOUSE routing stack ────────────────────────────────────
// HOUSE ARCHITECTURE (Boss directive 2026-10-23): any internal service that
// needs an LLM resolves provider/model through the central stack —
// SpecialistRouter (TYPE_3 chat-first) via vision-client.detectVisionProvider(),
// using ONLY the user's saved keys. No bespoke provider chains, no hardcoded
// models. Images ride VisionClient.analyzeImageWithPrompt() (multi-provider
// transport, W80/W96); PDFs keep the Anthropic-native document branch (the
// only native-PDF transport today) with the SR-resolved key/model when the
// user's chat provider is anthropic.
async function visionOCR(filePath, category, loadConfig) {
  const config = loadConfig ? loadConfig() : {};
  const apiKeys = Array.isArray(config.apiKeys) ? config.apiKeys : [];
  const currentProvider = config.primaryProvider || (apiKeys[0] && apiKeys[0].provider) || "";

  const buffer = fs.readFileSync(filePath);
  const mime = category === "pdf" ? "application/pdf" : mimeType(filePath);

  const prompt =
    "You are an OCR and document analysis engine. Extract ALL text content from this document accurately. " +
    "Preserve headings, paragraphs, tables, lists, dates, names, numbers, and signatures. " +
    "If it is a photo of a document, read all handwriting and typed text. " +
    "Return only the extracted text — no commentary, no preamble.";

  // Central selection: SpecialistRouter chat-first over the user's saved keys
  let info = null;
  try {
    info = detectVisionProvider(apiKeys, currentProvider);
  } catch (e) {
    logger.debug("[CaseFile] vision provider resolution error:", e.message);
  }

  // PDF: Anthropic-native document transport only. Prefer the SR verdict when
  // it resolved anthropic; otherwise the user's own anthropic entry (still a
  // user-saved key — hardcoded credentials never).
  if (category === "pdf") {
    const anthropicEntry = apiKeys.find((k) => k.provider === "anthropic" && k.key) || {};
    const claudeKey = (info && info.provider === "anthropic" && info.key) || anthropicEntry.key;
    let claudeModel = anthropicEntry.model || (info && info.provider === "anthropic" && info.model) || "";
    if (!claudeModel) {
      claudeModel = (() => {
        try {
          const rl = require("../ai/registry-loader");
          const models = rl.getModelsByProvider("anthropic");
          const econ = models.find((m) => m.chatRole === "economy");
          return (econ && (econ.modelId || econ.model)) || (models[0] && models[0].modelId) || "claude-haiku-4.5";
        } catch (e) {
          return "claude-haiku-4.5";
        }
      })();
    }
    if (!claudeKey) {
      return {
        text: "",
        method: "pdf-ocr-unavailable",
        ok: false,
        reason: "PDF OCR needs an Anthropic key (only native-PDF transport today)",
      };
    }
    try {
      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": claudeKey,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "pdfs-2024-09-25",
        },
        body: JSON.stringify({
          model: claudeModel,
          max_tokens: 4096,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "document",
                  source: { type: "base64", media_type: "application/pdf", data: buffer.toString("base64") },
                },
                { type: "text", text: prompt },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(60000),
      });
      if (resp.ok) {
        const data = await resp.json();
        const text = data.content?.[0]?.text || "";
        if (text.trim()) return { text, method: `claude-vision:${claudeModel}`, ok: true };
      }
    } catch (e) {
      logger.debug("[CaseFile] Claude vision error:", e.message);
    }
    return { text: "", method: "failed", ok: false };
  }

  // Images: house VisionClient transport for EVERY provider (openai/google/zai/…)
  if (!info) {
    return {
      text: "",
      method: "vision-unavailable",
      ok: false,
      reason: "No vision-capable API key configured (save a key whose provider has a vision model)",
    };
  }
  const vc = new VisionClient({});
  vc.setProvider(info);
  const result = await vc.analyzeImageWithPrompt(buffer, prompt, { imageMime: mime });
  if (result && result.text && result.text.trim()) {
    return { text: result.text, method: `vision:${info.provider}/${info.model}`, ok: true };
  }
  return { text: "", method: "failed", ok: false, reason: (result && result.error) || "vision model returned no text" };
}

// ── Extract single file ───────────────────────────────────────────────────────
async function extractFile(filePath, category, loadConfig) {
  try {
    if (category === "text") {
      const raw = fs.readFileSync(filePath, "utf8");
      return { text: raw.slice(0, 100000), method: "text-read", ok: true };
    }

    const buffer = fs.readFileSync(filePath);

    if (category === "docx") {
      const text = extractDocxTextFromBuffer(buffer);
      if (text) return { text, method: "docx-extraction", ok: true };
    }

    if (category === "pdf") {
      const text = extractPdfTextFromBuffer(buffer);
      const isScanned = !text || text.trim().length < 20;
      if (!isScanned) return { text, method: "pdf-text-extraction", ok: true };
      // Scanned PDF — send to vision
      logger.debug(`[CaseFile] Scanned PDF detected: ${path.basename(filePath)} — using vision OCR`);
      return await visionOCR(filePath, "pdf", loadConfig);
    }

    if (category === "image") {
      return await visionOCR(filePath, "image", loadConfig);
    }

    return { text: "", method: "unsupported", ok: false };
  } catch (e) {
    return { text: "", method: "error", ok: false, error: e.message };
  }
}

// ── Case File Manager ─────────────────────────────────────────────────────────
class CaseFileManager {
  constructor(loadConfig, dataDir) {
    this.loadConfig = loadConfig;
    this.dataDir = dataDir || null; // HQ-aware data root from ToolExecutor
  }

  // ── List all saved cases ────────────────────────────────────────────────────
  listCases() {
    const casesDir = getCasesDir(this.dataDir);
    const entries = fs.readdirSync(casesDir);
    const cases = [];
    for (const entry of entries) {
      const indexPath = path.join(casesDir, entry, "index.json");
      if (!fs.existsSync(indexPath)) continue;
      try {
        const idx = JSON.parse(fs.readFileSync(indexPath, "utf8"));
        cases.push({
          name: idx.name,
          displayName: idx.displayName || idx.name,
          created: idx.created,
          totalFiles: idx.totalFiles || 0,
          processed: idx.processed || 0,
          failed: idx.failed || 0,
          totalChars: idx.totalChars || 0,
          folderPath: idx.folderPath || "",
          lastUsed: idx.lastUsed || null,
          ageDays: Math.floor((Date.now() - new Date(idx.lastUsed || idx.created).getTime()) / 86400000),
          stale: Date.now() - new Date(idx.lastUsed || idx.created).getTime() > 30 * 86400000,
        });
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    // Most recently used first; never-used cases fall back to creation date.
    return cases.sort((a, b) => new Date(b.lastUsed || b.created) - new Date(a.lastUsed || a.created));
  }

  // ── Process a folder into a case ───────────────────────────────────────────
  async processFolder(folderPath, caseName, displayName, onProgress) {
    if (!fs.existsSync(folderPath)) {
      return { success: false, error: `Folder not found: ${folderPath}` };
    }

    const files = walkFolder(folderPath);
    if (files.length === 0) {
      return { success: false, error: "No supported files found in folder (PDF, DOCX, TXT, images)" };
    }

    const caseDir = getCaseDir(caseName, this.dataDir);
    const docsDir = path.join(caseDir, "docs");
    const indexPath = path.join(caseDir, "index.json");

    // Write initial index
    const index = {
      name: caseName,
      displayName: displayName || caseName,
      created: new Date().toISOString(),
      lastUsed: null,
      queryCount: 0,
      folderPath,
      totalFiles: files.length,
      processed: 0,
      failed: 0,
      totalChars: 0,
      files: [],
    };
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));

    const fileResults = [];
    let processed = 0;
    let failed = 0;
    let totalChars = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const category = fileCategory(file.path);
      const id = String(i + 1).padStart(4, "0");

      if (onProgress) onProgress({ current: i + 1, total: files.length, name: file.name, category });

      const result = await extractFile(file.path, category, this.loadConfig);
      const chars = result.text ? result.text.length : 0;

      totalChars += chars;
      if (result.ok) processed++;
      else failed++;

      const fileEntry = {
        id,
        name: file.name,
        path: file.path,
        type: category,
        method: result.method,
        status: result.ok ? "done" : "failed",
        chars,
        error: result.error || null,
        docFile: `${id}.json`,
      };

      // Save individual doc file
      fs.writeFileSync(
        path.join(docsDir, `${id}.json`),
        JSON.stringify({ ...fileEntry, content: result.text || "" }, null, 2),
      );

      fileResults.push(fileEntry);

      // Update index progressively
      index.processed = processed;
      index.failed = failed;
      index.totalChars = totalChars;
      index.files = fileResults;
      fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    }

    return {
      success: true,
      caseName,
      displayName: index.displayName,
      totalFiles: files.length,
      processed,
      failed,
      totalChars,
      caseDir,
    };
  }

  // ── Query a case (returns assembled document context) ──────────────────────
  queryCase(caseName, question) {
    const caseDir = path.join(getCasesDir(this.dataDir), sanitizeName(caseName));
    const indexPath = path.join(caseDir, "index.json");

    if (!fs.existsSync(indexPath)) {
      return {
        success: false,
        error: `Case "${caseName}" not found. Use list_case_files to see available cases.`,
      };
    }

    // W51: index.json is on-disk state and can be truncated by a bad shutdown.
    // A corrupt index must surface as a readable error, not an unhandled throw.
    let index;
    try {
      index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    } catch (e) {
      return {
        success: false,
        error: `Case "${caseName}" index is corrupt: ${e.message}`,
      };
    }
    const docsDir = path.join(caseDir, "docs");

    // Load all document content
    const docs = [];
    for (const fileEntry of index.files || []) {
      if (fileEntry.status !== "done" || !fileEntry.docFile) continue;
      const docPath = path.join(docsDir, fileEntry.docFile);
      if (!fs.existsSync(docPath)) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(docPath, "utf8"));
        if (doc.content?.trim()) {
          docs.push({ name: doc.name, type: doc.type, method: doc.method, content: doc.content });
        }
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }

    if (docs.length === 0) {
      return {
        success: false,
        error: "No extractable content found in this case. Documents may be password-protected or corrupted.",
      };
    }

    const MAX_CONTEXT_CHARS = 80000;
    let assembled = "";
    let included = 0;
    let truncated = false;

    // If too large, do keyword relevance scoring
    const totalChars = docs.reduce((s, d) => s + d.content.length, 0);
    let orderedDocs = docs;

    if (totalChars > MAX_CONTEXT_CHARS && question) {
      const keywords = question
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3);

      orderedDocs = docs
        .map((d) => {
          const lower = (d.name + " " + d.content).toLowerCase();
          const score = keywords.reduce((s, kw) => {
            const count = (lower.match(new RegExp(kw, "g")) || []).length;
            return s + count;
          }, 0);
          return { ...d, score };
        })
        .sort((a, b) => b.score - a.score);
    }

    for (const doc of orderedDocs) {
      const section = `\n\n${"=".repeat(60)}\nDOCUMENT: ${doc.name} [${doc.type.toUpperCase()} — ${doc.method}]\n${"=".repeat(60)}\n${doc.content}`;
      if (assembled.length + section.length > MAX_CONTEXT_CHARS) {
        truncated = true;
        break;
      }
      assembled += section;
      included++;
    }

    // Track usage so stale cases can be surfaced and pruned (never throw).
    try {
      index.lastUsed = new Date().toISOString();
      index.queryCount = (index.queryCount || 0) + 1;
      fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    return {
      success: true,
      caseName: index.name,
      displayName: index.displayName,
      totalDocs: docs.length,
      includedDocs: included,
      truncated,
      truncatedNote: truncated
        ? `⚠️ Case has ${docs.length} documents (${Math.round(totalChars / 1000)}k chars). Showing ${included} most relevant to your query.`
        : null,
      context: assembled.trim(),
      question,
    };
  }

  // ── Delete a case ───────────────────────────────────────────────────────────
  // ── Stale detection: cases unused for maxAgeDays ────────────────────────────
  getStaleCases(maxAgeDays = 30) {
    const cutoff = Date.now() - maxAgeDays * 86400000;
    const casesDir = getCasesDir(this.dataDir);
    const out = [];
    for (const entry of fs.readdirSync(casesDir)) {
      const indexPath = path.join(casesDir, entry, "index.json");
      if (!fs.existsSync(indexPath)) continue;
      try {
        const idx = JSON.parse(fs.readFileSync(indexPath, "utf8"));
        const lastActivity = new Date(idx.lastUsed || idx.created || 0).getTime();
        if (lastActivity < cutoff) {
          out.push({
            name: idx.name,
            displayName: idx.displayName || idx.name,
            created: idx.created || null,
            lastUsed: idx.lastUsed || null,
            queryCount: idx.queryCount || 0,
            ageDays: Math.floor((Date.now() - lastActivity) / 86400000),
          });
        }
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    return out.sort((a, b) => b.ageDays - a.ageDays);
  }

  // ── Prune stale cases (dryRun reports without deleting) ─────────────────────
  pruneStaleCases(maxAgeDays = 90, { dryRun = false } = {}) {
    const stale = this.getStaleCases(maxAgeDays);
    if (!dryRun) {
      for (const c of stale) this.deleteCase(c.name);
    }
    return { success: true, maxAgeDays, dryRun, count: stale.length, cases: stale };
  }

  deleteCase(caseName) {
    const caseDir = path.join(getCasesDir(this.dataDir), sanitizeName(caseName));
    if (!fs.existsSync(caseDir)) return { success: false, error: `Case "${caseName}" not found` };
    fs.rmSync(caseDir, { recursive: true, force: true });
    return { success: true, message: `Case "${caseName}" deleted` };
  }
}

module.exports = { CaseFileManager };
