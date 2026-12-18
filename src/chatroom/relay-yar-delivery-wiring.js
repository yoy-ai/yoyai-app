// ============================================================
// relay-yar-delivery-wiring.js — AME C86 (HugoDay) 2026-10-20
// Extracted from relay.js init() L447-914 @ 820d03fc (468 lines /
// 24,351 bytes, byte-verbatim body, dedented 8->2 spaces).
// Zone: YAR delivery wiring — onFileSaved chain (desktop/phone/
// Telegram/compression), universal channel file push, Discord
// multipart. Pure this.* + module deps (BrowserWindow/path/logger);
// zero init() locals, zero closure captures.
// Factory invoked as wireYarDelivery.call(this) from init().
// 2026-10-20 C86 FIX: guard require ../../runtime -> ../runtime — 377a7e47
// latent MODULE_NOT_FOUND (swallowed by handler catch since 2026-10-15, disabling
// the Office temp-file filter AND the whole first-link onFileSaved body; second-link
// universal delivery at relay L1042 masked it).
// Lineage: C72 config-store / C75 setup-paths factory pattern.
// ============================================================
"use strict";

const { BrowserWindow } = require("electron");
const path = require("path");
const logger = require("../runtime/logger");
const { _extractRichCard } = require("./relay-utils"); // fix 2026-10-22: C88 extraction dropped this import — L213 call threw ReferenceError, swallowed by outer catch → rich-card-ready NEVER fired since extraction day (previews died). Same missing-import class as the night's other seven.

// Wire YAR file delivery + channel push. Runs inside init() try block
// immediately after YAR construction; this.yar may be null (guarded).

// ── single-owner delivery steps (COMPLEXITY split, queue row cc142) ────────
// Verbatim bodies extracted from the onFileSaved callback @ ed5a63df1.
// Same-file module-level helpers keep r88 G6 purity (3 top-level requires);
// each invoked .call(this) so `this.*` references stay byte-verbatim.
// Timing preserved: sync steps stay sync, awaited steps keep their order.

function _yarPrepareFileContent(filePath, fileName, content) {
  const _pbase =
    String(fileName || filePath || "")
      .split(/[\\/]/)
      .pop() || "";
  if (require("../runtime/delivery-guard").isTempOrLockName(_pbase)) return;
  const fPath = require("path");
  const ext = (fPath.extname(fileName) || "").toLowerCase();
  const imageExts = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
  const mimeMap = Object.fromEntries(
    ".png image/png|.jpg image/jpeg|.jpeg image/jpeg|.gif image/gif|.webp image/webp|.svg image/svg+xml|.html text/html|.htm text/html|.css text/css|.txt text/plain|.json application/json|.csv text/csv|.md text/markdown|.drawio application/xml|.pdf application/pdf|.doc application/msword|.docx application/vnd.openxmlformats-officedocument.wordprocessingml.document|.xls application/vnd.ms-excel|.xlsx application/vnd.openxmlformats-officedocument.spreadsheetml.sheet|.ppt application/vnd.ms-powerpoint|.pptx application/vnd.openxmlformats-officedocument.presentationml.presentation|.odt application/vnd.oasis.opendocument.text|.ods application/vnd.oasis.opendocument.spreadsheet|.odp application/vnd.oasis.opendocument.presentation"
      .split("|")
      .map((p) => p.split(" ")),
  );
  let mime = mimeMap[ext] || "application/octet-stream";
  const isImage = imageExts.has(ext);
  let buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");

  // Compress large images before relay delivery — Cloudflare WS limit ~1MB per message.
  // DALL-E / gpt-image-1 outputs can be 1-4MB; compress to JPEG 82% at 1024px max.
  // Uses Electron nativeImage (NOT sharp) — avoids libvips conflict with Internal AI pipeline.
  // Both packages bundle libvips and when both are loaded they clash → white screen crash.
  const PHONE_IMG_LIMIT = 700 * 1024; // 700KB raw → ~930KB base64 → safe under 1MB WS
  if (isImage && buf.length > PHONE_IMG_LIMIT) {
    try {
      const { nativeImage } = require("electron");
      let ni = nativeImage.createFromBuffer(buf);
      const origSize = ni.getSize();
      // Smart compression: diagrams get 2048px for readability, photos get 1024px
      const isDiagram =
        fileName &&
        /diagram|flowchart|architecture|sequence|erDiagram|classDiagram|gantt|mindmap|pie/i.test(fileName);
      const maxSizePx = isDiagram ? 2048 : 1024;
      if (origSize.width > maxSizePx || origSize.height > maxSizePx) {
        const scale = maxSizePx / Math.max(origSize.width, origSize.height);
        ni = ni.resize({
          width: Math.round(origSize.width * scale),
          height: Math.round(origSize.height * scale),
        });
      }
      const compressed = ni.toJPEG(82);
      if (compressed.length < buf.length) {
        buf = compressed;
        mime = "image/jpeg";
        logger.debug(`[Relay] 📉 Image compressed for relay: ${Math.round(buf.length / 1024)}KB`);
      }
    } catch (compErr) {
      logger.debug("[Relay] nativeImage compress failed, using original:", compErr.message);
    }
  }

  const maxSize = isImage ? 8 * 1024 * 1024 : 50 * 1024 * 1024; // 8MB images, 50MB other (Telegram limit)
  const b64 = buf.length <= maxSize ? buf.toString("base64") : null;
  const dataUri = b64 ? `data:${mime};base64,${b64}` : null;

  logger.debug(`[Relay] 📁 File ready: ${fileName} (${Math.round(buf.length / 1024)}KB) isImage=${isImage}`);
  return { ext, mime, isImage, buf, dataUri };
}

function _yarPushDesktopIpc(fileName, filePath, mime, isImage, buf, dataUri) {
  // ① Push to DESKTOP chat via IPC (new-file event)
  // Always fire — even when dataUri is null (>8MB). Renderer falls back to file:// path.
  try {
    const wins = BrowserWindow.getAllWindows();
    // v1.6.1 FIX (H1a): record rich-card metadata BEFORE/OUTSIDE the window
    // guard — overnight/headless shifts have NO BrowserWindow, and gating
    // the record on a window meant every card was lost on restart.
    this._recordRichCardForHistory?.({
      kind: isImage ? "image" : "file",
      fileName,
      filePath,
      ext: (fileName.match(/\.[a-z0-9]+$/i) || [""])[0],
      size: buf.length,
    });
    if (wins.length > 0) {
      wins[0].webContents.send("tool-file-ready", {
        fileName,
        filePath,
        mime,
        isImage,
        topicId: this._requestTopicId || "home",
        dataUri: dataUri || null, // null when >8MB — renderer uses filePath instead
        size: buf.length,
      });
      // v1.5.214 record moved OUTSIDE the window guard above (v1.6.1 H1a)
      const sizeNote = dataUri ? "" : " (large — using filePath fallback)";
      logger.debug(`[Relay] 📤 IPC tool-file-ready sent to renderer: ${fileName}${sizeNote}`);
    } else {
      logger.debug(`[Relay] ⚠️ tool-file-ready skipped — no BrowserWindow open`);
    }
  } catch (ipcErr) {
    logger.debug(`[Relay] ⚠️ tool-file-ready IPC error: ${ipcErr.message}`);
  }

}

function _yarSendRichCard(fileName, filePath, ext, buf) {
  // ⑤ Rich card for document/text files — extract content and render inline in chatroom
  // Supported: documents, spreadsheets, presentations, images, audio, diagrams, 3D scenes
  const _richDocExts = new Set(
    ".docx .doc .xlsx .xls .csv .ods .pdf .txt .md .odt .pptx .odp .svg .svgz .png .jpg .jpeg .gif .webp .bmp .ico .drawio .wav .mp3 .ogg .m4a .flac .aac .mp4 .webm .mov .avi .mkv .blend .obj .stl .gltf .glb .obs .aup3 .json .js .ts .py .java .c .cpp .go .rb .php .rs .swift .kt .sh .yaml .yml .xml .html .css .sql .zip .tar .gz".split(" "),
  );
  // Dedup: record filePath SYNCHRONOUSLY (before async .then()) so Phase 3 sees it
  if (!this._richCardDelivered) this._richCardDelivered = new Set();
  this._richCardDelivered.add(filePath);
  if (_richDocExts.has(ext)) {
    _extractRichCard(ext, buf, filePath)
      .then((_card) => {
        if (!_card) return;
        const _wins2 = BrowserWindow.getAllWindows();
        if (_wins2.length > 0) {
          _wins2[0].webContents.send("rich-card-ready", {
            fileName,
            filePath,
            ext,
            size: buf.length,
            text: _card.text || "",
            html: _card.html || "",
            title: _card.title || fileName,
          });
          // (dedup already recorded synchronously above)
          logger.debug(`[Relay] 🃏 rich-card-ready → ${fileName}`);
        }
        // v1.6.1 FIX (H1b): document-card recording also moved OUTSIDE the
        // window guard — same headless-shift loss as tool-file-ready.
        this._recordRichCardForHistory?.({ kind: "document", fileName, filePath, ext, size: buf.length });
      })
      .catch((_ce) => logger.debug("[Relay] Rich card send error:", _ce.message));
  }

}

async function _yarUploadMediaToRelay(dataUri, isImage, buf, mime, fileName) {
  // ② Upload media (image OR document) to relay → get persistent HTTPS URL
  //    [W4 刀二 2026-10-24] Documents used to be gated out here (`isImage &&`), so any
  //    doc bigger than ~370KB shipped as a giant inline data URI that the relay's 500KB
  //    WS cap silently dropped → the phone only ever saw the "📁 x is ready" text.
  //    Now docs ≤25MB get a real HTTPS link and the phone renders the .fchip download
  //    card (renderMedia already supports type:"file" + https url).
  //    Falls back to data URI if upload fails.
  let _phoneMediaUrl = dataUri; // default: data URI
  const _uploadMax = isImage ? 8 * 1024 * 1024 : 25 * 1024 * 1024;
  if (this.yoyLinkRef && this.yoyLinkRef.registeredDevices.length > 0 && buf.length <= _uploadMax) {
    try {
      const _token = this.yoyLinkRef.registeredDevices[0].token;
      // [W304 Fix4] form-data package (stream-based) is NOT serializable by native undici fetch
      // → every relay upload silently failed. Use native FormData+Blob (undici-native, zero deps).
      const _form = new FormData();
      _form.append("file", new Blob([buf], { type: mime }), fileName);
      const _upRes = await fetch(`https://relay.yoyai.io/upload?token=${encodeURIComponent(_token)}`, {
        method: "POST",
        body: _form,
        signal: AbortSignal.timeout(8000),
      });
      if (_upRes.ok) {
        const _upJson = await _upRes.json();
        if (_upJson.url) {
          _phoneMediaUrl = _upJson.url; // HTTPS URL — persistent across reconnects
          logger.debug(`[Relay] 🔗 Media uploaded to relay: ${_upJson.url}`);
        }
      }
    } catch (_upErr) {
      logger.debug("[Relay] Relay upload failed (using data URI fallback):", _upErr.message);
    }
  }

  return _phoneMediaUrl;
}

async function _yarPushPhoneAndTrack(_phoneMediaUrl, isImage, fileName, mime, buf) {
  // ③ Push to PHONE via yoy-link (wrapped independently — phone failure must NOT block Telegram)
  try {
    const _sendText = isImage ? `📊 ${fileName}` : `📁 ${fileName} is ready`;
    const _sendMedia = _phoneMediaUrl
      ? { type: isImage ? "image" : "file", url: _phoneMediaUrl, name: fileName, mime, size: buf.length }
      : null;
    if (this.yoyLinkRef && _sendMedia) {
      await this.yoyLinkRef.send(_sendText, _sendMedia);
    } else if (this.yoyLinkRef && !_sendMedia) {
      await this.yoyLinkRef.send(
        `📁 ${fileName} ready (${Math.round(buf.length / 1024)}KB) — check YOY Downloads folder`,
        {},
      );
    }
    // ④ Track in desktop history so media appears when phone reconnects
    if (this.yoyLinkRef && _sendMedia) {
      this.yoyLinkRef.trackMessage("assistant", _sendText, _sendMedia);
    }
  } catch (_phoneErr) {
    logger.debug("[Relay] Phone delivery failed (non-fatal):", _phoneErr.message);
  }
}

async function _yarPushTelegram(fileName, filePath, isImage, buf, mime) {
  // ⑤ Push to Telegram — binary buffer upload (photos ≤10MB; docs ≤50MB Telegram API limit)
  // Wrapped independently — Telegram delivery must work even if phone/desktop delivery fails
  try {
    const _TG_PHOTO_MAX = 10 * 1024 * 1024; // 10MB — Telegram API photo limit
  if (this.telegramRef && isImage) {
    await _yarTgPhotoPath.call(this, buf, mime, fileName, filePath, _TG_PHOTO_MAX);
  } else if (this.telegramRef && !isImage) {
    await _yarTgDocPath.call(this, buf, mime, fileName, filePath);
  }
  } catch (_tgErr) {
    logger.debug("[Relay] Telegram delivery failed (non-fatal):", _tgErr.message);
  }
}

async function _yarTgPhotoPath(buf, mime, fileName, filePath, _TG_PHOTO_MAX) {
  if (buf.length > _TG_PHOTO_MAX) {
    // R16-F002: photos >10MB can't go via sendPhoto, but Telegram documents
    // accept up to 50MB — send as document instead of silently skipping.
    logger.info(
      `[Relay] 📎 Photo ${Math.round(buf.length / 1024 / 1024)}MB > 10MB — sending as document (≤50MB)`,
    );
    const _bigOk = await this.telegramRef._sendDocumentBuffer(buf, mime, fileName).catch((_te3) => {
      logger.warn("[Relay] Telegram >10MB photo→document error:", _te3.message);
      return false;
    });
    if (_bigOk) this._telegramFileDelivered = true;
    else this._notifyDeliveryFailure(fileName, filePath);
  } else {
    // R16-F001: check return value — _sendPhotoBuffer returns false on API reject
    // (data.ok=false). A swallowed false = user never receives the file (fake success).
    // [P2-15] "ambiguous" = upload timed out but may have DELIVERED — the
    // photo→document fallback would send a SECOND copy (Boss saw dup/trip
    // charts). Skip the fallback, notify, let a human/agent re-send consciously.
    const _phOk = await this.telegramRef
      ._sendPhotoBuffer(buf, mime, fileName, `📸 ${fileName}`)
      .catch((_te) => {
        if (_te && _te._tgAmbiguous) {
          logger.warn(
            "[Relay] Telegram photo send ambiguous (timeout after upload — may have delivered):",
            _te.message,
          );
          return "ambiguous";
        }
        logger.warn("[Relay] Telegram photo delivery error:", _te.message);
        return false;
      });
    if (_phOk === "ambiguous") {
      this._notifyDeliveryFailure(fileName, filePath);
    } else if (!_phOk) {
      logger.warn(`[Relay] ⚠️ Telegram photo FAILED for ${fileName} — falling back to document send`);
      const _docOk = await this.telegramRef._sendDocumentBuffer(buf, mime, fileName).catch((_te2) => {
        logger.warn("[Relay] Telegram photo→document fallback error:", _te2.message);
        return false;
      });
      if (_docOk) this._telegramFileDelivered = true;
      else this._notifyDeliveryFailure(fileName, filePath);
    } else {
      this._telegramFileDelivered = true;
    }
  }
}

async function _yarTgDocPath(buf, mime, fileName, filePath) {
  // ── VIDEO FIX 2026-08-18: send .mp4/.webm/.mov as INLINE playable video
  // (not a file attachment) so it renders in Telegram chatroom. Retry once
  // on transient failure before falling back to document send.
  const _vidExt = [".mp4", ".webm", ".mov", ".m4v", ".mkv"];
  const _isVideo = _vidExt.includes((path.extname(fileName) || "").toLowerCase());
  if (_isVideo) {
    try {
      let _vidOk = await this.telegramRef._sendVideoBuffer(buf, "video/mp4", fileName);
      if (!_vidOk) {
        // Retry once after 2s — transient network/API hiccup guard
        await new Promise((r) => setTimeout(r, 2000));
        _vidOk = await this.telegramRef._sendVideoBuffer(buf, "video/mp4", fileName);
      }
      if (_vidOk) {
        this._telegramFileDelivered = true;
      } else {
        // R16-F001c: resolve(false) runs .then() too — check the value
        const _vfOk = await this.telegramRef._sendDocumentBuffer(buf, mime, fileName).catch((_te) => {
          logger.warn("[Relay] Telegram video→document fallback error:", _te.message);
          return false;
        });
        if (_vfOk) this._telegramFileDelivered = true;
        else this._notifyDeliveryFailure(fileName, filePath);
      }
    } catch (_ve) {
      if (_ve && _ve._tgAmbiguous) {
        // [P2-15] Upload may have DELIVERED — the 2s retry and the
        // video→document fallback would both duplicate it. Notify instead.
        logger.warn("[Relay] Telegram video send ambiguous (may have delivered):", _ve.message);
        this._notifyDeliveryFailure(fileName, filePath);
      } else {
        logger.warn("[Relay] Telegram video delivery error:", _ve.message);
        const _vfOk2 = await this.telegramRef._sendDocumentBuffer(buf, mime, fileName).catch((_te) => {
          logger.warn("[Relay] Telegram video→document fallback error:", _te.message);
          return false;
        });
        if (_vfOk2) this._telegramFileDelivered = true;
        else this._notifyDeliveryFailure(fileName, filePath);
      }
    }
  } else {
    // R16-F001b: resolve(false) also runs .then() — the old code set the
    // delivered flag even when Telegram rejected the upload. Check the value.
    const _docOk2 = await this.telegramRef._sendDocumentBuffer(buf, mime, fileName).catch((_te) => {
      logger.warn("[Relay] Telegram document delivery error:", _te.message);
      return false;
    });
    if (_docOk2) this._telegramFileDelivered = true;
    else this._notifyDeliveryFailure(fileName, filePath);
  }
}

async function _yarPushDiscordSlack(isImage, buf, mime, fileName) {
  // 6 Push to other configured channels with direct refs (Discord, Slack) —
  //    best-effort, independently wrapped. Discord: multipart image upload;
  //    Slack: files.getUploadURLExternal + completeUploadExternal.
  if (isImage && buf.length <= 8 * 1024 * 1024) {
    try {
      if (this.discordRef?._lastChannelId && this.discordRef?.botToken) {
        // [W304 Fix4] native FormData — form-data package is undici-incompatible
        const _dcForm = new FormData();
        _dcForm.append("files[0]", new Blob([buf], { type: mime }), fileName);
        _dcForm.append("payload_json", JSON.stringify({ content: "[photo] " + fileName }));
        const _dcRes = await fetch(
          "https://discord.com/api/v10/channels/" + this.discordRef._lastChannelId + "/messages",
          {
            method: "POST",
            headers: { Authorization: "Bot " + this.discordRef.botToken },
            body: _dcForm,
            signal: AbortSignal.timeout(10000),
          },
        );
        if (_dcRes.ok) this._discordFileDelivered = true;
      }
    } catch (_dcErr) {
      logger.debug("[Relay] Discord image delivery failed (non-fatal):", _dcErr.message);
    }
    try {
      if (this.slackRef?.channelId && this.slackRef?.botToken) {
        const _urlRes = await fetch(
          "https://slack.com/api/files.getUploadURLExternal?filename=" +
            encodeURIComponent(fileName) +
            "&length=" +
            buf.length,
          {
            headers: { Authorization: "Bearer " + this.slackRef.botToken },
            signal: AbortSignal.timeout(8000),
          },
        );
        const _urlJson = await _urlRes.json();
        if (_urlJson.ok && _urlJson.upload_url) {
          // [W304 Fix4] native FormData — form-data package is undici-incompatible
          const _slForm = new FormData();
          _slForm.append("file", new Blob([buf], { type: mime }), fileName);
          await fetch(_urlJson.upload_url, {
            method: "POST",
            body: _slForm,
            signal: AbortSignal.timeout(15000),
          });
          await fetch("https://slack.com/api/files.completeUploadExternal", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + this.slackRef.botToken,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              files: [{ id: _urlJson.file_id, title: fileName }],
              channel_id: this.slackRef.channelId,
            }),
            signal: AbortSignal.timeout(8000),
          });
        }
      }
    } catch (_slErr) {
      logger.debug("[Relay] Slack image delivery failed (non-fatal):", _slErr.message);
    }
  }

}

async function _yarPushRichCardToPhone(ext, buf, mime, fileName, isImage) {
  // ── [W3 RICH-CARD-PHONE 2026-09-20] Push document/file rich cards to phone ──
  // Images already have phone push (upload path above). DOCX/PDF/XLSX/PPTX/chart PNG
  // and other non-image files previously reached Telegram/Discord but NEVER the phone.
  if (this.yoyLinkRef && this.yoyLinkRef.registeredDevices.length > 0 && !isImage) {
    try {
      const _docMedia = {
        type:
          ext === ".pdf"
            ? "pdf"
            : ext === ".docx" || ext === ".doc"
              ? "doc"
              : ext === ".xlsx" || ext === ".xls" || ext === ".csv"
                ? "xls"
                : ext === ".pptx"
                  ? "ppt"
                  : "file",
        name: fileName,
        mime: mime,
        size: buf.length,
      };
      // [W295/P3-3] inline cap tightened 2MB→700KB: Cloudflare DO WS frames max
      // 1MiB and 700KB→~0.93MiB base64 JSON stays safely under it. Larger files
      // travel as metadata chips (tooLarge) instead of frames the relay drops silently.
      if (buf.length <= 700 * 1024) {
        // Inline base64 — small documents render as tappable rich chips on phone
        _docMedia.data = "data:" + (mime || "application/octet-stream") + ";base64," + buf.toString("base64");
      } else {
        // >2MB: phone gets a metadata chip (no inline data) — desktop holds the file
        _docMedia.tooLarge = true;
      }
      await this.yoyLinkRef.send("", _docMedia, {
        targetToken: this.yoyLinkRef.registeredDevices[0].token,
      });
      logger.debug("[Relay] 📱 W3 rich-card → phone:", fileName, "(" + buf.length + " bytes)");
    } catch (_pcErr) {
      logger.debug("[Relay] W3 phone push failed (non-fatal):", _pcErr.message);
    }
  }
}
function wireYarDelivery() {
  // Wire up file-saved callback so relay can push files to phone after save_file tool
  if (this.yar?.toolExecutor) {
    this.yar.toolExecutor.onFileSaved = async (filePath, fileName, content) => {
      try {
        // [2026-10-15 FIX] Never push Office lock/temp files (~$foo.docx).
        // Root cause of "3rd docx card in chatroom cannot be opened".
        const _prepared = _yarPrepareFileContent(filePath, fileName, content);
        if (!_prepared) return;
        const { ext, mime, isImage, buf, dataUri } = _prepared;

        _yarPushDesktopIpc.call(this, fileName, filePath, mime, isImage, buf, dataUri);
        _yarSendRichCard.call(this, fileName, filePath, ext, buf);
        const _phoneMediaUrl = await _yarUploadMediaToRelay.call(this, dataUri, isImage, buf, mime, fileName);
        await _yarPushPhoneAndTrack.call(this, _phoneMediaUrl, isImage, fileName, mime, buf);
        await _yarPushTelegram.call(this, fileName, filePath, isImage, buf, mime);
        await _yarPushDiscordSlack.call(this, isImage, buf, mime, fileName);
        await _yarPushRichCardToPhone.call(this, ext, buf, mime, fileName, isImage);
      } catch (e) {
        logger.debug("[Relay] File delivery callback error:", e.message);
      }
    };
  }

  // ── Wire global.YAR so scheduled tasks can access the agent runner ──
  // relay-scheduled-tasks.js calls global.YAR.run() to execute scheduled tasks.
  // Without this assignment, scheduled tasks fall back to "AI engine not available".
  global.YAR = this.yar;
  logger.debug("[YAR] global.YAR assigned — scheduled task execution available");
  logger.debug("[YAR] YOY Agentic Runtime initialized");

  // ── Wire AI Email & Calendar Assistant ──────────────────────
  if (typeof global.wireAIAssistantExecutionFn === "function") {
    try {
      // [KEY-TRUTH 2026-11-17] Support-worker turns (email/calendar assistant)
      // serve traffic through yar.run — record the served key via the single
      // owner so /status stays truthful while assistant drafts run in background.
      global.wireAIAssistantExecutionFn((opts) =>
        Promise.resolve(this.yar.run(opts)).then((_ar) => {
          require("../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, _ar, null);
          return _ar;
        }),
      );
      logger.debug("[Relay] AI Email & Calendar Assistant wired to YAR");
    } catch (aiErr) {
      console.error("[Relay] AI Assistant wire failed:", aiErr.message);
    }
  }
}

module.exports = { wireYarDelivery };
