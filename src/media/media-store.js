const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pathToFileURL } = require("url");
const logger = require('../runtime/logger.js');
const { getPath } = require("../runtime/paths"); // canonical path map

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

// ONE ordered owner for MIME -> extension (was 25 copy-pasted `if (mime.includes(x)) return y`
// lines). Order is the contract: FIRST match wins, exactly as the old cascade did, so
// "image/svg+xml" -> svg (not xml) and "application/vnd.ms-excel" -> xlsx (not csv).
// Adding a type is now one table entry, not a new branch in a 25-line ladder.
const MIME_EXT_RULES = [
  ["pdf", "pdf"], ["jpeg", "jpg"], ["jpg", "jpg"], ["png", "png"], ["webp", "webp"],
  ["gif", "gif"], ["bmp", "bmp"], ["svg", "svg"], ["mp4", "mp4"], ["mpeg", "mpeg"],
  ["webm", "webm"], ["mov", "mov"], ["mp3", "mp3"], ["wav", "wav"], ["ogg", "ogg"],
  ["m4a", "m4a"], ["flac", "flac"], ["plain", "txt"],
  ["wordprocessingml", "docx"], ["msword", "docx"],
  ["spreadsheetml", "xlsx"], ["ms-excel", "xlsx"],
  ["presentationml", "pptx"], ["ms-powerpoint", "pptx"],
  ["csv", "csv"], ["rtf", "rtf"], ["zip", "zip"], ["json", "json"], ["xml", "xml"],
];

function safeExtFromMime(mimeType = "") {
  const mime = String(mimeType || "").toLowerCase();
  for (const [needle, ext] of MIME_EXT_RULES) if (mime.includes(needle)) return ext;
  return "bin";
}

function buildMediaPath(dataDir, source, mimeType) {
  const root = path.join(getPath("media", dataDir), source);
  ensureDir(root);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const id = crypto.randomBytes(4).toString("hex");
  const ext = safeExtFromMime(mimeType);
  return path.join(root, `${stamp}_${id}.${ext}`);
}

function dataUriToBuffer(dataUri) {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(dataUri || "");
  if (!match) throw new Error("Invalid data URI");
  return {
    mimeType: match[1],
    buffer: Buffer.from(match[2], "base64"),
  };
}

function toFileUrl(filePath) {
  // pathToFileURL handles BOTH platforms: "C:\\x\\y" -> file:///C:/x/y and
  // "/Users/x/y" -> file:///Users/x/y. The old string concat produced
  // "file:////Users/x/y" (4 slashes = empty host + wrong path) on macOS/Linux.
  return pathToFileURL(filePath).href;
}

function saveDataUriToManagedMedia(dataDir, source, dataUri) {
  const { mimeType, buffer } = dataUriToBuffer(dataUri);
  const filePath = buildMediaPath(dataDir, source, mimeType);
  fs.writeFileSync(filePath, buffer);
  return {
    mimeType,
    filePath,
    fileUrl: toFileUrl(filePath),
    byteCount: buffer.length,
  };
}

// A4: Clean up old media files to prevent unbounded accumulation.
// Default retention: 90 days (3 months). Runs non-blocking on startup.
function cleanupOldMedia(dataDir, maxAgeDays = 90) {
  try {
    const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const dirsToClean = [getPath("media", dataDir)];
    let removed = 0;
    for (const baseDir of dirsToClean) {
      if (!fs.existsSync(baseDir)) continue;
      const walk = (dir) => {
        try {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              walk(full);
              continue;
            }
            try {
              const stat = fs.statSync(full);
              if (now - stat.mtimeMs > maxAgeMs) {
                fs.unlinkSync(full);
                removed++;
              }
            } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
          }
        } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
      };
      walk(baseDir);
    }
    if (removed > 0) logger.debug(`[MediaStore] Cleanup: removed ${removed} files older than ${maxAgeDays} days`);
  } catch (e) {
    console.warn("[MediaStore] Cleanup error:", e.message);
  }
}

module.exports = {
  saveDataUriToManagedMedia,
  cleanupOldMedia,
 };
