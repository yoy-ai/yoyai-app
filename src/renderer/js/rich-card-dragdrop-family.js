// Rich Card drag-drop + clipboard-paste family — extracted from rich-card-media.js Block 1a [AME C582]
// Verbatim move: initDragDrop IIFE + document paste handler + pendingAttachments ledger.
// Cross-file globals consumed at EVENT time only (none at load): preprocessImageClient
// (rich-card-media.js), normalizeAttachmentForYOY / showAttachmentPreview /
// ingestFolderAttachment (rich-card-attachment-family.js), showToast (ui-utilities.js),
// restoreChatInputFocus (context-menus.js). pendingAttachments (let) is OWNED here;
// consumers: rich-card-attachment-family.js (push) + index-tail.js (typeof-guarded read/write).
// biome-ignore lint/style/useConst: pendingAttachments is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
 
let pendingAttachments = [];

// -- Bounded degraded-trail (W1109 section-5 family pattern) ------------
// One line per (site, code), hard cap, identity only (err.code || err.name)
// -- NEVER err.message: dropped/pasted file names and clipboard payloads are
// user data and must not reach a log sink. Never throws: a failing trail
// must not break an attach that would otherwise succeed.
const _DD_TRAIL_CAP = 6;
const _ddTrailSeen = Object.create(null);
let _ddTrailEmitted = 0;

// Every degraded toast goes through here: showToast lives in ui-utilities.js
// and can be missing mid-boot, and a broken toaster must never swallow the
// failure path that produced the message.
function _ddSafeToast(msg) {
  try {
    showToast(msg, "error");
  } catch (_e) {
    /* expected: sink guard -- best-effort toast; the trail already recorded the real failure. safe to ignore */
  }
}

function _ddTrailCode(err) {
  try {
    const c = (err && (err.code || err.name)) || (err && err.constructor && err.constructor.name) || "unknown";
    return String(c).slice(0, 40);
  } catch (_) {
    return "unknown";
  }
}

function _ddTrail(site, code) {
  try {
    const _c = code || "unknown";
    const key = site + ":" + _c;
    if (_ddTrailSeen[key]) return null;
    // Mark BEFORE the cap check: a permanently broken dependency must not
    // turn into a per-event retry storm.
    _ddTrailSeen[key] = true;
    if (_ddTrailEmitted >= _DD_TRAIL_CAP) return null;
    _ddTrailEmitted++;
    const line = "[rich-card-dragdrop] degraded " + site + " (" + _c + ")";
    console.debug(line);
    try {
      window.YOY?.qaLogEvent?.(
        "attachment_degraded",
        { site: site, code: _c, source: "dragdrop" },
        { process: "renderer" },
      );
    } catch (_) {
      /* optional: QA telemetry sink -- non-fatal, safe to ignore */
    }
    return line;
  } catch (_) {
    return null;
  }
}

// ── #329 single owner: file → pendingAttachments (drop AND paste) ────
// The two paths were hand-copies and BOTH pushed unvalidated: 0-byte and
// >50MB files were admitted, and the success toast fired before the first
// read settled (w1109 lie-family: "toast said N added; nothing existed").
// One owner = one admission gate + one honest tally. Cap mirrors the
// send-side image cap (vision-client-http.js) — the only prior limit.
const _DD_MAX_BYTES = 50 * 1024 * 1024;
// Path-only admission (Boss report 2026-11-25: a 200MB file was rejected
// with "⚠️ Skipped … over 50MB" and no way forward). The 50MB number was
// never about policy: readAsDataURL() turns the whole file into a base64
// string in renderer heap (~1.37x on disk), so a 200MB file would need
// ~270MB of heap plus an IPC copy before the first byte reaches a model —
// and no model context can accept 200MB anyway. An Electron drop DOES
// carry the real filesystem path, so large non-image files are admitted
// WITHOUT reading a single byte: the main process indexes them from disk
// and the model reaches them by search, not by stuffing them in a prompt.
// Boss directive 2026-11-25 18:27: there is no file-size limit on admission. Bytes stay
// on disk; the model reaches them by tools, so a 2GB video and a 20KB note are the same
// shape of problem. The only real ceilings left are the ones that bound WORK (how much we
// read at once), and they must never refuse a file at the door.

function _ddTally() {
  const t = { left: 0, landed: 0 };
  t.add = () => {
    t.left++;
  };
  // [row 192] per-batch slot ledger for the count ceiling (see _ddAttachFile).
  t.batch = { reserved: 0, refused: 0 };
  t.settle = (ok) => {
    t.left--;
    if (ok) t.landed++;
    if (t.left <= 0) {
      if (t.landed > 0) showToast("✅ " + t.landed + " attachment(s) added", "success");
      // One honest sentence for everything the count ceiling turned away.
      const _n = t.batch.refused;
      if (_n > 0) {
        _ddSafeToast(
          "⚠️ " +
            _n +
            " " +
            (_n === 1 ? "file was" : "files were") +
            " not added — the limit is " +
            (typeof MAX_ATTACHMENTS === "number" ? MAX_ATTACHMENTS : 30) +
            " attachments per message. Send these first, then attach the rest.",
        );
      }
    }
  };
  return t;
}

// Single owner for every refusal: one trail site, one honest toast, one tally
// settle. Callers supply only the reason and the sentence the user reads.
function _ddReject(reason, message, tally) {
  // The slot was reserved on this file's behalf; a refusal hands it back.
  const _batch = tally && tally.batch ? tally.batch : null;
  if (_batch && _batch.reserved > 0) {
    _batch.reserved--;
    if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(_batch);
  }
  _ddTrail("admit_reject", reason);
  _ddSafeToast(message);
  if (tally) tally.settle(false);
  return false;
}

function _ddMb(bytes) {
  return Math.round((bytes || 0) / 1024 / 1024) + "MB";
}

function _ddAttachFile(file, source, tally) {
  if (!file || file.size === 0) {
    return _ddReject("zero_byte", "⚠️ Skipped " + ((file && file.name) || "file") + " (file is empty)", tally);
  }
  // Count ceiling (row 192): same owner as the picker, reserved before a byte is read.
  // `batch.used` counts the files of THIS drop/paste that already hold a slot but have
  // not landed in pendingAttachments yet, so a 31-file drop is cut at 30 and not at 60.
  const batch = tally && tally.batch ? tally.batch : null;
  if (typeof reserveAttachmentSlot === "function") {
    const _slotState = { used: pendingAttachments.length + (batch ? batch.reserved : 0) };
    if (!reserveAttachmentSlot(_slotState, file.name).ok) {
      if (batch) batch.refused++;
      return false;
    }
    if (batch) batch.reserved++;
  }
  const fileType = file.type.startsWith("image/")
    ? "image"
    : file.type.startsWith("video/")
      ? "video"
      : file.type.startsWith("audio/")
        ? "audio"
        : "file";
  // Electron exposes the real filesystem path on drag-and-drop only.
  const electronPath = source === "drop" ? window.YOY?.getFilePath?.(file) || null : null;

  if (file.size > _DD_MAX_BYTES) {
    // Admission has NO size gate. Anything with a real path is admitted path-only: the
    // bytes never enter renderer heap, and the model reaches them from disk. Large images
    // are admitted too, flagged needsDerivative so a vision-sized copy is made on read
    // (a 48MP photo is a downscale problem, not a rejection problem).
    if (electronPath) {
      pendingAttachments.push({
        type: fileType,
        url: null,
        name: file.name || "file",
        size: file.size,
        mimeType: file.type,
        path: electronPath,
        localPath: electronPath,
        originalPath: electronPath,
        pathOnly: true,
        needsDerivative: fileType === "image",
      });
      showAttachmentPreview();
      if (tally) tally.settle(true);
      return true;
    }
    // No path means no durable bytes anywhere (paste / browser upload). Nothing can be
    // admitted that cannot be persisted, so this is the one real refusal — and it names
    // the action that works.
    return _ddReject(
      "too_large",
      "⚠️ " +
        ((file && file.name) || "file") +
        " is " +
        _ddMb(file && file.size) +
        " and has no file on disk (pasted or uploaded) — drag it in from Finder so YOY can keep it and read it",
      tally,
    );
  }
  const reader = new FileReader();
  reader.onload = async (ev) => {
    // W1109: an async onload that rejects is an UNHANDLED rejection --
    // preprocess/normalize throwing meant the file silently never
    // appeared while the summary toast still claimed it was added.
    try {
      let imageUrl = ev.target.result;
      // v1.5.96: Client-side preprocess images to reduce TPM
      if (fileType === "image") {
        imageUrl = await preprocessImageClient(imageUrl);
      }
      const normalized = await normalizeAttachmentForYOY(
        {
          type: fileType,
          url: imageUrl,
          name: file.name || (source === "paste" ? "pasted-image.png" : "file"),
          size: file.size,
          mimeType: file.type,
          path: electronPath, // ← real filesystem path (Electron drop only)
        },
        source === "paste" ? "paste" : "upload",
      );
      // Preserve original path so sendMessage can pass it to chatroom backend
      if (electronPath && !normalized.localPath) normalized.localPath = electronPath;
      if (electronPath) normalized.originalPath = electronPath;
      pendingAttachments.push(normalized);
      showAttachmentPreview();
      if (source === "paste") {
        try {
          window.YOY?.qaLogEvent?.(
            "attachment_pasted",
            {
              mimeType: file.type,
              byteCount: file.size,
              source: "clipboard",
              previewCreated: true,
            },
            { process: "renderer" },
          );
        } catch (_e) {
          _ddTrail("paste_qa_log", _ddTrailCode(_e)); /* optional: QA telemetry sink -- non-fatal, preview continues */
        }
      }
      if (tally) tally.settle(true);
    } catch (_e) {
      if (tally && tally.batch) {
        tally.batch.reserved = Math.max(0, tally.batch.reserved - 1);
        if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(tally.batch);
      }
      const _c = _ddTrailCode(_e);
      _ddTrail(source === "paste" ? "paste_attach_failed" : "drop_attach_failed", _c);
      _ddSafeToast("⚠️ Could not attach " + (file.name || "file") + " (" + _c + ")");
      /* expected: attach pipeline failed -- trail + user toast ARE the handling */
      if (tally) tally.settle(false);
    }
  };
  reader.onerror = () => {
    if (tally && tally.batch) {
      tally.batch.reserved = Math.max(0, tally.batch.reserved - 1);
      if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(tally.batch);
    }
    const _c = _ddTrailCode(reader.error);
    _ddTrail(source === "paste" ? "paste_reader_failed" : "drop_reader_failed", _c);
    _ddSafeToast("⚠️ Could not read " + (file.name || "file") + " (" + _c + ")");
    if (tally) tally.settle(false);
  };
  reader.readAsDataURL(file);
  return true;
}

// -- Drag & Drop into chatroom --
(function initDragDrop() {
  const chatContainer = document.getElementById("chat-container");
  const overlay = document.getElementById("drop-overlay");
  if (!chatContainer || !overlay) return;

  let dragCounter = 0; // Track nested drag events

  chatContainer.addEventListener("dragenter", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter++;
    if (e.dataTransfer?.types?.includes("Files")) {
      overlay.classList.add("active");
    }
  });

  chatContainer.addEventListener("dragleave", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      overlay.classList.remove("active");
    }
  });

  chatContainer.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  chatContainer.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter = 0;
    overlay.classList.remove("active");

    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;

    // 📁 FOLDER DROP (v1.6.1): a dropped directory appears as ONE 0-byte
    // entry in dataTransfer.files. Resolve its real path and ingest the
    // whole tree into workspace/input — manifest attached, ZERO base64.
    const _dropEntries = e.dataTransfer?.items ? Array.from(e.dataTransfer.items) : [];
    let _folderHandled = false;
    // DEEP-079 FIX: directory detection has to be SYNCHRONOUS. The async
    // worker below only sets _folderHandled after its first await tick, so the
    // `if (_folderHandled)` guard further down ALWAYS saw false and a dropped
    // folder was queued through the file path too (folder ingest PLUS a bogus
    // 0-byte file attachment). Pre-scan the entries here with no await.
    for (const _di of _dropEntries) {
      if (_di.kind !== "file") continue;
      let _de = null;
      try {
        _de = _di.webkitGetAsEntry?.();
      } catch (_e) {
        _ddTrail(
          "drop_entry_prescan",
          _ddTrailCode(_e),
        ); /* expected: entry API failed on this item -- non-fatal, prescan continues */
      }
      if (_de && _de.isDirectory) {
        _folderHandled = true;
        break;
      }
    }
    // NOTE(v1.6.2): legacy 0-byte heuristic block REMOVED — it fired a bare
    // ingestFolder IPC that raced the webkitGetAsEntry path below, DOUBLE-COPYING
    // the dropped folder into workspace/input. Directory detection is now handled
    // exclusively by webkitGetAsEntry (reliable, works even when size>0).
    // Preferred: use entries to detect directories reliably (works even when size>0)
    (async () => {
      for (const item of _dropEntries) {
        if (item.kind !== "file") continue;
        let entry = null;
        try {
          entry = item.webkitGetAsEntry?.();
        } catch (_e) {
          _ddTrail(
            "drop_entry_resolve",
            _ddTrailCode(_e),
          ); /* expected: entry resolve failed -- non-fatal, this item is skipped */
        }
        if (entry && entry.isDirectory) {
          _folderHandled = true;
          // Electron: get real path of the top-level File for this item
          let dirPath = null;
          try {
            dirPath = window.YOY?.getFilePath?.(item.getAsFile?.()) || null;
          } catch (_e) {
            _ddTrail(
              "drop_getfilepath",
              _ddTrailCode(_e),
            ); /* expected: Electron path API unavailable -- non-fatal, fallbacks below */
          }
          // WISHCARD-FIX (2026-10-21): Chromium directories return null from
          // getAsFile() — the File entry for a dropped FOLDER lives in
          // dataTransfer.files (0-byte) and DOES carry a real path. Match by
          // entry name before giving up; also accept file:// URLs from the
          // entry.fullPath shape Electron exposes.
          if (!dirPath && files && files.length) {
            try {
              const _dirFile = Array.from(files).find((f) => f.name === entry.name && (!f.size || f.size === 0));
              if (_dirFile) dirPath = window.YOY?.getFilePath?.(_dirFile) || null;
            } catch (_e) {
              _ddTrail(
                "drop_dirfile_match",
                _ddTrailCode(_e),
              ); /* expected: 0-byte probe failed -- non-fatal, fullPath fallback below */
            }
          }
          if (!dirPath && entry.fullPath && /^(\/|[A-Za-z]:\\)/.test(entry.fullPath)) {
            dirPath = entry.fullPath;
          }
          if (!dirPath) {
            showToast("⚠️ Cannot resolve folder path", "error");
            continue;
          }
          await ingestFolderAttachment(dirPath, "drop");
        }
      }
    })().catch((_e) => {
      // W1109: this used to be an UNHANDLED rejection. The pre-scan had
      // already set _folderHandled, so the file path bailed out too --
      // a dropped folder that failed to ingest was a total silent no-op.
      const _c = _ddTrailCode(_e);
      _ddTrail("drop_folder_ingest", _c);
      _ddSafeToast("\u26a0\ufe0f Folder import failed (" + _c + ")");
    });
    if (_folderHandled) {
      restoreChatInputFocus(50);
      return;
    }

    // Process dropped files reuse the same logic as file picker (#329:
    // one owner — admission gate + honest tally, see _ddAttachFile)
    const _dropTally = _ddTally();
    for (const file of files) {
      if (_ddAttachFile(file, "drop", _dropTally)) _dropTally.add();
    }

    // Focus the input so user can type a caption
    restoreChatInputFocus(50);
  });
})();

// -- Also support paste from clipboard (Ctrl+V images) --
document.addEventListener("paste", (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;

  // v1.5.216 FIX (Boss 2026-10-09): Word/Excel/Outlook/Google Docs put
  // BOTH the selected text AND a rendered preview image of that text on
  // the clipboard (image flavor = fallback for apps without HTML
  // support). Treating that hidden preview as an attachment created a
  // broken "black box" attachment on every text paste. Industry
  // standard (Slack/Discord): if a string flavor exists, the image is
  // a rich-text preview — skip it and let the text paste clean.
  const hasTextFlavor = Array.from(items).some(
    (i) => i.kind === "string" && (i.type === "text/plain" || i.type === "text/html"),
  );

  const _pasteTally = _ddTally();
  let hasFiles = false;
  for (const item of items) {
    if (item.kind === "file") {
      if (hasTextFlavor && item.type.startsWith("image/")) {
        try {
          window.YOY?.qaLogEvent?.(
            "attachment_paste_skipped_text_preview",
            { mimeType: item.type, source: "clipboard" },
            { process: "renderer" },
          );
        } catch (_e) {
          _ddTrail("paste_qa_skip", _ddTrailCode(_e)); /* optional: QA telemetry sink -- non-fatal, skip continues */
        }
        continue; // hidden Word/Docs preview image — not a real attachment
      }
      hasFiles = true;
      const file = item.getAsFile();
      if (!file) continue;

      // #329: single owner — same admission gate + honest tally as drop.
      if (_ddAttachFile(file, "paste", _pasteTally)) _pasteTally.add();
    }
  }
  if (hasFiles) {
    restoreChatInputFocus(50);
    // #329: unconditional "Pasted from clipboard" success toast REMOVED —
    // the tally fires one honest summary when files actually land.
  }
});
