/**
 * email-lang-kb.js — Knowledge Base UI family, split from email-lang-lists.js
 * (AME Cycle 104, 2026-10-20). Lines 537-1106 byte-verbatim zone-cut.
 * Load order: email-lang-lists < THIS < enhanced-capabilities < enhancement-stt
 * (enhanced-capabilities export riders bind THIS file symbols at load time).
 */
// ── Knowledge Base UI ─────────────────────────────────────────────────────

async function loadKbStatus() {
  if (!window.YOY?.kb) return;
  try {
    const s = await window.YOY.kb.getStatus();
    _kbRenderBadge(s);
    _kbRenderStats(s);
    _kbRenderSourceCards(s);
    _kbRenderLastScanAndWatch(s);
    _kbRenderScanButton(s);
    _kbRenderActivity(s);
    _kbRenderGaps(s);
    await _kbRenderExtendedPaths(s);
  } catch (e) {
    /* non-critical — best-effort optional stats refresh, safe to ignore */
  }
}

// loadKbStatus CC42→budget (debt beat 2026-11-19): each KB panel section got
// ONE owner helper; bodies are byte-verbatim relocations from loadKbStatus,
// no behaviour change. Render order matches the pre-split statement order.
function _kbRenderBadge(s) {
  // ── Badge ── (3-branch paint chain -> single-owner row table)
  const badge = document.getElementById("kb-status-badge");
  if (!badge) return;
  const [text, bg, fg] = !s.ready
    ? ["Not ready", "#fee2e2", "#b91c1c"]
    : s.totalFiles === 0
      ? ["Empty", "#f3f4f6", "#6b7280"]
      : ["Active", "#dcfce7", "#15803d"];
  badge.textContent = text;
  badge.style.background = bg;
  badge.style.color = fg;
}

function _kbRenderStats(s) {
  // ── Summary Stats ──
  const sf = document.getElementById("kb-stat-files");
  const st = document.getElementById("kb-stat-sources");
  const ss = document.getElementById("kb-stat-size");
  if (sf) sf.textContent = s.totalFiles || 0;
  if (st) st.textContent = s.sources ? s.sources.length : 0;
  if (ss) ss.textContent = (s.totalSizeMb || "0") + " MB";
}

// empty-state owner: was two byte-identical literals inside _kbRenderSourceCards
const _KB_EMPTY_SOURCES = '<div style="font-size:11px;color:var(--text-muted, var(--gray));text-align:center;padding:12px;">No sources configured. Drop files in your Knowledge Folder to get started.</div>';

function _kbRenderSourceCards(s) {
  // ── Source Cards ──
  const sourceCards = document.getElementById("kb-source-cards");
  if (sourceCards && s.sources) {
    if (s.sources.length === 0) {
      sourceCards.innerHTML = _KB_EMPTY_SOURCES;
    } else {
      const sourceIconMap = { "Knowledge Folder": "📁" };
      // Hide workspace zones with zero indexed files (Boss directive:
      // empty research/cases/attachments cards are clutter — zones come
      // back automatically once files land in them)
      const visibleSources = s.sources.filter((src) => !(src.isWorkspaceZone && src.fileCount === 0));
      sourceCards.innerHTML =
        visibleSources.length === 0
          ? _KB_EMPTY_SOURCES
          : visibleSources
              .map((src, idx) => {
                const icon = src.isDefault ? "📥" : sourceIconMap[src.label] || "📁";
                const statusColor = src.fileCount > 0 ? "#15803d" : "#9ca3af";
                const statusBg = src.fileCount > 0 ? "#dcfce7" : "#f3f4f6";
                const statusText = src.fileCount > 0 ? "● Active" : "○ Empty";
                const lastUpd = src.lastUpdated ? timeAgo(src.lastUpdated) : "Never";
                const sizeStr =
                  src.totalSizeKb > 1024 ? (src.totalSizeKb / 1024).toFixed(1) + " MB" : src.totalSizeKb + " KB";
                const typeParts = Object.entries(src.types || {})
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 3)
                  .map(([t, n]) => t + "(" + n + ")")
                  .join(", ");
                return (
                  "<div onclick=\"kbShowSourceDetail('" +
                  _escHtml(src.path.replace(/'/g, "\\'")) +
                  '\')" style="background:var(--background);border:1px solid var(--border);border-radius:8px;padding:10px;cursor:pointer;transition:all 0.15s;" onmouseover="this.style.borderColor=\'var(--primary)\'" onmouseout="this.style.borderColor=\'var(--border)\'">' +
                  '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">' +
                  '<div style="display:flex;align-items:center;gap:6px;">' +
                  '<span style="font-size:16px;">' +
                  icon +
                  "</span>" +
                  '<span style="font-size:12px;font-weight:600;">' +
                  _escHtml(src.label) +
                  "</span>" +
                  "</div>" +
                  '<span style="font-size:9px;font-weight:700;padding:2px 8px;border-radius:10px;background:' +
                  statusBg +
                  ";color:" +
                  statusColor +
                  ';">' +
                  statusText +
                  "</span>" +
                  "</div>" +
                  '<div style="display:flex;align-items:center;gap:12px;font-size:10px;color:var(--gray);">' +
                  "<span>" +
                  src.fileCount +
                  " files</span>" +
                  (typeParts ? "<span>· " + typeParts + "</span>" : "") +
                  "<span>· " +
                  sizeStr +
                  "</span>" +
                  "<span>· " +
                  lastUpd +
                  "</span>" +
                  (src.removable
                    ? "<button onclick=\"event.stopPropagation();kbRemovePath('" +
                      _escHtml(src.path.replace(/'/g, "\\'")) +
                      '\')" title="Remove this folder from Knowledge Base" style="margin-left:auto;font-size:10px;padding:2px 8px;border-radius:6px;background:#fee2e2;color:#b91c1c;border:none;cursor:pointer;">✕ Remove</button>'
                    : "") +
                  "</div>" +
                  "</div>"
                );
              })
              .join("");
    }
  }
}

function _kbRenderLastScanAndWatch(s) {
  // ── Last Scan + Auto-watch ──
  const ls = document.getElementById("kb-last-scan");
  if (ls) ls.textContent = s.lastScan ? "Last scan: " + timeAgo(s.lastScan) : "Last scan: Never";
  const wb = document.getElementById("kb-watch-badge");
  if (wb) wb.style.display = s.watching?.length > 0 ? "block" : "none";
}

function _kbRenderScanButton(s) {
  // ── Scan Button ──
  const btn = document.getElementById("kb-scan-btn");
  if (btn) {
    btn.disabled = s.scanning;
    btn.textContent = s.scanning ? "⏳ Scanning…" : "Scan Now";
  }
}

// activity/gaps shared shape (single owner): paint section+list when items
// exist, hide section otherwise — collapsed from two duplicated
// show/hide+map/join blocks; per-item HTML verbatim from the originals.
function _kbRenderFeed(sectionId, listId, items, toHtml) {
  const section = document.getElementById(sectionId);
  if (!section) return;
  const list = document.getElementById(listId);
  if (list && items?.length > 0) {
    section.style.display = "block";
    list.innerHTML = items.map(toHtml).join("");
  } else {
    section.style.display = "none";
  }
}

function _kbRenderActivity(s) {
  // ── Activity Feed ──
  const iconMap = { scan: "🔍", "auto-ingest": "⚡", error: "❌", clear: "🗑️" };
  _kbRenderFeed("kb-activity-section", "kb-activity-list", s.activity?.slice(0, 8), (a) => {
    const icon = iconMap[a.type] || "📋";
    const time = timeAgo(a.ts);
    const fileNames = a.filenames && a.filenames.length ? a.filenames.join(", ") : "";
    return (
      '<div style="display:flex;align-items:flex-start;gap:6px;padding:4px 0;font-size:11px;">' +
      '<span style="flex-shrink:0;">' +
      icon +
      "</span>" +
      '<div style="flex:1;min-width:0;">' +
      '<span style="color:var(--text);">' +
      _escHtml(a.message) +
      "</span>" +
      (fileNames
        ? '<div style="color:var(--text);font-weight:600;font-size:10px;margin-top:1px;word-break:break-all;">📄 ' +
          _escHtml(fileNames) +
          "</div>"
        : "") +
      '<span style="color:var(--gray);margin-left:6px;">' +
      time +
      "</span>" +
      "</div>" +
      "</div>"
    );
  });
}

function _kbRenderGaps(s) {
  // ── Knowledge Gaps ──
  _kbRenderFeed("kb-gaps-section", "kb-gaps-list", s.gaps, (g) =>
    '<div style="display:flex;align-items:flex-start;gap:8px;background:var(--background);padding:7px 10px;border-radius:8px;">' +
    '<span style="font-size:14px;flex-shrink:0;">' +
    _escHtml(g.icon || "💡") +
    "</span>" +
    '<div style="font-size:11px;color:var(--text-muted,var(--gray));line-height:1.5;">' +
    _escHtml(g.message) +
    "</div>" +
    "</div>",
  );
}

async function _kbRenderExtendedPaths(s) {
  // ── Extended Paths (security unlocked) ──
  const extSec = document.getElementById("kb-extended-section");
  let cfg = {};
  try {
    cfg = (await window.YOY.getConfig?.()) || {};
  } catch (e) {
    // bounded log: on reject the section simply stays hidden (locked default)
    console.warn("[renderer:email-lang-kb:extended-paths] config read failed — section stays hidden", e);
  }
  const fileAccessUnlocked = cfg?.advanced?.security?.fileAccess === true || cfg?.security?.fileAccess === true;
  if (extSec) extSec.style.display = fileAccessUnlocked ? "block" : "none";

  const pathsList = document.getElementById("kb-paths-list");
  if (pathsList && s.extraPaths) {
    pathsList.innerHTML =
      s.extraPaths.length === 0
        ? '<div style="font-size:11px;color:var(--gray);font-style:italic;">No additional folders added yet.</div>'
        : s.extraPaths
            .map(
              (p) =>
                '<div style="display:flex;align-items:center;gap:8px;background:var(--background);padding:6px 8px;border-radius:6px;">' +
                '<span style="font-size:12px;">📁</span>' +
                '<span style="flex:1;font-family:monospace;font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
                _escHtml(p) +
                "</span>" +
                "<button onclick=\"kbRemovePath('" +
                _escHtml(p.replace(/'/g, "\\'")) +
                '\')" class="btn btn-sm" style="font-size:10px;padding:2px 6px;background:#fee2e2;color:#b91c1c;border:none;">✕</button>' +
                "</div>",
            )
            .join("");
  }
}


// ── Time ago helper ──
function timeAgo(dateStr) {
  if (!dateStr) return "Never";
  try {
    const now = new Date();
    const d = new Date(dateStr);
    const diffMs = now - d;
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + "m ago";
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + "h ago";
    const days = Math.floor(hrs / 24);
    if (days < 7) return days + "d ago";
    return d.toLocaleDateString();
  } catch (_) {
    return dateStr;
  }
}

// ── Source Detail View ──
let _kbDetailSourcePath = null;
let _kbDetailFiles = [];
async function kbShowSourceDetail(sourcePath) {
  const detail = document.getElementById("kb-source-detail");
  if (!detail) return;
  const label = document.getElementById("kb-detail-label");
  const pathEl = document.getElementById("kb-detail-path");
  const subtitle = document.getElementById("kb-detail-subtitle");
  const filesEl = document.getElementById("kb-detail-files");
  const searchEl = document.getElementById("kb-detail-search");
  _kbDetailSourcePath = sourcePath;
  _kbDetailFiles = [];
  if (label) label.textContent = sourcePath.split("/").pop() || sourcePath;
  if (pathEl) pathEl.textContent = sourcePath;
  if (subtitle) subtitle.textContent = "Loading…";
  if (searchEl) searchEl.value = "";
  if (filesEl)
    filesEl.innerHTML = '<div style="font-size:11px;color:var(--gray);text-align:center;padding:8px;">Loading…</div>';
  detail.style.display = "block";
  try {
    const result = await window.YOY.kb.getSourceDetail(sourcePath);
    const files = result?.files || [];
    _kbDetailFiles = files;
    const sizeTotal = files.reduce((sum, f) => sum + (f.size_kb || 0), 0);
    const sizeStr = sizeTotal > 1024 ? (sizeTotal / 1024).toFixed(1) + " MB" : sizeTotal + " KB";
    if (subtitle) subtitle.textContent = files.length + " files · " + sizeStr;
    _renderSourceFiles(files);
  } catch (e) {
    /* surfaced to the user in-DOM below — intentional, not a silent swallow */
    if (filesEl)
      filesEl.innerHTML = '<div style="font-size:11px;color:#dc2626;padding:8px;">Error: ' + e.message + "</div>";
  }
}

function _renderSourceFiles(files) {
  const filesEl = document.getElementById("kb-detail-files");
  if (!filesEl) return;
  if (files.length === 0) {
    filesEl.innerHTML =
      '<div style="font-size:11px;color:var(--gray);text-align:center;padding:8px;">No files found.</div>';
    return;
  }
  const typeIcons = {
    pdf: "📄",
    doc: "📝",
    docx: "📝",
    txt: "📄",
    md: "📄",
    jpg: "🖼️",
    jpeg: "🖼️",
    png: "🖼️",
    gif: "🖼️",
    webp: "🖼️",
    mp3: "🎵",
    wav: "🎵",
    mp4: "🎬",
    mov: "🎬",
    xlsx: "📊",
    xls: "📊",
    csv: "📊",
    eml: "📧",
    mbox: "📧",
  };
  filesEl.innerHTML =
    files
      .slice(0, 50)
      .map((f) => {
        const icon = typeIcons[f.type] || "📎";
        const sizeStr = f.size_kb > 1024 ? (f.size_kb / 1024).toFixed(1) + " MB" : (f.size_kb || 0) + " KB";
        const statusIcon = f.status === "indexed" ? "✅" : "⚠️";
        const ingested = f.ingestedAt ? " · " + timeAgo(f.ingestedAt) : "";
        return (
          '<div style="display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:4px;background:var(--background);font-size:10px;">' +
          "<span>" +
          icon +
          "</span>" +
          '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' +
          (f.filename || "").replace(/"/g, "&quot;") +
          '">' +
          _escHtml(f.filename || "unknown") +
          "</span>" +
          '<span style="color:var(--gray);">' +
          sizeStr +
          "</span>" +
          "<span>" +
          statusIcon +
          "</span>" +
          "</div>"
        );
      })
      .join("") +
    (files.length > 50
      ? '<div style="font-size:10px;color:var(--gray);text-align:center;padding:4px;">+ ' +
        (files.length - 50) +
        " more files</div>"
      : "");
}

function kbFilterSourceFiles() {
  const searchEl = document.getElementById("kb-detail-search");
  const q = (searchEl?.value || "").toLowerCase().trim();
  if (!q) {
    _renderSourceFiles(_kbDetailFiles);
    return;
  }
  const filtered = _kbDetailFiles.filter(
    (f) =>
      (f.filename || "").toLowerCase().includes(q) ||
      (f.type || "").toLowerCase().includes(q) ||
      (f.what_about || "").toLowerCase().includes(q),
  );
  _renderSourceFiles(filtered);
}

async function kbScanSource() {
  if (!_kbDetailSourcePath) return;
  const btn = document.getElementById("kb-detail-scan-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Scanning…";
  }
  try {
    const result = await window.YOY.kb.scanSource(_kbDetailSourcePath);
    if (result?.error) {
      showToast("Scan error: " + result.error, "error");
    } else {
      showToast("✅ Scanned " + (result.processed || 0) + " files", "success");
    }
  } catch (e) {
    showToast("Scan failed: " + e.message, "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Scan";
    }
    await kbShowSourceDetail(_kbDetailSourcePath);
    await loadKbStatus();
  }
}

function kbOpenSourceFolder() {
  if (_kbDetailSourcePath) window.YOY.kb.openSourceFolder?.(_kbDetailSourcePath);
}

function kbCloseSourceDetail() {
  const detail = document.getElementById("kb-source-detail");
  if (detail) detail.style.display = "none";
}

// ── Skipped files toggle ──
function toggleKbSkipped() {
  const list = document.getElementById("kb-skipped-list");
  const toggle = document.getElementById("kb-skipped-toggle");
  if (!list) return;
  if (list.style.display === "none") {
    list.style.display = "block";
    if (toggle) toggle.textContent = "▼ hide";
  } else {
    list.style.display = "none";
    if (toggle) toggle.textContent = "▶ show";
  }
}

// ── Auto-ingest listener ──
if (window.YOY?.kb?.onAutoIngest) {
  window.YOY.kb.onAutoIngest((data) => {
    if (data?.count > 0) {
      const names = data.filenames?.join(", ") || data.count + " files";
      showToast("⚡ " + data.count + " new file(s) auto-indexed: " + names, "success");
      loadKbStatus(); // refresh stats
    }
  });
}
// [2026-11-18 single-owner] kbScanNow CC45 refactor (debt 4.0 L412): busy-UI,
// live progress rendering and result reporting each got ONE owner helper; the
// scan flow (progress wiring, cancel/pause, try/catch/finally) stays here.
function _beginKbScanUi() {
  const btn = document.getElementById("kb-scan-btn");
  const progress = document.getElementById("kb-scan-progress-bar");
  const progressText = document.getElementById("kb-scan-text");
  const cancelBtn = document.getElementById("kb-scan-cancel-btn");
  const pauseBtn = document.getElementById("kb-scan-pause-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "\u23f3 Scanning\u2026";
  }
  if (cancelBtn) cancelBtn.style.display = "inline-block";
  if (pauseBtn) {
    pauseBtn.style.display = "inline-block";
    pauseBtn.textContent = "\u23f8 Pause";
  }
  if (progress) progress.style.display = "block";
  if (progressText) progressText.textContent = "Scanning folders\u2026";
  return { progress, progressText, cancelBtn, pauseBtn };
}

function _onKbScanProgress(progressText, data) {
  if (!progressText) return;
  if (data.phase === "scan") {
    progressText.textContent = `\ud83d\udd0d Scanning\u2026 ${data.found} files found${data.isCloud ? " (cloud folder — may be slow)" : ""}`;
  } else if (data.phase === "vectorizing") {
    progressText.textContent = `\ud83e\udde9 Vectorizing\u2026 ${data.flushed}/${data.total} (${data.rss}MB RSS) — ${data.current || ""}`;
  } else {
    progressText.textContent = `\ud83d\udce5 Indexing\u2026 ${data.processed + data.skipped}/${data.total} — ${data.current || ""}`;
  }
}

function _renderKbSkippedSection(result) {
  if (result.scanSkipped?.length > 0 || result.skippedUnsupported > 0) {
    const skipSec = document.getElementById("kb-skipped-section");
    const skipCount = document.getElementById("kb-skipped-count");
    const skipList = document.getElementById("kb-skipped-list");
    const allSkipped = result.scanSkipped || [];
    if (skipSec && skipCount && skipList) {
      skipSec.style.display = "block";
      skipCount.textContent = allSkipped.length;
      // Group by reason
      const byReason = {};
      for (const s of allSkipped) {
        const reason = s.reason || "unknown";
        if (!byReason[reason]) byReason[reason] = [];
        byReason[reason].push(s);
      }
      skipList.innerHTML = Object.entries(byReason)
        .map(([reason, items]) => {
          return (
            '<div style="margin-bottom:6px;">' +
            '<div style="font-size:10px;font-weight:600;color:#b45309;margin-bottom:2px;">' +
            _escHtml(reason) +
            " (" +
            items.length +
            ")</div>" +
            items
              .slice(0, 5)
              .map(
                (s) =>
                  '<div style="font-size:10px;color:var(--gray);padding:1px 0;padding-left:8px;">' +
                  _escHtml((s.path || "").split("/").pop()) +
                  "</div>",
              )
              .join("") +
            (items.length > 5
              ? '<div style="font-size:9px;color:var(--gray);padding-left:8px;">+ ' +
                (items.length - 5) +
                " more</div>"
              : "") +
            "</div>"
          );
        })
        .join("");
    }
  }
}

function _reportKbScanResult(result) {
  if (result?.error) {
    showToast("Scan error: " + result.error, "error");
  } else {
    if (result.cancelled) {
      showToast("\u23f9\ufe0f Scan cancelled — partial results kept", "info");
    } else {
      let msg = "\u2705 Scan complete — " + (result.processed || 0) + " files indexed";
      if (result.skipped > 0) msg += ", " + result.skipped + " skipped";
      if (result.truncated) msg += " (stopped at file cap)";
      if (result.timedOut) msg += " (scan deadline reached — run again to continue)";
      showToast(msg, "success");
    }
    // Show cloud warnings if any
    if (result.warnings?.length) {
      for (const w of result.warnings) showToast("\u26a0\ufe0f " + w, "warning");
    }
    _renderKbSkippedSection(result);
  }
}

async function kbScanNow() {
  const { progress, progressText, cancelBtn, pauseBtn } = _beginKbScanUi();

  // Listen for progress updates — live: files found (scan phase) + indexed (batch phase)
  window.YOY.kb.onProgress?.((data) => _onKbScanProgress(progressText, data));

  const doCancel = async () => {
    try {
      await window.YOY.kb.cancelScan?.();
    } catch (_) { /* best-effort optional cancel — scan may already be finished; safe to ignore */ }
  };
  if (cancelBtn) {
    cancelBtn.onclick = doCancel;
    cancelBtn.disabled = false;
  }

  // W3: Pause / Resume toggle
  let paused = false;
  const doPauseToggle = async () => {
    paused = !paused;
    try {
      if (paused) await window.YOY.kb.pauseScan?.();
      else await window.YOY.kb.resumeScan?.();
    } catch (_) { /* best-effort optional pause/resume signal — UI toggles regardless; safe to ignore */ }
    if (pauseBtn) {
      pauseBtn.textContent = paused ? "\u25b6 Resume" : "\u23f8 Pause";
    }
    if (progressText) {
      progressText.textContent = paused ? "\u23f8 Paused — press Resume to continue (progress saved)" : "Scanning folders\u2026";
    }
  };
  if (pauseBtn) {
    pauseBtn.onclick = doPauseToggle;
    pauseBtn.disabled = false;
  }

  try {
    const result = await window.YOY.kb.scanNow();
    _reportKbScanResult(result);
  } catch (e) {
    showToast("Scan failed: " + e.message, "error");
  } finally {
    window.YOY.kb.offProgress?.();
    if (progress) progress.style.display = "none";
    if (cancelBtn) cancelBtn.style.display = "none";
    if (pauseBtn) pauseBtn.style.display = "none";
    await loadKbStatus();
  }
}

async function kbAddPath() {
  try {
    const result = await window.YOY.kb.browseFolder();
    if (!result?.canceled && result?.path) {
      // Cloud-mount awareness — warn before first scan of a cloud folder
      let cloudWarn = "";
      try {
        const cc = await window.YOY.kb.checkCloud?.(result.path);
        if (cc?.isCloud) {
          cloudWarn =
            " — ⚠️ Cloud folder: first scan may be slow (metadata downloads over the network). You can cancel anytime.";
        }
      } catch (_) { /* best-effort optional cloud pre-check — hint stays empty on failure; safe to ignore */ }
      await window.YOY.kb.addPath(result.path);
      showToast("Folder added: " + result.path + cloudWarn, cloudWarn ? "warning" : "success");
      await loadKbStatus();
    }
  } catch (e) {
    showToast("Could not add folder.", "error");
  }
}

async function kbRemovePath(folderPath) {
  try {
    await window.YOY.kb.removePath(folderPath);
    showToast("Folder removed", "info");
    await loadKbStatus();
  } catch (e) {
    showToast("Could not remove folder.", "error");
  }
}
