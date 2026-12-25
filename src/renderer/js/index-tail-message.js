// C103: index-tail-message.js - extracted from index-tail.js by AME (HugoDay) 2026-10-20
// addMessage zone lineage + content are owned by the sha256 snapshot pin in r102-index-tail-message-split.test.js; nested normalizeMediaKey travels with the zone
// load order: index-inline-1 < stream-done < index-tail < THIS < families < footer < inline-2 (all cross-file deps are call-time)
// 2026-11-08 (Boss blocker): addMessage must NEVER throw. A single poisoned
// history message (bad shape / render-path edge case) previously threw out of
// addMessage, aborted the whole boot-render loop, and — because the boot mutex
// was already claimed — left the chatroom permanently blank after restart
// ("chat history disappeared after restart"). This thin wrapper guarantees:
// render errors degrade to a raw text bubble (or null), never propagate.
// ── [T2-BC] Media-URL token scan — SINGLE OWNER ─────────────────────────────
// ROOT CAUSE (debt T2-BC, 2026-11-16): both media sweeps below used
// `[^\s\)]+\.(?:png|…)(?:\?[^\s\)]*)?` — TWO unbounded quantifiers wrapped
// around an extension alternation. That shape is O(n^2) on many-scheme-restart
// input: measured imgUrl 6.86ms@10k -> 424.60ms@80k (x3.9-4.1 PER DOUBLING) on
// chat text, i.e. a renderer hot-path ReDoS. security/detect-unsafe-regex
// flagged both sites (L113 / L199).
// CURE: ONE single-quantifier token capture (probed 2026-11-16: rule does NOT
// fire on it) + an extension test done with indexOf/slice. No second regex is
// needed — the trailing query tail is retained by slicing, never by a group.
const MEDIA_IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"];
const MEDIA_VIDEO_EXTS = [".mp4", ".webm", ".mov"];

// Returns the media URL (extension + any trailing query kept, exactly at the
// old greedy regex's truncation point) or "" when no extension fits.
const mediaUrlFromToken = (token, exts) => {
  const lowered = token.toLowerCase();
  let cut = -1;
  for (const ext of exts) {
    const at = lowered.lastIndexOf(ext);
    if (at === -1) continue;
    let end = at + ext.length;
    if (token.indexOf("?", end) === end) end = token.length; // keep query tail
    if (end > cut) cut = end;
  }
  return cut === -1 ? "" : token.slice(0, cut);
};

const collectMediaUrls = (text, exts) => {
  const urls = [];
  const re = /(https?:\/\/[^\s\)]+)/gi; // literal => fresh state on every call
  let m;
  while ((m = re.exec(text)) !== null) {
    const url = mediaUrlFromToken(m[1], exts);
    if (url) urls.push(url);
  }
  return urls;
};

function addMessage(text, role, mediaAttachments, usage, meta) {
  try {
    return addMessageUnsafe(text, role, mediaAttachments, usage, meta);
  } catch (_renderErr) {
    try {
      const messages =
        (typeof _historyStaging !== "undefined" && _historyStaging) ||
        document.getElementById("messages");
      if (!messages) return null;
      const div = document.createElement("div");
      div.className = "message " + (role === "user" ? "user" : "assistant");
      div.textContent =
        typeof text === "string" ? text.slice(0, 20000) : String(text == null ? "" : text);
      messages.appendChild(div);
      log(
        "addMessage: render error — degraded to raw bubble: " +
          (_renderErr && _renderErr.message ? _renderErr.message : String(_renderErr)),
      );
      return div;
    } catch (_e2) {
      log("addMessage: total render failure suppressed (no DOM target)");
      return null;
    }
  }
}

// ── single-owner helpers (debt row 5.5, 2026-11-18) ─────────────────────────
const _scanMatches = (text, re, fn) => {
  let m;
  while ((m = re.exec(text)) !== null) fn(m);
};
const _pushUniqueMedia = (list, media) => {
  if (!list.find((m) => m.url === media.url)) list.push(media);
};
const _toFileUrl = (p) => "file:///" + p.replace(/\\/g, "/");

// Single owners for the file-IPC paths: _ipcFileOp resolves a rejected
// save/download promise to { success:false, error }; _dlName derives the
// download filename (was 5 catch-clones + 2 diverging filename derivations).
const _ipcFileOp = (p) => p.catch((err) => ({ success: false, error: err?.message || String(err) }));
const _DL_EXT = { pdf: "pdf", xls: "xlsx", xlsx: "xlsx", csv: "xlsx", spreadsheet: "xlsx", doc: "docx", docx: "docx", document: "docx" };
const _dlName = (m) => m.name || "download." + (_DL_EXT[m.type] || "bin");
const _toastSave = (res, fname) =>
  showToast(
    res?.success ? "Saved: " + fname : "Save failed: " + (res?.error || "unknown"),
    res?.success ? "success" : "error",
  );
const _saveRemoteToast = async (url, fname) => {
  if (url.startsWith("http") && window.YOY?.downloadAndOpen) {
    _toastSave(await _ipcFileOp(window.YOY.downloadAndOpen(url, fname)), fname);
  } else if (url.startsWith("data:") && window.YOY?.saveDataUri) {
    _toastSave(await _ipcFileOp(window.YOY.saveDataUri(url, fname)), fname);
  } else {
    window.YOY?.openExternal?.(url);
  }
};

// EMPTY-BUBBLE-FIX (2026-09-05): assistant messages with no visible text and
// no media must NEVER create a bubble. Empty-content turns (pure tool calls,
// aborted streams, media-only replies) previously rendered as blank bubbles.
const _isEmptyAssistantBubble = (text, role, mediaAttachments) => {
  if (role !== "assistant") return false;
  const _txt = typeof text === "string" ? text.trim() : "";
  const _hasMedia = Array.isArray(mediaAttachments) && mediaAttachments.length > 0;
  const _isError = typeof text === "string" && /^\s*⚠️/.test(text);
  return !_txt && !_hasMedia && !_isError;
};

// DOM-level dedup for assistant messages: stream-done/onNewChat timing race
// caused duplicate bubbles. (1) _lastStreamedText match within 5s; (2) DOM
// dataset.rawText fallback when the timing window is wider.
const _isDuplicateAssistantBubble = (text, role) => {
  if (!(role === "assistant" && text && text.length > 10)) return false;
  const incomingKey = text.trim().substring(0, 120);
  if (_lastStreamedText && Date.now() - _lastStreamedAt < 5000) {
    const streamedKey = _lastStreamedText.trim().substring(0, 120);
    if (streamedKey && streamedKey === incomingKey) return true;
  }
  const allBubbles = document.querySelectorAll("#messages .message.assistant .message-bubble");
  const lastBubble = allBubbles.length > 0 ? allBubbles[allBubbles.length - 1] : null;
  if (lastBubble) {
    const rawText = lastBubble.dataset.rawText;
    if (rawText && rawText !== "undefined" && rawText.trim().substring(0, 120) === incomingKey) return true;
  }
  return false;
};

const _extractInlineMedia = (text) => {
  const inlineMedia = [];
  // [2026-11-20 Charles] A message body is not guaranteed to be a string. Content-part arrays, tool payloads and
  // error objects all reach this function, and every branch below calls cleanText.replace(...) — which threw
  // "cleanText.replace is not a function" as an uncaught exception on a live instance (J14 evidence, 2026-11-20).
  if (typeof text !== "string") {
    try {
      text = text == null ? "" : typeof text === "object" ? JSON.stringify(text) : String(text);
    } catch (coerceErr) {
      // mitigation; root cause is row 1 (producer boundary, owner: src/chatroom/stream-done-text.js).
      // [2026-11-21 night repair] #4278 left this catch swallowing (census SILENT).
      // A body that cannot even be coerced is a payload bug worth seeing in the log.
      // (console.warn, not the local log(): the census only credits member-form handlers.)
      console.warn("[YOY addMessage] media text coercion failed:", coerceErr && coerceErr.message);
      text = "";
    }
  }
  let cleanText = text;
  // Detect image URLs in text (common AI response patterns)
  // [T2-BC] token scan + extension test — single owner: collectMediaUrls
  for (const url of collectMediaUrls(text, MEDIA_IMAGE_EXTS)) {
    inlineMedia.push({ type: "image", url });
  }
  // Detect DALL-E / OpenAI generated image URLs (don't end in file extension)
  // v1.5.86: Broadened regex to catch all OpenAI image CDN patterns (not just oaidalleapiprodscus)
  _scanMatches(text, /(https?:\/\/oai[a-z0-9.-]+[^\s)"'<>]+)/gi, (dalleMatch) =>
    _pushUniqueMedia(inlineMedia, { type: "image", url: dalleMatch[1] }),
  );
  // Detect base64 image data
  _scanMatches(text, /!\[([^\]]*)\]\((data:image\/[^)]+)\)/g, (b64Match) => {
    inlineMedia.push({ type: "image", url: b64Match[2], alt: b64Match[1] });
    cleanText = cleanText.replace(b64Match[0], "");
  });
  // Detect markdown image links ![alt](url) - supports http(s) AND local file paths
  _scanMatches(text, /!\[([^\]]*)\]\(([^)]+)\)/g, (mdMatch) => {
    let imgSrc = mdMatch[2];
    // Convert local Windows file paths to file:// protocol for Electron
    if (/^[A-Z]:\\/i.test(imgSrc) || imgSrc.startsWith("/")) imgSrc = _toFileUrl(imgSrc);
    _pushUniqueMedia(inlineMedia, { type: "image", url: imgSrc, alt: mdMatch[1] });
    cleanText = cleanText.replace(mdMatch[0], "");
  });
  // Knowledge Base thumbnails — 📸 thumbnail: /path/to/file.jpg (async inject later)
  const kbThumbPaths = [];
  _scanMatches(text, /📸\s*thumbnail:\s*([^\n]+)/g, (kbThumbMatch) => {
    kbThumbPaths.push(kbThumbMatch[1].trim());
    cleanText = cleanText.replace(kbThumbMatch[0], "");
  });
  // v1.5.86: Detect bare local file paths to images (from generate_image tool)
  _scanMatches(text, /((?:[A-Z]:\\[^\s"'<>]+|\/Users\/[^\s"'<>]+)\.(?:png|jpg|jpeg|gif|webp|bmp))/gi, (localMatch) => {
    _pushUniqueMedia(inlineMedia, { type: "image", url: _toFileUrl(localMatch[1] || localMatch[2]) });
    cleanText = cleanText.replace(localMatch[0], "");
  });
  // v1.5.202: Detect local video file paths (from generate_video tool)
  _scanMatches(text, /((?:[A-Z]:\\[^\s"'<>]+|\/Users\/[^\s"'<>]+)\.(?:mp4|webm|mov))/gi, (localVidMatch) => {
    _pushUniqueMedia(inlineMedia, { type: "video", url: _toFileUrl(localVidMatch[1] || localVidMatch[2]) });
    cleanText = cleanText.replace(localVidMatch[0], "");
  });
  // v1.5.202: Detect markdown video links [🎬 Generated Video](url)
  _scanMatches(text, /\[🎬[^\]]*\]\(([^)]+)\)/g, (mdVidMatch) => {
    _pushUniqueMedia(inlineMedia, { type: "video", url: mdVidMatch[1] });
    cleanText = cleanText.replace(mdVidMatch[0], "");
  });
  // v1.5.202: Detect remote video URLs with .mp4/.webm/.mov extension
  // [T2-BC] token scan + extension test — single owner: collectMediaUrls
  for (const url of collectMediaUrls(text, MEDIA_VIDEO_EXTS)) {
    _pushUniqueMedia(inlineMedia, { type: "video", url });
  }
  return { inlineMedia, cleanText, kbThumbPaths };
};

// Thinking block extraction (Charles, 29 Mar 2026) — <yoy-think>...</yoy-think>
// injected by OllamaBridge when think:true
const _extractThinking = (cleanText) => {
  const thinkMatch = cleanText.match(/^<yoy-think>([\s\S]*?)<\/yoy-think>\n?([\s\S]*)$/);
  if (!thinkMatch) return { thinkingContent: null, cleanText };
  return { thinkingContent: thinkMatch[1].trim(), cleanText: thinkMatch[2].trim() };
};

// Markdown formatting (v1.5.214: marked.parse for real markdown; regex chain is
// the fallback so history restore never re-formats the inside of code blocks)
const _formatMessageHtml = (cleanText) => {
  if (typeof marked !== "undefined" && marked.parse) {
    try {
      return marked.parse(cleanText);
    } catch (_mdErr) {
      return cleanText.replace(/\n/g, "<br>");
    }
  }
  return cleanText
    .replace(
      /```(\w*)\n?([\s\S]*?)```/g,
      '<pre style="background:var(--primary-light);color:#1e4a7a;padding:12px;border-radius:8px;overflow-x:auto;font-size:13px;border:1px solid #BFDBFE;"><code>$2</code></pre>',
    )
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.*?)\*/g, "<em>$1</em>")
    .replace(/`(.*?)`/g, '<code style="background:#f3f4f6;padding:2px 4px;border-radius:3px;">$1</code>')
    .replace(/\n/g, "<br>");
};

// Make plain URLs clickable (whitelist: no backtick/CJK bleed; never re-linkify
// inside a generated href/src/url() attribute — nested anchors corrupt markup)
const _linkifyUrls = (formatted, inlineMedia) =>
  formatted.replace(/(https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!$&*+,;=%'-]+)/g, (match, _p1, offset, full) => {
    if (inlineMedia.find((m) => m.url === match)) return "";
    const _pre = full.slice(Math.max(0, offset - 24), offset);
    if (/(href|src)\s*=\s*["']?\s*$|url\(["']?\s*$/i.test(_pre)) return match;
    return (
      '<a href="#" onclick="event.preventDefault();window.YOY?.openExternal?.(\'' +
      match.replace(/'/g, "\\'") +
      '\')" style="color:var(--primary);text-decoration:underline;word-break:break-all;">' +
      match +
      "</a>"
    );
  });

// ── Thinking block (render before main content) ─────────────────────
const _appendThinkingBlock = (bubble, thinkingContent, role) => {
  if (!(thinkingContent && role === "assistant")) return;
  const thinkBlock = document.createElement("div");
  thinkBlock.className = "yoy-thinking-block";
  thinkBlock.innerHTML =
    "<div class=\"yoy-thinking-header\" onclick=\"this.closest('.yoy-thinking-block').classList.toggle('expanded')\">" +
    '<i class="yoy-thinking-chevron">▶</i>' +
    "<span>💭 Thinking…</span>" +
    '<span style="margin-left:auto;font-size:10px;opacity:0.6;font-weight:400;">click to expand</span>' +
    "</div>" +
    '<div class="yoy-thinking-body">' +
    thinkingContent.replace(/</g, "&lt;").replace(/>/g, "&gt;") +
    "</div>";
  bubble.appendChild(thinkBlock);
};

// v1.5.92 media dedup (prevent same image showing twice); normalizeMediaKey
// stays nested per the zone-lineage contract (r102 G6)
const _dedupeMedia = (mediaAttachments, inlineMedia) => {
  function normalizeMediaKey(media) {
    const raw = media?.url || media?.path || "";
    if (!raw) return "";
    if (raw.startsWith("data:image/")) {
      return raw.slice(0, 120);
    }
    if (/^[A-Z]:\\/i.test(raw) || raw.startsWith("/")) {
      return "file:///" + raw.replace(/\\/g, "/");
    }
    return raw;
  }
  const seenUrls = new Set();
  return [...(mediaAttachments || []), ...inlineMedia].filter((m) => {
    const key = normalizeMediaKey(m);
    if (!key) return true;
    if (seenUrls.has(key)) return false;
    seenUrls.add(key);
    return true;
  });
};

const FILE_MEDIA_TYPES = new Set([
  "file", "doc", "docx", "pdf", "xls", "xlsx", "csv", "document", "spreadsheet", "generic_file",
]);
const FILE_ICON = {
  doc: "📝",
  docx: "📝",
  pdf: "📄",
  xls: "📊",
  xlsx: "📊",
  csv: "📊",
  document: "📝",
  spreadsheet: "📊",
  generic_file: "📎",
  file: "📎",
};

const _renderImage = (mediaContainer, media) => {
  const img = document.createElement("img");
  img.src = media.url || media.path;
  img.alt = media.alt || "Image";
  img.style.cssText =
    "max-width:100%;max-height:300px;border-radius:8px;cursor:pointer;display:block;margin:4px 0;";
  img.onclick = (e) => {
    e.stopPropagation();
    openMediaViewer(img.src, "image");
  };
  img.onerror = () => {
    img.style.display = "none";
  };
  mediaContainer.appendChild(img);
};

const _renderVideo = (mediaContainer, media) => {
  const _src = media.url || media.path || "";
  const _vExt = (_src.split(".").pop() || "").split("?")[0].toLowerCase();
  // Chromium can't decode these codecs natively — show a friendly chip
  // instead of a blank player. mp4/webm/unknown → native player.
  const _nonNative = ["mov", "avi", "mkv", "flv", "wmv"].includes(_vExt);
  if (_nonNative) {
    const vidFallback = document.createElement("div");
    vidFallback.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:12px 14px;background:rgba(0,0,0,0.06);border-radius:8px;margin:4px 0;font-size:13px;color:var(--text);border:1px solid rgba(0,0,0,0.10);cursor:pointer;";
    vidFallback.innerHTML =
      "🎬 " +
      (_vExt ? _vExt.toUpperCase() : "Video") +
      ' video — <span style="opacity:0.65;">inline preview not supported, click to open</span>';
    vidFallback.onclick = () => {
      if (typeof openMediaViewer === "function") openMediaViewer(_src, "video");
    };
    mediaContainer.appendChild(vidFallback);
  } else {
    const video = document.createElement("video");
    video.src = _src;
    video.controls = true;
    video.preload = "metadata";
    video.style.cssText = "max-width:100%;max-height:300px;border-radius:8px;display:block;margin:4px 0;";
    mediaContainer.appendChild(video);
  }
};

const _renderAudio = (mediaContainer, media) => {
  const audio = document.createElement("audio");
  audio.src = media.url || media.path;
  audio.controls = true;
  audio.style.cssText = "width:100%;margin:4px 0;";
  mediaContainer.appendChild(audio);
};

// Right-click context menu — Save / Save As / Copy Link (file chips)
const _attachFileCtxMenu = (fileDiv, media) => {
  fileDiv.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    _closeDeskCtx();
    const _fUrl = media.url || media.fileUrl || "";
    const _fName = _dlName(media);
    const menu = document.createElement("div");
    menu.id = "desk-ctx-menu";
    menu.className = "desk-ctx";
    const ctxItems = [
      {
        label: "Save to Downloads",
        action: async () => {
          _closeDeskCtx();
          if (!_fUrl) return;
          await _saveRemoteToast(_fUrl, _fName);
        },
      },
      {
        label: "Save As...",
        action: async () => {
          _closeDeskCtx();
          if (!_fUrl) return;
          if (window.YOY?.downloadSaveAs) {
            const res = await _ipcFileOp(window.YOY.downloadSaveAs(_fUrl, _fName));
            if (res?.success) showToast("Saved: " + res.path.split("/").pop(), "success");
            else if (!res?.canceled) showToast("Save failed: " + (res?.error || "unknown"), "error");
          }
        },
      },
      { sep: true },
      {
        label: "Copy link",
        action: () => {
          _closeDeskCtx();
          window
            ._writeClipboard(_fUrl)
            .then((ok) => showToast(ok ? "Link copied" : "Copy failed", ok ? "success" : "error"));
        },
      },
      {
        label: "Open in browser",
        action: () => {
          _closeDeskCtx();
          window.YOY?.openExternal?.(_fUrl);
        },
      },
    ];
    ctxItems.forEach((item) => {
      if (item.sep) {
        const s = document.createElement("div");
        s.className = "desk-ctx-sep";
        menu.appendChild(s);
        return;
      }
      const el = document.createElement("div");
      el.className = "desk-ctx-item";
      el.textContent = item.label;
      el.addEventListener("mousedown", (ev) => {
        ev.stopPropagation();
        item.action();
      });
      menu.appendChild(el);
    });
    document.body.appendChild(menu);
    // Position near cursor, keep on screen
    const mw = 200,
      mh = menu.offsetHeight || 160;
    menu.style.left = Math.min(e.clientX, window.innerWidth - mw - 8) + "px";
    menu.style.top = Math.min(e.clientY, window.innerHeight - mh - 8) + "px";
    menu.style.position = "fixed";
    setTimeout(
      () =>
        document.addEventListener("mousedown", _closeDeskCtx, {
          once: true,
        }),
      50,
    );
  });
};

// ── In-chat file preview (PDF / HTML / text families) ──────────────────────
// [2026-12-24] Before this, EVERY file chip called openFile() and left the app,
// so a PDF, a saved web page or a CSV could never be previewed in the chatroom.
// Returns true when it opened the overlay, false when the type is not
// previewable in place (caller falls back to the OS app).
const _PREVIEW_HTML_EXT = new Set(["html", "htm", "xhtml"]);
const _PREVIEW_TEXT_EXT = new Set([
  "txt", "md", "markdown", "csv", "json", "log", "xml", "yml", "yaml", "ini",
]);
function _openFilePreview(path, name) {
  try {
    const src = String(path || "");
    const isRemoteSrc = /^(https?:|data:)/i.test(src);
    let _blobUrl = null;
    const ext = ((name || src).split(".").pop() || "").split("?")[0].toLowerCase();
    const isPdf = ext === "pdf";
    const isHtml = _PREVIEW_HTML_EXT.has(ext);
    const isText = _PREVIEW_TEXT_EXT.has(ext);
    if (!isPdf && !isHtml && !isText) return false;

    const overlay = document.createElement("div");
    overlay.className = "file-preview-overlay";
    overlay.style.cssText =
      "position:fixed;inset:0;background:rgba(0,0,0,0.72);z-index:9998;display:flex;align-items:center;justify-content:center;padding:24px;";
    const box = document.createElement("div");
    box.style.cssText =
      "width:min(1100px,94vw);height:min(88vh,900px);background:#fff;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 16px 48px rgba(0,0,0,.45);";
    const bar = document.createElement("div");
    bar.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid #e5e5e5;font-size:13px;font-weight:600;color:#111;";
    const nm = document.createElement("span");
    nm.textContent = name || path.split("/").pop() || "File";
    nm.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    const openBtn = document.createElement("button");
    openBtn.textContent = "Open in app";
    openBtn.style.cssText =
      "font-size:12px;padding:4px 10px;border:1px solid #ccc;border-radius:6px;background:#f7f7f7;cursor:pointer;color:#111;";
    openBtn.onclick = () => window.YOY?.openFile?.(path);
    const closeBtn = document.createElement("button");
    closeBtn.textContent = "✕";
    closeBtn.style.cssText = "font-size:14px;padding:2px 8px;border:none;background:transparent;cursor:pointer;color:#111;";
    closeBtn.onclick = () => {
      try {
        if (_blobUrl) URL.revokeObjectURL(_blobUrl);
      } catch (_e) {
        console.debug("[FilePreview] revoke failed:", (_e && _e.message) || _e);
      }
      overlay.remove();
    };
    bar.appendChild(nm);
    bar.appendChild(openBtn);
    bar.appendChild(closeBtn);
    box.appendChild(bar);

    const body = document.createElement("div");
    body.style.cssText = "flex:1;overflow:auto;background:#fafafa;";
    // [2026-12-24] A preview source can be a local path, a data: URI (attached file)
    // or an https URL (web file). Remote/data sources become a Blob URL first: the CSP
    // allows frame-src blob:/file: (never https:), and Chromium refuses data: in a frame.
    const _useBlob = (frame, blob) => {
      _blobUrl = URL.createObjectURL(blob);
      frame.src = _blobUrl;
    };
    if (isPdf || isHtml) {
      const fr = document.createElement("iframe");
      fr.style.cssText = "width:100%;height:100%;border:0;background:#fff;";
      if (isHtml) fr.setAttribute("sandbox", "allow-scripts");
      body.appendChild(fr);
      if (/^data:/i.test(src)) {
        try {
          const _i = src.indexOf(",");
          const _head = src.slice(5, _i);
          const _body = src.slice(_i + 1);
          const _mime = (_head.split(";")[0] || "application/pdf").trim();
          const _bytes = /;base64/i.test(_head)
            ? Uint8Array.from(atob(_body), (c) => c.charCodeAt(0))
            : new TextEncoder().encode(decodeURIComponent(_body));
          _useBlob(fr, new Blob([_bytes], { type: _mime }));
        } catch (_e) {
          console.warn("[FilePreview] data URI decode failed:", (_e && _e.message) || _e);
          fr.srcdoc = "(could not decode this file)";
        }
      } else if (/^https?:/i.test(src)) {
        fr.srcdoc = "(loading…)";
        fetch(src, { signal: AbortSignal.timeout(30000) })
          .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("HTTP " + r.status))))
          .then((b) => _useBlob(fr, b))
          .catch(() => {
            fr.srcdoc = "(could not load this file)";
          });
      } else {
        fr.src = "file://" + src;
      }
    } else {
      const pre = document.createElement("pre");
      pre.style.cssText =
        "margin:0;padding:14px;font-size:12.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:#111;";
      pre.textContent = "Loading…";
      body.appendChild(pre);
      const _setText = (t) => {
        pre.textContent = t != null ? String(t).slice(0, 400000) : "(could not read this file)";
      };
      const _fail = () => _setText(null);
      if (/^data:/i.test(src)) {
        try {
          const _i = src.indexOf(",");
          const _head = src.slice(5, _i);
          const _body = src.slice(_i + 1);
          _setText(
            /;base64/i.test(_head)
              ? new TextDecoder().decode(Uint8Array.from(atob(_body), (c) => c.charCodeAt(0)))
              : decodeURIComponent(_body),
          );
        } catch (_e) {
          console.warn("[FilePreview] data URI decode failed:", (_e && _e.message) || _e);
          _fail();
        }
      } else if (/^https?:/i.test(src)) {
        fetch(src, { signal: AbortSignal.timeout(15000) })
          .then((r) => (r.ok ? r.text() : Promise.reject(new Error("HTTP " + r.status))))
          .then(_setText)
          .catch(_fail);
      } else {
        Promise.resolve(window.YOY?.readFile?.(path))
          .then((res) => {
            _setText(typeof res === "string" ? res : res && (res.text || res.content));
          })
          .catch(_fail);
      }
    }
    box.appendChild(body);
    overlay.appendChild(box);
    overlay.onclick = (e) => {
      if (e.target !== overlay) return;
      try {
        if (_blobUrl) URL.revokeObjectURL(_blobUrl);
      } catch (_e) {
        console.debug("[FilePreview] revoke failed:", (_e && _e.message) || _e);
      }
      overlay.remove();
    };
    document.body.appendChild(overlay);
    return true;
  } catch (e) {
    console.debug("[FilePreview] skipped:", (e && e.message) || e);
    return false;
  }
}

// File chip — handles all file types from any connector
const _renderFileChip = (mediaContainer, media) => {
  const icon = FILE_ICON[media.type] || "📎";
  const fileDiv = document.createElement("div");
  // Use explicit contrast colours — var(--background) was invisible on white user bubbles
  fileDiv.style.cssText =
    "display:flex;align-items:center;gap:8px;padding:8px 12px;background:rgba(0,0,0,0.06);border-radius:8px;margin:4px 0;cursor:pointer;border:1px solid rgba(0,0,0,0.10);";
  const _fSize = media.size
    ? media.size > 1048576
      ? (media.size / 1048576).toFixed(1) + "MB"
      : media.size > 1024
        ? Math.round(media.size / 1024) + "KB"
        : media.size + "B"
    : "";
  fileDiv.innerHTML =
    icon +
    ' <span style="font-size:13px;color:var(--text);font-weight:500;">' +
    _escapeHTML(media.name || "File") +
    "</span>" +
    (_fSize
      ? '<span style="font-size:11px;color:var(--text);opacity:0.6;margin-left:4px;">' + _fSize + "</span>"
      : "");
  // Click: open local path OR download from relay URL then open
  fileDiv.onclick = async (e) => {
    e.stopPropagation();
    const localPath = media.localPath || media.path || media.originalPath;
    // [2026-12-24] PREVIEW-FIRST: PDF / HTML / text families open INSIDE the
    // chatroom. Anything else still falls through to the OS app exactly as before.
    if (localPath && _openFilePreview(localPath, media.name || "")) return;
    // [2026-12-24] No local file (web file / attached data URI): preview those in
    // place too, instead of always leaving the app.
    const _remoteSrc = media.url || media.fileUrl || "";
    if (!localPath && _remoteSrc && _openFilePreview(_remoteSrc, media.name || "")) return;
    if (localPath) {
      window.YOY?.openFile?.(localPath);
    } else if (media.url || media.fileUrl) {
      const relayUrl = media.url || media.fileUrl;
      const _fname = _dlName(media);
      // file:// URLs — extract path and open directly
      if (relayUrl.startsWith("file://")) {
        const fpath = relayUrl.replace(/^file:\/\/+/, "").replace(/\\/g, "/");
        window.YOY?.openFile?.(fpath || relayUrl);
      } else if (relayUrl.startsWith("data:") && window.YOY?.saveDataUri) {
        // data URI — save to temp file then open
        const res = await _ipcFileOp(window.YOY.saveDataUri(relayUrl, _fname));
        if (res?.success && res.path) {
          await window.YOY?.openFile?.(res.path)?.catch?.((err) =>
            log("openFile after data-URI save failed: " + (err?.message || String(err))),
          );
        } else {
          showToast("Could not open file: " + (res?.error || "unknown error"), "error");
        }
      } else if (
        window.YOY?.downloadAndOpen &&
        (relayUrl.startsWith("http://") || relayUrl.startsWith("https://"))
      ) {
        const res = await _ipcFileOp(window.YOY.downloadAndOpen(relayUrl, _fname));
        if (!res?.success) log("File download failed: " + (res?.error || "unknown"));
      } else {
        window.YOY?.openExternal?.(relayUrl);
      }
    }
  };
  // Drag support — drag relay URL for external drop
  if (media.url || media.fileUrl) {
    fileDiv.setAttribute("draggable", "true");
    fileDiv.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/uri-list", media.url || media.fileUrl);
      e.dataTransfer.setData("text/plain", media.url || media.fileUrl);
      e.dataTransfer.effectAllowed = "copy";
    });
  }
  _attachFileCtxMenu(fileDiv, media);
  mediaContainer.appendChild(fileDiv);
};

const _renderMedia = (bubble, allMedia) => {
  if (allMedia.length === 0) return;
  const mediaContainer = document.createElement("div");
  mediaContainer.style.cssText = "margin-bottom:8px;";
  allMedia.forEach((media) => {
    if (media.type === "image") _renderImage(mediaContainer, media);
    else if (media.type === "video") _renderVideo(mediaContainer, media);
    else if (media.type === "audio") _renderAudio(mediaContainer, media);
    else if (FILE_MEDIA_TYPES.has(media.type)) _renderFileChip(mediaContainer, media);
  });
  bubble.appendChild(mediaContainer);
};

// Strips the "⚡ … is thinking…" span the stream morph path can carry into
// final assistant text; blanks a pure "💭 Thinking..." remainder
const _appendFormattedText = (bubble, formatted, role) => {
  let html = formatted;
  if (role === "assistant" && html) {
    html = html.replace(/<span[^>]*id="(?:stream-anim-label|slf-label)"[^>]*>[\s\S]*?<\/span>/gi, "");
    html = html.replace(/^\s*⚡\s*[^<\n]{1,40}?is thinking…\s*/i, "");
  }
  if (!html.trim()) return;
  const textDiv = document.createElement("div");
  textDiv.innerHTML = html;
  if (textDiv.textContent && textDiv.textContent.trim() === "💭 Thinking...") {
    textDiv.innerHTML = "";
  }
  bubble.appendChild(textDiv);
};

// font size, rawText (context menu / dblclick reply) + handlers
const _attachBubbleChrome = (bubble, div, text, role) => {
  const savedSize = localStorage.getItem("YOY-font-size") || "16px";
  bubble.style.fontSize = savedSize;
  bubble.dataset.rawText = text;
  bubble.dataset.role = role;
  // Right-click → custom YOY context menu (Copy / Reply / Forward / Edit)
  bubble.oncontextmenu = (e) => _showDeskCtxMenu(e, bubble, text, role);
  // Double-click to reply (quote into input) — kept as a fast shortcut
  bubble.ondblclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const sel = window.getSelection().toString().trim();
    const quoteSource = sel || text.substring(0, 500);
    const input = document.getElementById("message-input");
    if (input) {
      const quote = "> " + quoteSource.replace(/\n/g, "\n> ") + "\n\n";
      input.value = quote + input.value;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      showToast("↩️ Reply quoted", "success");
    }
  };
  div.appendChild(bubble);
};

// Link Preview: async card after bubble for the first URL not already rendered
// as an image; favicon+domain fallback when OG metadata is missing
const _maybeAttachLinkPreview = (div, text, inlineMedia) => {
  const alreadyShownUrls = new Set(inlineMedia.map((m) => m.url));
  const urlMatch = text.match(/https?:\/\/[A-Za-z0-9._~:\/?#\[\]@!$&*+,;=%'-]+/g); // whitelist: stops at backticks/CJK like https://x.com`（
  if (!(urlMatch && window.YOY?.fetchOG)) return;
  const previewUrl = urlMatch.find(
    (u) => !alreadyShownUrls.has(u) && !/\.(png|jpg|jpeg|gif|webp|svg|bmp)(\?|$)/i.test(u),
  );
  if (!previewUrl) return;
  const cardPlaceholder = document.createElement("div");
  cardPlaceholder.className = "link-preview-loading";
  div.insertBefore(cardPlaceholder, div.querySelector(".message-time") || null);
  window.YOY
    .fetchOG(previewUrl)
    .then((og) => {
      if (!og || (!og.title && !og.description)) {
        // Fallback: show favicon + domain even without OG metadata
        if (og && og.favicon) {
          const fbCard = document.createElement("a");
          fbCard.className = "link-preview-card";
          fbCard.href = "#";
          fbCard.onclick = (e) => {
            e.preventDefault();
            window.YOY?.openExternal?.(og.url);
          };
          fbCard.innerHTML = `
                  <div class="lp-image lp-no-image" style="display:flex;align-items:center;justify-content:center;background:#f0f0f0;">
                    <img src="${_escapeAttr(og.favicon)}" style="width:24px;height:24px;" onerror="this.style.display='none';this.parentElement.textContent='🔗';" />
                  </div>
                  <div class="lp-content">
                    <div class="lp-title">${og.domain || og.url}</div>
                    <div class="lp-desc">${_escapeHTML(og.url)}</div>
                  </div>
                `;
          cardPlaceholder.replaceWith(fbCard);
        } else {
          cardPlaceholder.remove();
        }
        return;
      }
      const card = document.createElement("a");
      card.className = "link-preview-card";
      card.href = "#";
      card.onclick = (e) => {
        e.preventDefault();
        window.YOY?.openExternal?.(og.url);
      };
      const hasImage = og.image && og.image.startsWith("http");
      card.innerHTML = `
          <div class="lp-image${hasImage ? "" : " lp-no-image"}"${hasImage ? ` style="background-image:url('${_escapeAttr(og.image)}')"` : ""}></div>
          <div class="lp-content">
            <div class="lp-domain">
              <img class="lp-favicon" src="${_escapeAttr(og.favicon)}" onerror="this.style.display='none'" />
              <span>${_escapeHTML(og.domain)}</span>
            </div>
            ${og.title ? `<div class="lp-title">${_escapeHTML(og.title)}</div>` : ""}
            ${og.description ? `<div class="lp-desc">${_escapeHTML(og.description)}</div>` : ""}
          </div>`;
      cardPlaceholder.replaceWith(card);
    })
    .catch(() => cardPlaceholder.remove());
};

const _maybeAttachKbThumbnails = (div, kbThumbPaths) => {
  if (!(kbThumbPaths.length > 0 && window.YOY?.kb?.readThumbnail)) return;
  const bubble = div.querySelector(".message-bubble") || div;
  const grid = document.createElement("div");
  grid.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;";
  bubble.appendChild(grid);
  kbThumbPaths.forEach((thumbPath) => {
    const placeholder = document.createElement("div");
    placeholder.style.cssText =
      "width:140px;height:105px;background:var(--background);border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:20px;";
    placeholder.textContent = "🖼️";
    grid.appendChild(placeholder);
    window.YOY.kb
      .readThumbnail(thumbPath)
      .then((dataUrl) => {
        if (dataUrl) {
          const img = document.createElement("img");
          img.src = dataUrl;
          img.style.cssText =
            "width:140px;height:105px;object-fit:cover;border-radius:8px;cursor:pointer;transition:transform .15s;";
          img.title = thumbPath.split("/").pop();
          img.onmouseover = () => {
            img.style.transform = "scale(1.05)";
          };
          img.onmouseout = () => {
            img.style.transform = "scale(1)";
          };
          img.onclick = () => {
            window.open("file://" + thumbPath.replace("_thumb.jpg", ""));
          };
          placeholder.replaceWith(img);
        } else {
          placeholder.textContent = "🖼️";
        }
      })
      .catch(() => {
        placeholder.textContent = "🖼️";
      });
  });
};

// QA telemetry — bounded: emit failure never breaks render
const _emitAssistantQa = (visibleText, inlineMedia, mediaAttachments) => {
  try {
    const containsImage =
      inlineMedia.length > 0 || (Array.isArray(mediaAttachments) && mediaAttachments.some((a) => a.type === "image"));
    if (containsImage) {
      window.YOY.qaLogEvent?.(
        "image_render_attempted",
        {
          sourceType: inlineMedia.length > 0 ? "inline-media" : "attachment",
          normalizedSrcType: inlineMedia[0]?.url?.startsWith("data:image/")
            ? "data_uri"
            : inlineMedia[0]?.url?.startsWith("file:///")
              ? "file_url"
              : "url",
          targetMessageId: null,
        },
        { process: "renderer", status: "start" },
      );
    }
    window.YOY.qaLogEvent?.(
      "ai_response_rendered",
      {
        bubbleType: "assistant",
        containsText: !!visibleText?.trim(),
        containsImage,
        renderTarget: "chat-bubble",
      },
      { process: "renderer" },
    );
    if (containsImage) {
      window.YOY.qaLogEvent?.(
        "image_rendered",
        {
          targetMessageId: null,
          width: null,
          height: null,
          renderMode: "chat-bubble",
        },
        { process: "renderer" },
      );
    }
  } catch (_qaErr) {
    log("addMessage: qa telemetry emit failed: " + (_qaErr?.message || String(_qaErr)));
  }
};

// Auto-speak ON-gated TTS, skipped during history re-render (window._suppressTTS,
// mirrored by _setSuppressTTS) and when stream-done spoke this text within 30s.
const _maybeAutoSpeak = (text) => {
  if (!(_ttsEnabled && !window._suppressTTS && text)) return;
  const incoming200 = text.trim().substring(0, 200);
  const alreadySpoken = _lastSpokenText && incoming200 === _lastSpokenText && Date.now() - _lastSpokenAt < 30000;
  if (alreadySpoken) return;
  const plainText = text
    .replace(/!\[.*?\]\(.*?\)/g, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/#+\s/g, "")
    .replace(/\x60{1,3}[^\x60]*\x60{1,3}/g, "")
    .trim();
  if (plainText.length > 0) speakText(plainText);
};

function addMessageUnsafe(text, role, mediaAttachments, usage, meta) {
  if (_isEmptyAssistantBubble(text, role, mediaAttachments)) {
    log("addMessage: empty assistant text (no media) — suppressing empty bubble");
    return;
  }
  if (_isDuplicateAssistantBubble(text, role)) {
    log("addMessage: stream/DOM dedup — skipping duplicate bubble");
    return;
  }

  // v1.5.214: during boot history restore, #messages is temporarily swapped to
  // a detached staging container (see history load block). _historyStaging is
  // set there — resolve the container through the indirection so batched
  // messages append into the detached DOM and are swapped in with one reflow.
  const messages = (typeof _historyStaging !== "undefined" && _historyStaging) || document.getElementById("messages");
  const div = document.createElement("div");
  div.className = "message " + role;
  // Apply queued styling if metadata indicates this is a queued message
  if (meta && meta.queued) {
    div.classList.add("queued");
  }

  const { inlineMedia, cleanText, kbThumbPaths } = _extractInlineMedia(text);
  const { thinkingContent, cleanText: visibleText } = _extractThinking(cleanText);
  const formatted = _linkifyUrls(_formatMessageHtml(visibleText), inlineMedia);

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  _appendThinkingBlock(bubble, thinkingContent, role);
  _renderMedia(bubble, _dedupeMedia(mediaAttachments, inlineMedia));
  _appendFormattedText(bubble, formatted, role);
  _attachBubbleChrome(bubble, div, text, role);
  _maybeAttachLinkPreview(div, text, inlineMedia);

  // P1 debt 2026-11-19: history replay passes msg.timestamp in the usage slot —
  // normalise both slots through the single owner (message-time.js loads before
  // this file) so restored bubbles show message-time, not restore-time.
  // Contract: addMessage must NEVER throw. If message-time.js is absent or
  // misordered, degrade to Date.now() instead of a ReferenceError that the
  // catch-all would turn into a raw bubble with no .message-bubble.
  const _nt = typeof _normMsgTs === "function" ? _normMsgTs : (() => 0);
  const _mtTs = _nt(usage) || _nt(usage && usage.timestamp) || _nt(meta && meta.timestamp);
  _applyMsgTime(div, _mtTs);

  // Token badge now handled by _attachTokenBadge in stream-done handler (avoids duplicate display)

  messages.appendChild(div);

  // ── TTS button — injected for assistant messages (PR #203) ─────────────
  if (role === "assistant" && text && text.trim().length > 0) {
    addTTSButton(div, text.trim());
  }

  _maybeAttachKbThumbnails(div, kbThumbPaths);

  if (role === "assistant") {
    _emitAssistantQa(visibleText, inlineMedia, mediaAttachments);
    _maybeAutoSpeak(text);
  }
  if (typeof autoScroll !== "undefined" && autoScroll) messages.scrollTop = messages.scrollHeight;
  // v1.5.215 RICH CARD ANCHOR FIX: return the DOM node so callers that
  // restore rich cards can insert them directly after THIS message
  // instead of appendChild to the container (which dumped every restored
  // card at the chat bottom, burying real history under a PNG/SVG pile).
  return div;
}
