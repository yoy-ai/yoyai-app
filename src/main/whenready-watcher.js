"use strict";
// AME C175: WORKSPACE OUTPUT WATCHER extracted verbatim from src/main.js whenReady region
// (chatroom-first critical path — Boss directive; original: backups/main-pre-c175-20261022.bak).
// telegramHandler is a LIVE binding via ctx getter — assigned later in comm-module phase,
// read here at file-event time. Snapshot const would permanently read null. Do not "simplify".
const path = require("path");
const fs = require("fs");
const logger = require("../runtime/logger.js");
const { BrowserWindow } = require("electron");

function registerWorkspaceWatcher(ctx) {
  // ── WORKSPACE OUTPUT WATCHER — close the shell-built file gap ──
  // ROOT-CAUSE FIX (2026-09-21): shell_exec deliverables (python-docx, matplotlib, ffmpeg)
  // landed on disk but never pushed a rich card to chatroom. Watcher routes them through
  // onFileSaved → rich-card-ready. Boss directive: chatroom first, everything pushed.
  try {
    const { WorkspaceOutputWatcher } = require("../runtime/workspace-output-watcher");
    // [2026-09-27] MIME map for Telegram document delivery (chatroom-first).
    const _outputCardMime = (n) => {
      const e = path.extname(n).toLowerCase();
      const m = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
        ".pdf": "application/pdf",
        ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".csv": "text/csv",
        ".txt": "text/plain",
        ".md": "text/markdown",
        ".json": "application/json",
        ".html": "text/html",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".zip": "application/zip",
      };
      return m[e] || "application/octet-stream";
    };
    const outputWatcher = new WorkspaceOutputWatcher({
      onFile: async (filePath) => {
        // [2026-09-27] Chatroom-first hardening (Boss directive, worldwide users):
        //  (a) payload uses fileName/filePath (+ empty html/text) so renderer rich-card-ready
        //      handler (requires data.html || data.text || data.filePath) actually renders;
        //      old {name, path} shape was silently dropped on desktop.
        //  (b) Telegram delivery: remote users without desktop window still get deliverables
        //      (live incident: Boss on Telegram never received a shell-built DOCX).
        try {
          const name = path.basename(filePath);
          // [2026-10-15 FIX] never push Office lock/temp files (~$foo.docx)
          if (require("../runtime/delivery-guard").isTempOrLockName(name)) return;
          // [P3-171] internal artifacts (missions/AME/test/log/journal) never
          // reach the chatroom or Telegram — final gate before any push.
          if (require("../runtime/delivery-guard").isInternalArtifact(filePath)) {
            logger.debug(`[OutputWatcher] internal artifact suppressed: ${name}`);
            return;
          }
          const buf = fs.readFileSync(filePath);
          // [2026-12-25 FIX] html/text were hardcoded "" here, so every deliverable that
          // arrived through the workspace output watcher (agent-built DOCX/XLSX/PPTC via
          // create_document, python-docx …) rendered the bare "Document ready — click Open
          // to view" placeholder instead of a real inline preview — while the relay path
          // (_extractRichCard) showed a preview for the same file. Extract the same card
          // here so both delivery paths render identically.
          let _card = null;
          try {
            _card = await require("../chatroom/relay-utils")._extractRichCard(
              path.extname(name).toLowerCase(),
              buf,
              filePath,
            );
          } catch (_cardErr) {
            logger.debug("[OutputWatcher] rich card extract failed:", _cardErr.message);
          }
          const _cardHtml = (_card && _card.html) || "";
          const _cardText = (_card && _card.text) || "";
          for (const win of BrowserWindow.getAllWindows()) {
            if (!win || win.isDestroyed()) continue;
            win.webContents.send("rich-card-ready", {
              fileName: name,
              filePath: filePath,
              title: name,
              ext: path.extname(name).slice(1).toLowerCase(),
              size: buf.length,
              html: _cardHtml,
              text: _cardText,
            });
          }
          try {
            if (
              typeof ctx.telegramHandler !== "undefined" &&
              ctx.telegramHandler &&
              typeof ctx.telegramHandler._sendDocumentBuffer === "function"
            ) {
              const tgOk = await ctx.telegramHandler._sendDocumentBuffer(buf, _outputCardMime(name), name);
              console.log(`[OutputWatcher] telegram doc push ${tgOk ? "ok" : "skipped"} -> ${name}`);
            }
          } catch (tgErr) {
            console.warn("[OutputWatcher] telegram push failed:", tgErr.message);
          }
          logger.debug(`[OutputWatcher] rich card pushed -> ${name}`);
        } catch (e) {
          console.warn("[OutputWatcher] push failed:", e.message);
        }
      },
    });
    outputWatcher.start();
    logger.debug("[MAIN] Workspace output watcher active");
  } catch (e) {
    console.warn("[MAIN] Output watcher unavailable:", e.message);
  }
}

module.exports = { registerWorkspaceWatcher };
