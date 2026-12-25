// Rich Card add family — extracted from rich-card-media.js [AME C580]
// Contains: addRichCard (rich content card builder, verbatim L5-316 of the
// pre-C580 file). Self-contained: zero refs into rich-card-media.js internals;
// callers (index-inline-1.js, topic-sidebar.js) hit window.addRichCard at
// runtime. Loaded defer, BEFORE rich-card-media.js.

// [W1109] Listen-button UI-reset timers — census finding:
// rich-card-add-family.js:175 `setTimeout(...90s)` had a discarded handle, so the
// reset could never be cancelled and a stale timer from a previous Listen session
// would reset the button state of a NEWER session (Stop shown while TTS still
// playing). Registry + a single pagehide settle keeps the release provable to the
// AST audit without one window listener per card.
const _w1109ListenTimers = new Set();
// [debt beat 1304] One bounded owner for the timer/TTS stop-swallows below.
// Those catch blocks were EMPTY (comment-only), so "why did Stop not stop TTS"
// and "why did a stale reset fire" left no trail at all. Logging only: the
// catch still swallows, no rethrow, no retry, control flow is unchanged.
function _rcWarn(site, err) {
  if (typeof console === "undefined" || typeof console.warn !== "function") return;
  const m = err && err.message ? String(err.message) : String(err || "");
  console.warn("[RichCard] " + site + ": " + m.slice(0, 120));
}
function _rcBtn(className, title, label) {
  const b = document.createElement("button");
  b.className = className;
  b.title = title;
  b.textContent = label;
  b.style.marginLeft = "4px";
  return b;
}
function _w1109ReleaseListenTimer(handle) {
  if (handle === null || handle === undefined) return;
  _w1109ListenTimers.delete(handle);
  try {
    clearTimeout(handle);
    if (typeof handle.unref === "function") handle.unref(); // numeric in renderer, unref in node shims
  } catch (e) {
    _rcWarn("releaseListenTimer", e); // timer already fired — nothing left to release
  }
}
if (typeof window !== "undefined" && !window.__yoyW1109ListenSettle) {
  window.__yoyW1109ListenSettle = true; // single bind, never accumulate listeners
  window.addEventListener("pagehide", () => {
    for (const _h of _w1109ListenTimers) _w1109ReleaseListenTimer(_h); // single owner owns clear+unref
    _w1109ListenTimers.clear();
  });
}

// ---- interactive card tap (main chatroom → same handler as Telegram) ----
async function _tapInteractiveCard(data, bodyEl, redraw, btn) {
  if (!data) return;
  try {
    if (typeof window === "undefined" || !window.YOY || typeof window.YOY.invoke !== "function") return;
    if (btn) btn.disabled = true;
    const res = await window.YOY.invoke("card-tap", { data });
    const card = res && res.card;
    if (card && typeof card.text === "string" && bodyEl) bodyEl.textContent = card.text;
    const rows = card && card.reply_markup && card.reply_markup.inline_keyboard;
    const next = [];
    if (Array.isArray(rows)) {
      for (const r of rows) {
        if (!Array.isArray(r)) continue;
        for (const b of r) {
          if (b && b.text) next.push({ label: String(b.text), data: String(b.callback_data || "") });
        }
      }
    }
    if (typeof redraw === "function") redraw(next);
    else if (btn) btn.disabled = false;
    const toast = res && res.toast;
    if (toast && bodyEl && bodyEl.parentNode) {
      const line = document.createElement("div");
      line.className = "interactive-card-status";
      line.textContent = String(toast);
      bodyEl.parentNode.appendChild(line);
    }
  } catch (e) {
    _rcWarn("interactiveCardTap", e);
    if (btn) btn.disabled = false;
  }
}

// ---- mirrored interactive cards (from feat/interactive-card-mirror) ----
function renderInteractiveCard(data, anchorEl) {
  try {
    const messages = (typeof _historyStaging !== "undefined" && _historyStaging) || document.getElementById("messages");
    if (!messages && !anchorEl) return;
    const wrap = document.createElement("div");
    wrap.className = "message assistant";

    const card = document.createElement("div");
    card.className = "rich-card interactive-card";

    const title = document.createElement("div");
    title.className = "rich-card-title";
    title.textContent = "\u26A1 Interactive card";

    const body = document.createElement("pre");
    body.className = "interactive-card-text";
    body.textContent = String(data.text || "");

    card.appendChild(title);
    card.appendChild(body);

    const buttons = Array.isArray(data.buttons) ? data.buttons : [];
    // [Boss directive 2026-12-24] the chatroom button must WORK, not just show.
    // A tap resolves through the SAME handler Telegram uses (card-tap IPC ->
    // reply-card.handleCallbackQuery), so one tap behaves identically in both
    // channels, and the card redraws in place with the new state.
    function _drawCardButtons(list) {
      const prev = card.querySelector(".interactive-card-buttons");
      if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
      const stat = card.querySelector(".interactive-card-status");
      if (stat && stat.parentNode) stat.parentNode.removeChild(stat);
      if (!list || !list.length) return;
      const row = document.createElement("div");
      row.className = "interactive-card-buttons";
      list.forEach((b) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "interactive-card-btn";
        btn.textContent = (b && b.label) || "";
        btn.title = (b && b.data) || "";
        btn.addEventListener("click", () => _tapInteractiveCard(b && b.data, body, _drawCardButtons, btn));
        row.appendChild(btn);
      });
      card.appendChild(row);
    }
    _drawCardButtons(buttons);

    wrap.appendChild(card);
    if (anchorEl && anchorEl.parentNode) anchorEl.after(wrap);
    else if (messages) messages.appendChild(wrap);
  } catch (e) {
    console.debug("[InteractiveCard] render skipped:", (e && e.message) || e);
  }
}

// ── Backend-browser live card — ONE card per session, updated in place ──
// Mirrors what the headless backend browser is doing right now, so the
// user watches the agent browse INSIDE the chatroom instead of a hijacked
// window. Payload comes from runtime/sdk/browser-live-card.js.
let _browserLiveEl = null;
function renderBrowserLiveCard(data) {
  try {
    const messages = document.getElementById("messages");
    let el = _browserLiveEl;
    if (!el || !el.isConnected) {
      el = document.createElement("div");
      el.className = "rich-card browser-live-card";
      el.setAttribute("data-live-card", "browser");
      el.style.cssText =
        "max-width:420px;margin:8px 0;padding:10px 12px;border:1px solid var(--border,#ddd);border-radius:10px;background:var(--background,#fff);font-size:13px;";
      el.innerHTML =
        '<div class="blc-head" style="display:flex;align-items:center;gap:6px;font-weight:600;margin-bottom:4px;">' +
        '<span class="blc-dot" style="width:8px;height:8px;border-radius:50%;background:#22c55e;display:inline-block;"></span>' +
        '<span class="blc-site"></span>' +
        '<span class="blc-step" style="margin-left:auto;opacity:.55;font-weight:400;font-size:11px;"></span>' +
        "</div>" +
        '<div class="blc-what" style="opacity:.85;"></div>' +
        '<div class="blc-outcome" style="margin-top:4px;font-size:12px;opacity:.7;"></div>';
      if (messages) messages.appendChild(el);
      _browserLiveEl = el;
    }
    const pick = (sel) => el.querySelector(sel);
    if (pick(".blc-site")) pick(".blc-site").textContent = data.site || "browser";
    if (pick(".blc-what")) pick(".blc-what").textContent = data.what || "";
    if (pick(".blc-outcome")) pick(".blc-outcome").textContent = data.outcome || "";
    if (pick(".blc-step")) pick(".blc-step").textContent = data.step ? "step " + data.step : "";
  } catch (e) {
    console.debug("[BrowserLiveCard] render skipped:", (e && e.message) || e);
  }
}

// ── "Needs a human" card — the backend browser stopped at a login wall ──
function renderBrowserLoginAskCard(data) {
  try {
    const messages = document.getElementById("messages");
    const el = document.createElement("div");
    el.className = "rich-card browser-login-ask-card";
    el.style.cssText =
      "max-width:420px;margin:8px 0;padding:12px;border:1px solid #f59e0b;border-radius:10px;background:rgba(245,158,11,.08);font-size:13px;";
    const title = document.createElement("div");
    title.style.cssText = "font-weight:600;margin-bottom:4px;";
    title.textContent = "⛔ " + (data.site || "This site") + " needs you";
    const body = document.createElement("div");
    body.style.cssText = "opacity:.85;";
    body.textContent =
      (data.reason || "The page stopped at a login wall.") +
      " YOY cannot see or store your password — enter it yourself, or save it to the vault when asked.";
    el.appendChild(title);
    el.appendChild(body);
    if (data.account) {
      const acc = document.createElement("div");
      acc.style.cssText = "margin-top:4px;font-size:12px;opacity:.7;";
      acc.textContent = "Account: " + data.account;
      el.appendChild(acc);
    }
    if (messages) messages.appendChild(el);
  } catch (e) {
    console.debug("[BrowserLoginAskCard] render skipped:", (e && e.message) || e);
  }
}

function addRichCard(data) {
  if (data && data.kind === "interactive") {
    renderInteractiveCard(data, data.anchorEl);
    return;
  }
  // [2026-12-24] Backend-browser live frame + login-ask card. These carry no
  // html/text/filePath — without this branch the chatroom stayed blind to the
  // backend browser (Boss: "website never opens inside the chatroom").
  if (data && data.kind === "browser-live") {
    renderBrowserLiveCard(data);
    return;
  }
  if (data && data.kind === "browser-login-ask") {
    renderBrowserLoginAskCard(data);
    return;
  }
  const { fileName, filePath, ext, size, text, html, title, restoreOnly, anchorEl, topicSwitch } = data;
  // v1.5.216 RESTORE SUPPRESSION (user decision 2026-08-27):
  // Restart/topic-switch restore NO LONGER re-renders file rich cards.
  // The v1.5.215 anchor fix worked in testing but failed intermittently in
  // real restarts (cards piled at the bottom again), so per Boss's call:
  // don't re-push images/reports on restore at all — like the old clean
  // behaviour. Files stay on disk + in message metadata; LIVE cards during
  // an active session are unaffected (restoreOnly is only set on restore).
  if (restoreOnly) {
    console.log("[RichCard Restore] suppressed (v1.5.216):", fileName);
    return;
  }
  // v1.5.217 TOPIC-SWITCH RESTORE (Boss, 2026-08-28): switching topics MUST
  // re-show report/file/image cards after their own message. The v1.5.216
  // suppression was written too broadly and killed topic-switch restore too
  // ("switch topic → all reports gone" — unacceptable). Restart restore stays
  // suppressed (restoreOnly); topic-switch restore re-enables via anchorEl,
  // which guarantees placement right after the owning message (v1.5.215).
  // No anchor → skip (prevents the original pile-at-bottom regression).
  if (topicSwitch && !anchorEl) {
    console.log("[RichCard TopicSwitch] skipped — no anchor:", fileName);
    return;
  }
  // [2026-12-24] ONE CARD PER FILE PATH (Boss: same diagram/report showed up
  // as several cards). A rich-card-ready for a path that already has a card
  // in the chatroom is an UPDATE of that deliverable (re-save + re-deliver,
  // or an fs.watch re-push) — replace the earlier card instead of stacking
  // a duplicate bubble. The file on disk is the same path, so the newest
  // card is the accurate one.
  if (filePath) {
    try {
      const _esc =
        window.CSS && typeof window.CSS.escape === "function"
          ? window.CSS.escape(filePath)
          : String(filePath).replace(/"/g, '\\"');
      document.querySelectorAll('.rich-card[data-file-path="' + _esc + '"]').forEach((el) => {
        const _holder = el.closest(".message") || el;
        if (_holder.parentNode) _holder.parentNode.removeChild(_holder);
      });
    } catch (_dedupeErr) {
      // dedupe is best-effort — never block rendering the new card
      _rcWarn("richCardDedupe", _dedupeErr);
    }
  }
  const messages = (typeof _historyStaging !== "undefined" && _historyStaging) || document.getElementById("messages");
  if (!messages && !anchorEl) return;

  // Icon by file type
  const iconMap = {
    ".docx": "📄",
    ".doc": "📄",
    ".xlsx": "📊",
    ".xls": "📊",
    ".csv": "📊",
    ".ods": "📊",
    ".pdf": "📕",
    ".txt": "📝",
    ".md": "📝",
    ".odt": "📄",
    ".pptx": "📽️",
    ".odp": "📽️",
    ".svg": "🎨",
    ".png": "🖼️",
    ".jpg": "🖼️",
    ".jpeg": "🖼️",
    ".gif": "🖼️",
    ".webp": "🖼️",
    ".wav": "🔊",
    ".mp3": "🔊",
    ".ogg": "🔊",
    ".m4a": "🔊",
    ".flac": "🔊",
    ".aac": "🔊",
    ".mp4": "🎬",
    ".webm": "🎬",
    ".mov": "🎬",
    ".avi": "🎬",
    ".mkv": "🎬",
    ".blend": "🧊",
    ".obj": "🧊",
    ".stl": "🧊",
    ".gltf": "🧊",
    ".glb": "🧊",
    ".svgz": "🎨",
    ".bmp": "🖼️",
    ".ico": "🖼️",
    ".obs": "🎥",
    ".aup3": "🎵",
    ".json": "📝",
    ".js": "💻",
    ".ts": "💻",
    ".py": "💻",
    ".java": "💻",
    ".c": "💻",
    ".cpp": "💻",
    ".go": "💻",
    ".rb": "💻",
    ".php": "💻",
    ".rs": "💻",
    ".swift": "💻",
    ".kt": "💻",
    ".sh": "💻",
    ".css": "💻",
    ".sql": "💻",
    ".yaml": "📁",
    ".yml": "📁",
    ".xml": "📄",
    ".html": "🌐",
    ".zip": "🗜",
    ".tar": "🗜",
    ".gz": "🗜",
  };
  const icon = iconMap[ext] || "📎";
  const sizeLabel =
    size > 1048576 ? (size / 1048576).toFixed(1) + "MB" : size > 1024 ? Math.round(size / 1024) + "KB" : size + "B";
  const displayTitle = title && title !== fileName ? title : fileName;
  // DEEP-079 FIX: fileName/title are DATA (real file names), never markup.
  // They were concatenated straight into card.innerHTML, so a file named
  // `<img src=x onerror=...>` broke the card and could run script in the
  // renderer (which holds the preload filesystem/IPC bridges). Escape them.
  // debt 2026-11-19: this local copy had dropped the `'` -> `&#39;`
  // replace, so a single-quoted attribute could be broken out of.
  // Deleted — js/esc-html.js owns the full five-entity chain.
  const displayTitleSafe = window._escHtml(displayTitle);

  // ── rich-card body family: per-type renderers, verbatim emitters ──
  // (debt 2026-11-19: extracted verbatim from the former inline IIFE at
  // this spot; every HTML fragment below is byte-identical to the old
  // inline returns. Equivalence proven by beat harness across the full
  // ext x html x text matrix before commit.)
  const _extOf = (url) => (url.split(".").pop() || "").toLowerCase();
  const _fileSrcOf = (url) => (url ? encodeURI(url.replace(/\\/g, "/")).replace(/#/g, "%23") : "");
  const _richCardDocHtml = (aHtml) =>
    '<div class="rich-card-doc" style="font-size:13px;line-height:1.6;max-height:360px;overflow-y:auto;">' +
    aHtml +
    "</div>";
  const _richCardPre = (aText) =>
    '<pre style="white-space:pre-wrap;font-size:12px;">' +
    (aText || "").replace(/</g, "&lt;").slice(0, 10000) +
    "</pre>";
  const _richCardImg = (ext, fileSrc, aTitle, aHtml) => {
    // [2026-12-25] HEIC/HEIF photos get a backend JPEG proxy; the marker carries
    // its path so the <img> points at a Chromium-decodable file. No proxy → old src.
    const _imgProxy = typeof aHtml === "string" && aHtml.indexOf("__IMAGE_PROXY__") === 0 ? aHtml.slice(15) : "";
    return (
      '<img class="rich-card-media" style="cursor:zoom-in;" src="file://' +
      (_imgProxy ? _fileSrcOf(_imgProxy) : fileSrc) +
      '" alt="' +
      window._escHtml(aTitle || "image") +
      '" onclick="window.__yoyLightbox ? window.__yoyLightbox(this.src) : window.open(this.src)" />'
    );
  };
  const _richCardAudio = (ext, fileSrc) =>
    '<audio class="rich-card-audio" controls src="file://' + fileSrc + '"></audio>';
  const _richCardVideo = (ext, fileSrc, aTitle, aHtml) => {
    // [2026-12-24] mov/avi/mkv get a backend ffmpeg MP4 proxy; the marker carries
    // its path so the same <video> element plays a browser-decodable file.
    const _proxyPath = typeof aHtml === "string" && aHtml.indexOf("__VIDEO_PROXY__") === 0 ? aHtml.slice(15) : "";
    if (_proxyPath || ["mp4", "webm"].includes(ext))
      return (
        '<div style="text-align:center;"><video class="rich-card-video" controls preload="metadata" src="file://' +
        (_proxyPath ? _fileSrcOf(_proxyPath) : fileSrc) +
        '" style="max-height:400px;"></video><br/><button class="rc-fs-btn" onclick="window.__yoyLightboxVideo ? window.__yoyLightboxVideo(this.parentElement.querySelector(\'video\').src) : null">⛶ Fullscreen</button></div>'
      );
    return (
      '<div class="rich-card-conv" style="text-align:center;padding:22px 16px;font-size:13px;color:#556;background:#f6f8ff;border-radius:8px;">🎬 ' +
      window._escHtml(ext.toUpperCase()) +
      " \u2014 " +
      window._escHtml("no inline preview for this container \u2014 use \u2197 Open") +
      "</div>"
    );
  };
  const _richCardPdf = (ext, fileSrc, aTitle, aHtml) => {
    if (aHtml && aHtml.length > 0) return _richCardDocHtml(aHtml);
    return (
      '<div class="rich-card-pdf-icon" onclick="window.open(\'file://' +
      fileSrc +
      "')\">\u{1F4C4} " +
      window._escHtml(aTitle || "PDF Document") +
      "</div>"
    );
  };
  const _richCard3d = (ext) => {
    const _labels = {
      blend: "Blender Scene",
      obj: "Wavefront 3D",
      stl: "3D Print Model",
      gltf: "glTF Scene",
      glb: "glTF Binary",
    };
    return (
      '<div style="text-align:center;padding:24px;font-size:18px;background:#f0f4ff;border-radius:8px;">\u{1F9CA} ' +
      (_labels[ext] || ext.toUpperCase() + " 3D File") +
      '<br/><small style="color:#666;">Click Open to view in your 3D app</small></div>'
    );
  };
  const _richCardHtmlPreview = (url, aHtml) => {
    var _htmlSrc = url ? "file://" + encodeURI(url.replace(/\\/g, "/")).replace(/#/g, "%23") : "";
    var _rawH = aHtml ? (aHtml.startsWith("__RAW_HTML__") ? aHtml.slice(13) : aHtml) : "";
    if (!_htmlSrc && !_rawH) return null;
    var _iframeSrc = _htmlSrc || URL.createObjectURL(new Blob([_rawH], { type: "text/html" }));
    return (
      '<div class="rich-card-html-preview" style="position:relative;border:1px solid #e0e0e0;border-radius:8px;overflow:hidden;"><div style="display:flex;align-items:center;justify-content:space-between;padding:6px 12px;background:#f0f4ff;font-size:11px;color:#666;"><span>🌐 HTML Preview</span><button onclick="var f=this.closest(\'.rich-card-html-preview\').querySelector(\'iframe\'); if(f){ if(f.style.height===\'80vh\'){f.style.height=\'400px\'}else{f.style.height=\'80vh\'} }" style="border:none;background:none;cursor:pointer;font-size:11px;color:#1B3A5C;">⤢ Toggle size</button></div><iframe src="' +
      _iframeSrc +
      '" sandbox="allow-same-origin allow-scripts allow-popups" style="width:100%;height:400px;border:none;background:#fff;" loading="lazy"></iframe></div>'
    );
  };
  const _richCardCode = (aHtml) => {
    if (aHtml && aHtml.length > 0) return _richCardDocHtml(aHtml);
    return null;
  };
  const _richCardArchive = (aHtml) => {
    if (aHtml && aHtml.length > 0) return _richCardDocHtml(aHtml);
    return null;
  };
  const _richCardOffice = (aHtml) => {
    if (aHtml && aHtml.length > 0) return _richCardDocHtml(aHtml);
    return '<div style="text-align:center;padding:24px;font-size:14px;color:#666;background:#f8f9fa;border-radius:8px;">Document ready \u2014 click Open to view.</div>';
  };
  const _richCardMd = (aHtml, aText) => {
    if (aHtml) return aHtml;
    try {
      return typeof marked !== "undefined" && marked.parse ? marked.parse(aText || "") : _richCardPre(aText);
    } catch (_) {
      return _richCardPre(aText);
    }
  };
  const codeExts = [
    "js",
    "ts",
    "py",
    "java",
    "c",
    "cpp",
    "go",
    "rb",
    "php",
    "rs",
    "swift",
    "kt",
    "sh",
    "css",
    "sql",
    "json",
    "yaml",
    "yml",
    "xml",
    "html",
  ];
  const archiveExts = ["zip", "tar", "gz"];
  const mdExts = ["md", "markdown"];
  const officeExts = ["docx", "doc", "xlsx", "xls", "pptx", "ppt", "csv", "odt", "ods", "odp"];
  const _richCardMediaByExt = {
    png: _richCardImg,
    jpg: _richCardImg,
    jpeg: _richCardImg,
    gif: _richCardImg,
    webp: _richCardImg,
    svg: _richCardImg,
    svgz: _richCardImg,
    bmp: _richCardImg,
    ico: _richCardImg,
    heic: _richCardImg,
    heif: _richCardImg,
    mp3: _richCardAudio,
    wav: _richCardAudio,
    ogg: _richCardAudio,
    m4a: _richCardAudio,
    flac: _richCardAudio,
    aac: _richCardAudio,
    mp4: _richCardVideo,
    webm: _richCardVideo,
    mov: _richCardVideo,
    avi: _richCardVideo,
    mkv: _richCardVideo,
    pdf: _richCardPdf,
    blend: _richCard3d,
    obj: _richCard3d,
    stl: _richCard3d,
    gltf: _richCard3d,
    glb: _richCard3d,
  };
  const _richCardBody = (aFilePath, aTitle, aHtml, aText) => {
    const url = aFilePath || "";
    const _ext = _extOf(url);
    const _fileSrc = _fileSrcOf(url);
    if (_ext === "html") return _richCardHtmlPreview(url, aHtml);
    const _media = Object.hasOwn(_richCardMediaByExt, _ext) ? _richCardMediaByExt[_ext] : null;
    if (_media) return _media(_ext, _fileSrc, aTitle, aHtml);
    if (codeExts.includes(_ext)) return _richCardCode(aHtml);
    if (archiveExts.includes(_ext)) return _richCardArchive(aHtml);
    if (officeExts.includes(_ext)) return _richCardOffice(aHtml);
    if (mdExts.includes(_ext)) return _richCardMd(aHtml, aText);
    return aHtml || _richCardPre(aText);
  };
  const wrap = document.createElement("div");
  wrap.className = "message assistant";

  const card = document.createElement("div");
  card.className = "rich-card";
  card.dataset.filePath = filePath || "";
  card.dataset.rawText = text || "";

  // Header
  card.innerHTML = `
        <div class="rich-card-header">
          <span class="rich-card-icon">${icon}</span>
          <span class="rich-card-title" title="${displayTitleSafe}">${displayTitleSafe}</span>
          <span class="rich-card-size">${sizeLabel}</span>
          <div class="rich-card-actions">
            <button class="rc-btn rc-copy-btn" title="" data-i18n-title="rc_copy">📋 <span data-i18n="rc_copy">Copy</span></button>
            <button class="rc-btn rc-dl-btn" title="" data-i18n-title="rc_download">⬇️ <span data-i18n="rc_download">Download</span></button>
            ${filePath ? '<button class="rc-btn rc-open-btn" title="" data-i18n-title="rc_open">↗ <span data-i18n="rc_open">Open</span></button>' : ""}
            ${text ? '<button class="rc-btn rc-listen-btn" title="Read this card aloud">🔊 <span>Listen</span></button>' : ""}
          </div>
        </div>
        <div class="rich-card-body">${_richCardBody(filePath, title, html, text)}</div>
        <div class="rc-expand-btn" style="display:none;">▼ Show more</div>
      `;

  // R1: Listen button - read card content aloud via YOY TTS
  const _listenBtn = card.querySelector(".rc-listen-btn");
  if (_listenBtn) {
    let _listening = false;
    let _listenResetTimer = null;
    const _renderListenState = () => {
      if (_listening) {
        _listenBtn.classList.add("listening");
        _listenBtn.innerHTML = "\u23f9 <span>Stop</span>";
      } else {
        _listenBtn.classList.remove("listening");
        _listenBtn.innerHTML = "\ud83d\udd0a <span>Listen</span>";
      }
    };
    // Settle-once: detach the handle BEFORE clearing. A throwing/throwing-shim
    // clear must not leave a dead handle armed, which would make the next
    // Listen click think a reset is still pending.
    const _clearListenReset = () => {
      const _h = _listenResetTimer;
      if (_h === null) return;
      _listenResetTimer = null;
      _w1109ReleaseListenTimer(_h);
    };
    _listenBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (_listening) {
        _clearListenReset();
        try {
          if (window._stopAllTTS) window._stopAllTTS();
          else if (window.speechSynthesis) window.speechSynthesis.cancel();
        } catch (_) {
          _rcWarn("stop TTS", _);
        }
        _listening = false;
        _renderListenState();
        return;
      }
      _clearListenReset(); // never let a previous session's reset fire into this one
      _listening = true;
      _renderListenState();
      try {
        if (window.speakText) await window.speakText(text || "");
        else if (window.speechSynthesis) {
          const u = new SpeechSynthesisUtterance((text || "").slice(0, 4000));
          window.speechSynthesis.speak(u);
        }
      } catch (_) {
        _rcWarn("speakText", _);
      }
      const _handle = setTimeout(() => {
        if (_listenResetTimer !== _handle) return; // settle-once: stale timer is a no-op
        _listenResetTimer = null;
        _w1109ReleaseListenTimer(_handle);
        _listening = false;
        _renderListenState();
      }, 90000);
      _listenResetTimer = _handle;
      _w1109ListenTimers.add(_handle);
      if (typeof _handle.unref === "function") _handle.unref();
    });
  }

  // R2: auto-convert mov/avi/mkv to mp4 and swap in a real player
  const _conv = card.querySelector(".rich-card-conv");
  if (_conv && filePath && window.YOY && window.YOY.invoke) {
    window.YOY.invoke("media:to-mp4", { src: filePath })
      .then((r) => {
        if (r && r.success && r.url) {
          const _wrap = document.createElement("div");
          _wrap.style.textAlign = "center";
          const v = document.createElement("video");
          v.className = "rich-card-video";
          v.controls = true;
          v.preload = "metadata";
          v.style.maxHeight = "400px";
          v.src = r.url;
          const fsBtn = document.createElement("button");
          fsBtn.className = "rc-fs-btn";
          fsBtn.textContent = "\u26f6 Fullscreen";
          fsBtn.addEventListener("click", function (ev) {
            ev.stopPropagation();
            if (window.__yoyLightboxVideo) window.__yoyLightboxVideo(v.src);
          });
          _wrap.appendChild(v);
          _wrap.appendChild(document.createElement("br"));
          _wrap.appendChild(fsBtn);
          _conv.replaceWith(_wrap);
        } else {
          _conv.innerHTML = "\ud83c\udfac " + _extLabel + " \u2014 inline preview unavailable. Click Open to play.";
        }
      })
      .catch((e) => {
        _rcWarn("toMp4", e);
      });
  }

  // [2026-12-24] 3D preview (multimodal audit gap 4): the body above is a
  // placeholder for .stl/.obj/.gltf/.glb. rich-card-3d.js swaps in a vendored
  // three.js viewer when it can decode the file. A no-op for every other type.
  if (typeof window.__rc3dUpgrade === "function") {
    try {
      window.__rc3dUpgrade(card);
    } catch (_e3d) {
      _rcWarn("rc3d", _e3d);
    }
  }

  // Copy button
  card.querySelector(".rc-copy-btn").addEventListener("click", async (e) => {
    e.stopPropagation();
    const ok = await _writeClipboard(text || "");
    showToast(ok ? "📋 Content copied!" : "⚠️ Copy failed", ok ? "success" : "error");
  });

  // Download button — save a copy to user's Downloads folder
  card.querySelector(".rc-dl-btn").addEventListener("click", async (e) => {
    e.stopPropagation();
    if (!filePath) {
      if (typeof showToast === "function") showToast("No file to download.", "warning");
      return;
    }
    if (window.YOY?.downloadFile) {
      let result;
      try {
        result = await window.YOY.downloadFile({ sourcePath: filePath, filename: title || undefined });
      } catch (err) {
        if (typeof showToast === "function") showToast("Download failed: " + err.message, "error");
        return;
      }
      if (result?.success) {
        if (typeof showToast === "function") showToast("Saved to " + result.path, "success");
      } else if (result?.cancelled) {
        // User cancelled Save As dialog
      } else {
        if (window.YOY?.openFile) window.YOY.openFile(filePath);
      }
    } else if (window.YOY?.openFile) {
      window.YOY.openFile(filePath);
    }
  });

  // Open button
  const openBtn = card.querySelector(".rc-open-btn");
  if (openBtn) {
    openBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (filePath && window.YOY?.openFile) window.YOY.openFile(filePath);
    });
    // Add a "Reveal in Folder" button next to Open
    const revealBtn = _rcBtn("rc-btn rc-reveal-btn", "Show file in Finder/Explorer", "\u{1F4C1} Show in Folder");
    revealBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (filePath && window.YOY?.showItemInFolder) {
        window.YOY.showItemInFolder(filePath);
      } else if (typeof showToast === "function") {
        showToast("Cannot reveal file — no file path available.", "warning");
      }
    });
    openBtn.parentNode.insertBefore(revealBtn, openBtn.nextSibling);
    // [Universal File Delivery Phase 2, Sep 2026] Link button — copies a
    // LAN fetch URL (http://<ip>:<port>/f/<token>/<file>) so the file can
    // be opened from any browser / phone on the same WiFi. URL is built
    // at click time (token rotates every restart — never persisted).
    const linkBtn = _rcBtn("rc-btn rc-link-btn", "Copy link — open in any browser on this network", "\u{1F517} Link");
    linkBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!filePath) return;
      try {
        const r = await window.YOY?.getFileLink?.(filePath);
        if (r && r.success && r.url) {
          await navigator.clipboard.writeText(r.url);
          if (typeof showToast === "function")
            showToast("Link copied — open in any browser on this network", "success");
        } else {
          if (typeof showToast === "function") showToast("No link: " + ((r && r.error) || "unknown"), "warning");
        }
      } catch (err) {
        if (typeof showToast === "function") showToast("Link failed: " + err.message, "warning");
      }
    });
    openBtn.parentNode.insertBefore(linkBtn, revealBtn.nextSibling);
    // NOTE: "Open with…" button REMOVED (only ran open -R; use right-click → Open With).
  }

  // Expand/collapse for tall content
  setTimeout(() => {
    const body = card.querySelector(".rich-card-body");
    const expandBtn = card.querySelector(".rc-expand-btn");
    if (body && body.scrollHeight > 370) {
      expandBtn.style.display = "block";
      let expanded = false;
      expandBtn.addEventListener("click", () => {
        expanded = !expanded;
        body.style.maxHeight = expanded ? "none" : "360px";
        expandBtn.textContent = expanded ? "▲ Show less" : "▼ Show more";
      });
    }
  }, 50);

  wrap.appendChild(card);
  // v1.5.215: anchor-based insertion — card goes right after its message
  // (restore path is suppressed in v1.5.216; this branch serves live cards
  // with an explicit anchor, if any caller ever passes one)
  if (anchorEl && anchorEl.parentNode) {
    anchorEl.after(wrap);
  } else if (messages) {
    messages.appendChild(wrap);
  }
  if (messages) messages.scrollTop = messages.scrollHeight;
}
// ── End Rich Content Card ─────────────────────────────────────────────────

// ── Auto-export to window (moved verbatim from rich-card-media.js tail) ──
window.addRichCard = addRichCard;
