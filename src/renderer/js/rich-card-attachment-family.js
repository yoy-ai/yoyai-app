// Rich Card attachment-ingest family — extracted verbatim from rich-card-media.js (AME C574)
// Functions: pickFolderAttachment, ingestFolderAttachment, handleFolderPick, pickAttachment,
// handleFilePick, normalizeAttachmentForYOY, showAttachmentPreview (+ their window exports).
// Cross-file globals consumed: pendingAttachments (let, owned by rich-card-media.js),
// showToast() (ui-utilities.js). Loaded AFTER rich-card-media.js — see index.html defer order.
//
// W1109 §5: every failure below used to be a silent empty catch block or — worse — a
// resolve-only onerror handler that told the user nothing.  This block gives
// each site ONE bounded diagnostic line.  Identity only (err.code || err.name):
// never err.message, which carries the user's absolute path / file name.
const _ATT_TRAIL_CAP = 6;
const _attTrailSeen = Object.create(null);
let _attTrailEmitted = 0;
function _attTrailCode(err) {
  try {
    const id = (err && (err.code || err.name)) || (err && err.constructor && err.constructor.name) || "unknown";
    return String(id).slice(0, 40);
  } catch (_) {
    return "unknown";
  }
}
function _attTrail(site, err) {
  try {
    const code = _attTrailCode(err);
    const key = site + ":" + code;
    if (_attTrailSeen[key]) return key;
    // seen BEFORE the cap guard: a permanently broken dependency must not
    // turn into a retry storm once the cap is exhausted.
    _attTrailSeen[key] = true;
    if (_attTrailEmitted >= _ATT_TRAIL_CAP) return key;
    _attTrailEmitted++;
    console.debug("[AttachDegraded] " + site + " code=" + code);
    try {
      window.YOY?.qaLogEvent?.("attach_degraded", { site: site, code: code });
    } catch (_sinkErr) {
      console.debug("[AttachDegraded] sink_failed site=" + site);
    }
  } catch (_) {
    return site;
  }
  return site;
}
function _attSafeToast(msg, kind) {
  try {
    showToast(msg, kind);
    return true;
  } catch (_) {
    return false;
  }
}

// 📁 Folder attachment (v1.6.1): pick a whole directory via webkitdirectory
function pickFolderAttachment() {
  const fp = document.getElementById("folder-picker");
  if (fp) fp.click();
  restoreChatInputFocus(200);
}
// 📁 Ingest a real folder path into workspace/input and attach a manifest (no base64)
async function ingestFolderAttachment(folderPath, origin) {
  if (!folderPath || !window.YOY?.ingestFolder) return null;
  // Count ceiling (row 192): a folder manifest is ONE attachment (one chip), so it takes
  // one slot. Refuse before the copy starts — a refused folder must not copy for minutes.
  const _folderSlots = { used: pendingAttachments.length };
  if (typeof reserveAttachmentSlot === "function" && !reserveAttachmentSlot(_folderSlots, "📁 " + folderPath).ok) {
    showToast(
      "⚠️ Folder not added — the limit is " +
        (typeof MAX_ATTACHMENTS === "number" ? MAX_ATTACHMENTS : 30) +
        " attachments per message. Send these first, then attach the folder.",
      "error",
    );
    return null;
  }
  const progressId = "folder-ingest-progress";
  const progressNode = document.createElement("div");
  progressNode.id = progressId;
  progressNode.setAttribute("role", "status");
  progressNode.textContent = "已複製 0 個檔案";
  document.body.appendChild(progressNode);
  const removeProgress = () => progressNode.remove();
  const unsubscribe = window.YOY.onFolderIngestProgress?.((data) => {
    progressNode.textContent =
      "已複製 " + Number(data?.fileCount || 0) + " 個檔案（" + String(data?.currentName || "") + "）";
  });
  // A 5,000-file folder is a multi-minute copy. Until now the user saw NOTHING until
  // it finished — the same silence this fleet treats as a defect everywhere else.
  // We cannot stream per-file counts without a new IPC event bridge, so we do the two
  // honest things we can: say it started (with the folder name) and say how long it took.
  const _folderLabel = String(folderPath).split(/[\\/]/).filter(Boolean).pop() || "folder";
  const _startedAt = Date.now();
  try {
    showToast("📁 Importing " + _folderLabel + "… (large folders take a while)", "info");
  } catch (_toastErr) {
    console.debug("[FolderAttach] start toast failed:", _toastErr?.message || _toastErr);
  }
  try {
    const res = await window.YOY.ingestFolder({ folderPath, origin: origin || "drop" });
    const _elapsed = Math.max(1, Math.round((Date.now() - _startedAt) / 1000));
    if (!res?.success) {
      removeProgress();
      unsubscribe?.();
      if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(_folderSlots);
      showToast("⚠️ " + (res?.error || "Folder import failed") + " (after " + _elapsed + "s)", "error");
      return null;
    }
    const att = {
      type: "folder-manifest",
      folderName: res.folderName,
      manifestPath: res.manifestPath,
      inputDir: res.inputDir,
      fileCount: res.fileCount,
      totalBytes: res.totalBytes,
      skipped: res.skipped || 0,
      tree: res.tree || "",
      name: "📁 " + res.folderName + " (" + res.fileCount + " files)",
      size: res.totalBytes,
      mimeType: "text/yoy-folder-manifest",
    };
    removeProgress();
    unsubscribe?.();
    pendingAttachments.push(att);
    showAttachmentPreview();
    showToast(
      "📁 " +
        res.fileCount +
        " files imported in " +
        _elapsed +
        "s (saved to workspace input — AI will read on demand)",
      "success",
    );
    return att;
  } catch (e) {
    removeProgress();
    unsubscribe?.();
    if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(_folderSlots);
    console.error("[FolderAttach] ingest error:", e);
    showToast("⚠️ Folder import error: " + (e?.message || e), "error");
    return null;
  }
}
// 📁 webkitdirectory change handler
async function handleFolderPick(event) {
  const files = event.target.files;
  if (!files || files.length === 0) return;
  // Derive the real root folder path from the first file (Electron)
  let rootPath = null;
  try {
    const first = files[0];
    const abs = window.YOY?.getFilePath?.(first) || "";
    const rel = first.webkitRelativePath || first.name;
    const relDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    if (abs && relDir && abs.endsWith(relDir)) rootPath = abs.slice(0, abs.length - relDir.length - 1);
    else if (abs) rootPath = abs.slice(0, abs.lastIndexOf("/"));
  } catch (_e) {
    _attTrail("folder_path_resolve", _e);
  }
  if (rootPath) await ingestFolderAttachment(rootPath, "picker");
  else showToast("⚠️ Could not resolve folder path — try drag & drop", "error");
  event.target.value = "";
  restoreChatInputFocus(80);
}

function pickAttachment() {
  document.getElementById("file-picker").click();
  restoreChatInputFocus(200);
}

async function handleFilePick(event) {
  const files = event.target.files;
  if (!files || files.length === 0) {
    restoreChatInputFocus(80);
    return;
  }

  // Count ceiling (row 192): one ledger for the whole pick, reserved BEFORE a file is
  // read. A slot a refused file never took is handed to a later file in the same batch,
  // and the user is told ONCE per pick, with the real number.
  const _attSlots = { used: pendingAttachments.length };
  let _attCapRefused = 0;
  const tasks = [];
  for (const file of files) {
    // [2026-12-10, files :: files:failure-paths row 1451] An empty file is nothing to
    // attach. Drop and paste already say so in _ddAttachFile; this door staged it as a
    // normal chip with no notice, so the user only learned of it from the model's reply.
    // Refused before the size check and before a slot is taken: it costs no read, no slot.
    // Same sentence drop and paste use, so both doors say the same thing for one file.
    if (file.size === 0) {
      _attSafeToast("⚠️ Skipped " + (file.name || "file") + " (file is empty)", "error");
      continue;
    }
    // [2026-11-23 10:40 code review, open FAIL row 177] There was NO size limit in this path: a 26 MB attach was
    // accepted and the turn later failed with "No AI configured" plus a generic context warning, which the user reads
    // as "YOY is broken". Refuse at the door, with the real reason and the actual number.
    if (typeof checkAttachmentSize === "function") {
      const _fit = checkAttachmentSize(file.size, file.name);
      if (!_fit.ok) {
        _attSafeToast("⚠️ " + _fit.error, "error");
        _attTrail("attach_too_large", { name: file.name, size: file.size });
        continue;
      }
    }
    if (typeof reserveAttachmentSlot === "function" && !reserveAttachmentSlot(_attSlots, file.name).ok) {
      _attCapRefused++;
      continue;
    }
    tasks.push(
      new Promise((resolve) => {
        const reader = new FileReader();
        const fileType = file.type.startsWith("image/")
          ? "image"
          : file.type.startsWith("video/")
            ? "video"
            : file.type.startsWith("audio/")
              ? "audio"
              : "file";

        let pickerPath = null;
        try {
          pickerPath = window.YOY?.getFilePath?.(file) || null; // Electron 34+ webUtils
        } catch (_e) {
          _attTrail("picker_getfilepath", _e);
        }
        reader.onload = async (e) => {
          // settle-once: this promise is awaited by Promise.all(tasks). An
          // escape here used to hang the await for ever — the picker value
          // was never reset and every later pick silently piled up.
          try {
            let attachment = {
              type: fileType,
              url: e.target.result, // base64 data URL
              name: file.name,
              size: file.size,
              mimeType: file.type,
              path: pickerPath, // ← real filesystem path (Electron only)
            };
            try {
              attachment = await normalizeAttachmentForYOY(attachment, "picker");
            } catch (_e) {
              _attTrail("picker_normalize_failed", _e);
            }
            // Preserve original path through normalisation
            if (pickerPath && !attachment.localPath) attachment.localPath = pickerPath;
            if (pickerPath) attachment.originalPath = pickerPath;
            pendingAttachments.push(attachment);
            showAttachmentPreview();
          } catch (_e) {
            // The slot was taken on this file's behalf; a failed attach hands it back.
            if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(_attSlots);
            _attTrail("picker_attach_failed", _e);
            _attSafeToast("⚠️ Attachment could not be added — try again", "error");
          } finally {
            resolve();
          }
        };

        reader.onerror = () => {
          const _readErr = reader.error || { name: "NotReadableError" };
          if (typeof releaseAttachmentSlot === "function") releaseAttachmentSlot(_attSlots);
          _attTrail("picker_reader_failed", _readErr);
          _attSafeToast("⚠️ Could not read the selected file", "error");
          resolve();
        };
        reader.readAsDataURL(file);
      }),
    );
  }
  await Promise.all(tasks);
  // One honest sentence per pick for everything the count ceiling turned away.
  if (_attCapRefused > 0) {
    const _capWord = _attCapRefused === 1 ? "file was" : "files were";
    _attSafeToast(
      "⚠️ " +
        _attCapRefused +
        " " +
        _capWord +
        " not added — the limit is " +
        (typeof MAX_ATTACHMENTS === "number" ? MAX_ATTACHMENTS : 30) +
        " attachments per message. Send these first, then attach the rest.",
      "error",
    );
  }
  // Reset file picker for next use
  event.target.value = "";
  restoreChatInputFocus(80);
}

async function normalizeAttachmentForYOY(att, source = "upload") {
  if (!att?.url || !window.YOY?.mediaNormalize) return att;
  try {
    const result = await window.YOY.mediaNormalize({
      source,
      dataUri: att.url,
      name: att.name,
      mimeType: att.mimeType || "image/png",
    });
    if (result?.success && result.media) {
      const media = result.media;
      const normalizedType = media.kind === "pdf" ? "file" : media.kind || att.type;
      return {
        ...att,
        type: normalizedType,
        mediaId: media.id,
        media: media,
        url:
          media.kind === "image" || media.kind === "pdf"
            ? media.storage.dataUri || media.storage.fileUrl
            : media.storage.fileUrl,
        localPath: media.storage.filePath,
        fileUrl: media.storage.fileUrl,
        mimeType: media.mimeType,
        name: media.name || att.name,
      };
    }
  } catch (e) {
    console.error("[Media] Normalize error:", e);
  }
  return att;
}

function showAttachmentPreview() {
  let preview = document.getElementById("attachment-preview");
  if (!preview) {
    preview = document.createElement("div");
    preview.id = "attachment-preview";
    preview.style.cssText =
      "display:flex;gap:8px;flex-wrap:wrap;padding:8px 12px;border-bottom:1px solid var(--border);";
    const inputArea = document.querySelector(".input-area");
    inputArea.insertBefore(preview, inputArea.querySelector(".input-wrapper"));
  }
  preview.innerHTML = "";
  pendingAttachments.forEach((att, i) => {
    const item = document.createElement("div");
    item.style.cssText = "position:relative;display:inline-block;";
    if (att.type === "image") {
      const img = document.createElement("img");
      img.src = att.url;
      img.style.cssText = "width:60px;height:60px;object-fit:cover;border-radius:8px;border:2px solid var(--border);";
      item.appendChild(img);
    } else {
      // WISHCARD-FIX (2026-10-21): route by extension — real icon per family,
      // file-type chips click-open the original file. Was: every non-image
      // showed a bare 60px text tile ("Text"/".exe" UX complaint).
      const _ext = ((att.name || "").split(".").pop() || "").toLowerCase();
      const _iconMap = {
        pdf: "📕",
        doc: "📝",
        docx: "📝",
        odt: "📝",
        rtf: "📝",
        txt: "📄",
        md: "📝",
        pages: "📝",
        csv: "📊",
        xls: "📊",
        xlsx: "📊",
        ods: "📊",
        ppt: "📊",
        pptx: "📊",
        odp: "📊",
        numbers: "📊",
        zip: "🗜️",
        rar: "🗜️",
        "7z": "🗜️",
        tar: "🗜️",
        gz: "🗜️",
        dmg: "📦",
        exe: "⚙️",
        msi: "⚙️",
        app: "⚙️",
        deb: "⚙️",
        pkg: "⚙️",
        json: "🧾",
        xml: "🧾",
        yaml: "🧾",
        yml: "🧾",
        js: "🧾",
        ts: "🧾",
        py: "🧾",
        sh: "🧾",
        c: "🧾",
        cpp: "🧾",
        java: "🧾",
        swift: "🧾",
        go: "🧾",
        rs: "🧾",
        sql: "🧾",
        html: "🌐",
        htm: "🌐",
        mp3: "🎵",
        wav: "🎵",
        m4a: "🎵",
        flac: "🎵",
        aac: "🎵",
        ogg: "🎵",
        aiff: "🎵",
        mp4: "🎬",
        mov: "🎬",
        mkv: "🎬",
        avi: "🎬",
        webm: "🎬",
        wmv: "🎬",
        flv: "🎬",
        m4v: "🎬",
        heic: "🖼️",
        heif: "🖼️",
        tif: "🖼️",
        tiff: "🖼️",
        psd: "🖼️",
        ai: "🖼️",
        eps: "🖼️",
        raw: "🖼️",
        svg: "🖼️",
        eml: "✉️",
        msg: "✉️",
        ics: "📅",
        key: "🗝️",
      };
      const _icon = _iconMap[_ext] || "📎";
      const badge = document.createElement("div");
      badge.style.cssText =
        "width:60px;height:60px;border-radius:8px;border:2px solid var(--border);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;background:var(--background);text-align:center;padding:4px;cursor:pointer;";
      const _iconEl = document.createElement("div");
      _iconEl.style.cssText = "font-size:20px;line-height:1;";
      _iconEl.textContent = _icon;
      const _nameEl = document.createElement("div");
      _nameEl.style.cssText =
        "font-size:8px;opacity:0.75;word-break:break-all;line-height:1.1;max-height:22px;overflow:hidden;";
      _nameEl.textContent = att.name.length > 14 ? att.name.substring(0, 12) + "…" : att.name;
      badge.appendChild(_iconEl);
      badge.appendChild(_nameEl);
      const _openPath = att.localPath || att.originalPath || att.path || null;
      if (_openPath) {
        badge.title = "Click to open";
        badge.onclick = () => {
          if (typeof window.YOY?.openFile !== "function") {
            _attTrail("badge_open_unavailable", { name: "NotSupported" });
            return;
          }
          try {
            window.YOY.openFile(_openPath);
          } catch (_e) {
            _attTrail("badge_open_failed", _e);
            _attSafeToast("⚠️ Could not open the attachment file", "error");
          }
        };
      }
      item.appendChild(badge);
    }
    // Remove button
    const removeBtn = document.createElement("button");
    removeBtn.textContent = "🗑️";
    removeBtn.style.cssText =
      "position:absolute;top:-4px;right:-4px;width:18px;height:18px;border-radius:50%;border:none;background:var(--danger);color:white;font-size:12px;cursor:pointer;display:flex;align-items:center;justify-content:center;";
    removeBtn.onclick = () => {
      pendingAttachments.splice(i, 1);
      showAttachmentPreview();
    };
    item.appendChild(removeBtn);
    preview.appendChild(item);
  });
  if (pendingAttachments.length === 0 && preview) {
    preview.remove();
  }
}

// ── Window exports (moved verbatim from rich-card-media.js) ──
window.pickAttachment = pickAttachment;
window.pickFolderAttachment = pickFolderAttachment;
window.handleFolderPick = handleFolderPick;
window.ingestFolderAttachment = ingestFolderAttachment;
window.handleFilePick = handleFilePick;
window.normalizeAttachmentForYOY = normalizeAttachmentForYOY;
window.showAttachmentPreview = showAttachmentPreview;
