/**
 * 📁 Folder Attachment Handler (v1.6.1)
 * ipcMain: attachments:ingestFolder
 *
 * Recursively copies a user-selected directory into
 *   <dataDir>/workspace/input/desktop/<folderName>__<ts>/
 * writes a MANIFEST.txt (tree + byte sizes), and returns compact metadata.
 * The renderer attaches a "folder-manifest" attachment — the LLM receives the
 * manifest text only (NO base64, NO context flooding) and reads files on
 * demand via read_file / list_directory against the copied tree. This matches
 * YOY's offload philosophy: artifacts on the user's disk, pointers in context.
 */
const path = require("path");
const logger = require("../runtime/logger.js");
const { ipcMain } = require("electron");
const { getDataDir, getPath } = require("../runtime/paths");
const { safeStem } = require("../runtime/filename-safe");
const boundary = require("../runtime/util/boundary-fs");

const MAX_FILES = 2000; // hard cap per folder ingest
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
const MAX_MANIFEST_TREE_LINES = 200;
const PROGRESS_EVERY = 25; // stream a progress tick every N copied files
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".DS_Store",
  "__pycache__",
  ".venv",
  "venv",
  ".idea",
  ".vscode",
  "dist-electron",
  "target",
  "build/Release",
  "coverage",
]);
const SKIP_EXT = new Set([".DS_Store"]);

function humanSize(n) {
  if (n > 1048576) return (n / 1048576).toFixed(1) + "MB";
  if (n > 1024) return Math.round(n / 1024) + "KB";
  return n + "B";
}

// Stream a progress tick to the renderer. A dead webContents throws
// "Object has been destroyed" from send(); that throw must never escape the
// walk and kill the ingest mid-copy (P5-1: the copy has to finish regardless).
function emitProgress(event, state, currentName) {
  const sender = event && event.sender;
  if (!sender || typeof sender.send !== "function") return;
  if (state.fileCount % PROGRESS_EVERY !== 0) return;
  try {
    if (typeof sender.isDestroyed === "function" && sender.isDestroyed()) return;
    sender.send("attachments:folder-ingest-progress", {
      fileCount: state.fileCount,
      totalBytes: state.totalBytes,
      currentName,
      elapsedMs: Date.now() - state.startedAt,
    });
  } catch (_) {
    // [#4702] Swallowed-error ratchet: a dead/destroyed sender mid-copy is
    // expected (P5-1 keeps the copy running), but it must be visible — count
    // it AND log it, never silently.
    state.progressSendFailures = (state.progressSendFailures || 0) + 1;
    logger.debug(
      "[FolderAttach] progress send failed (" + state.progressSendFailures + ") — renderer gone mid-ingest?",
    );
  }
}

async function walkCopy(srcDir, destDir, state, depth, event) {
  const entries = await boundary.promises.readdir(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    if (state.fileCount >= MAX_FILES || state.totalBytes >= MAX_TOTAL_BYTES) return;
    // [C778] Dotfiles have NO extension — path.extname(".DS_Store") === "" — so
    // matching on extension alone silently copied .DS_Store into the ingest tree.
    // Match the bare name too (SKIP_EXT is a name set, not an extension set).
    if (SKIP_EXT.has(ent.name) || SKIP_EXT.has(path.extname(ent.name).toLowerCase())) {
      state.skipped++;
      continue;
    }
    const s = path.join(srcDir, ent.name);
    let st;
    try {
      st = await boundary.promises.stat(s);
    } catch (_) {
      state.skipped++;
      continue;
    }
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name) || depth > 12) {
        state.skipped++;
        continue;
      }
      const d = path.join(destDir, ent.name);
      await boundary.promises.mkdir(d, { recursive: true });
      state.treeLines.push("  ".repeat(depth) + ent.name + "/");
      await walkCopy(s, d, state, depth + 1, event);
    } else if (ent.isFile()) {
      if (st.size > 512 * 1024 * 1024) {
        state.skipped++;
        continue;
      } // skip >512MB single files
      const d = path.join(destDir, ent.name);
      await boundary.promises.copyFile(s, d);
      state.fileCount++;
      state.totalBytes += st.size;
      emitProgress(event, state, ent.name);
      if (state.treeLines.length < MAX_MANIFEST_TREE_LINES) {
        state.treeLines.push("  ".repeat(depth) + ent.name + " (" + humanSize(st.size) + ")");
      } else if (state.treeLines.length === MAX_MANIFEST_TREE_LINES) {
        state.treeLines.push("  … (tree truncated — use list_directory to explore)");
      }
    }
  }
}

function register() {
  ipcMain.handle("attachments:ingestFolder", async (event, payload = {}) => {
    const { folderPath, probeOnly = false } = payload;
    try {
      if (!folderPath || typeof folderPath !== "string") {
        return { success: false, error: "No folder path provided" };
      }
      const abs = path.resolve(folderPath.replace(/file:\/\//, ""));
      let st;
      try {
        st = await boundary.promises.stat(abs);
      } catch (_) {
        return { success: false, error: "Folder not found: " + abs };
      }
      if (!st.isDirectory()) {
        if (probeOnly) return { success: false, notADirectory: true };
        return { success: false, error: "Not a directory: " + abs };
      }
      if (probeOnly) return { success: true, isDirectory: true };

      const dataDir = getDataDir();
      const baseName = path.basename(abs) || "folder";
      // [D44-F001] Use the canonical sanitiser — the old inline
      // `replace(/[^a-zA-Z0-9_\-\. ]+/g, "_")` collapsed any non-ASCII folder
      // name to a single underscore ("網站基建報告" → "_"), the exact bug
      // filename-safe.js exists to kill.
      const safeName = safeStem(baseName, "folder").slice(0, 60);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const inputRoot = path.join(getPath("workspace", dataDir), "input", "desktop");
      const destDir = path.join(inputRoot, safeName + "__" + stamp);
      await boundary.promises.mkdir(destDir, { recursive: true });

      const state = { fileCount: 0, totalBytes: 0, skipped: 0, treeLines: [], startedAt: Date.now() };
      state.treeLines.push(safeName + "/");
      await walkCopy(abs, destDir, state, 1, event);

      const tree = state.treeLines.join("\n");
      const manifestPath = path.join(destDir, "__MANIFEST.txt");
      const manifestText =
        "FOLDER: " +
        baseName +
        "\n" +
        "IMPORTED: " +
        new Date().toISOString() +
        "\n" +
        "SOURCE: " +
        abs +
        "\n" +
        "FILES: " +
        state.fileCount +
        "  BYTES: " +
        state.totalBytes +
        "  SKIPPED: " +
        state.skipped +
        "\n" +
        "\nTREE:\n" +
        tree +
        "\n";
      await boundary.promises.writeFile(manifestPath, manifestText, "utf-8");

      logger.debug(
        "[FolderAttach] ✅ Ingested " + state.fileCount + " files (" + humanSize(state.totalBytes) + ") → " + destDir,
      );
      return {
        success: true,
        folderName: baseName,
        inputDir: destDir,
        manifestPath,
        fileCount: state.fileCount,
        totalBytes: state.totalBytes,
        skipped: state.skipped,
        tree,
      };
    } catch (e) {
      console.error("[FolderAttach] ingest failed:", e);
      return { success: false, error: e?.message || String(e) };
    }
  });
}

module.exports = { register };

// Auto-register when required from main process (guard against double-register)
if (process.type === "browser" && !global.__yoyFolderAttachRegistered) {
  global.__yoyFolderAttachRegistered = true;
  register();
}
