// Knowledge Viewer + Settings — extracted from index.html Block 1a
// Functions: saveLanguagePreference, saveAppBehaviour, loadKnowledgeViewer,
// deleteKnowledgeEntry, clearAllKnowledge, saveDeveloperMode
// PHASE 1 FIX: Now handles structured DCI entries (objects) instead of raw strings

// ── Single owners for the knowledge row renderer ──────────────────────
// [beat-1942] The map callback that rendered each row carried 46 of
// cognitive complexity because four separate concerns were inlined in it:
// (a) escaping, (b) type→style lookup, (c) legacy/DCI normalisation,
// (d) markup assembly. Each now has exactly one owner below.

// ONE escaper for every interpolated value. Before this the file carried
// four hand-rolled variants — /[&<>"']/ for the type and source label,
// /[&<>]/ for the error text, and a bare </> pass for the entry body — so
// the same value was escaped differently depending on which field it
// landed in. Escaping is now decided once, not per field.
var KNOWLEDGE_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escapeKnowledgeHtml(value) {
  return String(value).replace(/[&<>"']/g, function (c) {
    return KNOWLEDGE_ESCAPES[c];
  });
}

// Type → (colour, icon). Was two parallel 6-branch ternary chains, which
// had to be edited in lockstep to stay consistent; now one lookup table.
var KNOWLEDGE_TYPE_STYLES = {
  FACT: { color: "#0369a1", icon: "📌" },
  LESSON: { color: "#059669", icon: "💡" },
  ENTITY: { color: "#7c3aed", icon: "🔗" },
  DECISION: { color: "#1d4ed8", icon: "✅" },
  PREFERENCE: { color: "#9333ea", icon: "💜" },
};
var KNOWLEDGE_TYPE_FALLBACK = { color: "#059669", icon: "📝" };
function knowledgeTypeStyle(type) {
  return KNOWLEDGE_TYPE_STYLES[type] || KNOWLEDGE_TYPE_FALLBACK;
}

// Legacy string entries and DCI objects → one shape {type,text,date,id,sourceLabel}.
// Was a 40-line if/else inside the map callback.
function normaliseKnowledgeEntry(entry, index) {
  if (typeof entry === "string") {
    // Legacy format: "[FACT] (2026-08-07) text"
    var typeMatch = entry.match(/^\[([A-Z]+)\s*\]/);
    // [T2-BC wave-29] "(?:\d{4}-\d{2}-\d{2})?" wrapped in a run of \s* was
    // star-height 2 (nested quantifier). Split into linear passes: fixed-width
    // tag strip, whitespace trim, then a fixed-width 10-char date slice.
    var text = entry.replace(/^\[[^\]]{1,512}\]/, "").trimStart();
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) text = text.slice(10).trimStart();
    var dateMatch = entry.match(/\((\d{4}-\d{2}-\d{2})\)/);
    return {
      type: typeMatch ? typeMatch[1].trim() : "LESSON",
      text: text,
      date: dateMatch ? dateMatch[1] : "",
      id: entry,
      sourceLabel: "",
    };
  }
  // New DCI structured format
  var dciType = (entry.type || "fact").toUpperCase();
  var dciText = entry.title || entry.preview || "";
  // Show the meaningful title; if it looks like a bare filename
  // (e.g. "lesson 1784686939859"), fall back to the preview body.
  if (/^(lesson|failure|error)\s+\d+$/i.test(dciText.trim()) && entry.preview) {
    dciText = entry.preview;
  }
  return {
    type: dciType,
    text: dciText,
    date: entry.modified ? entry.modified.substring(0, 10) : "",
    id: entry.id || entry.title || "entry-" + index,
    sourceLabel: entry.source || "",
  };
}

// Markup assembly only — no decisions, so it stays flat.
function knowledgeEntryHtml(entry, index) {
  var row = normaliseKnowledgeEntry(entry, index);
  var style = knowledgeTypeStyle(row.type);
  var encodedId = encodeURIComponent(typeof row.id === "string" ? row.id : JSON.stringify(row.id));
  return (
    '<div style="background:var(--background);border:1px solid var(--border);border-radius:8px;padding:8px 10px;display:flex;align-items:flex-start;gap:8px;">' +
    '<span style="font-size:14px;flex-shrink:0;margin-top:1px;">' +
    style.icon +
    "</span>" +
    '<div style="flex:1;min-width:0;">' +
    '<div style="font-size:11px;font-weight:600;color:' +
    style.color +
    ';margin-bottom:2px;">' +
    escapeKnowledgeHtml(row.type) +
    (row.date ? " · " + row.date : "") +
    (row.sourceLabel ? ' · <span style="opacity:0.6;">' + escapeKnowledgeHtml(row.sourceLabel) + "</span>" : "") +
    "</div>" +
    '<div style="font-size:12px;line-height:1.5;word-break:break-word;">' +
    escapeKnowledgeHtml(row.text) +
    "</div>" +
    "</div>" +
    "<button onclick=\"deleteKnowledgeEntry(this,'" +
    encodedId +
    '\')" title="Delete this entry" style="background:none;border:none;cursor:pointer;color:var(--text-muted);font-size:14px;padding:0 2px;flex-shrink:0;opacity:0.5;" onmouseover="this.style.opacity=\'1\'" onmouseout="this.style.opacity=\'0.5\'">✕</button>' +
    "</div>"
  );
}

var KNOWLEDGE_LOADING_HTML =
  '<div style="font-size:11px;color:var(--text-muted);text-align:center;padding:12px;">Loading…</div>';
var KNOWLEDGE_EMPTY_HTML =
  '<div style="font-size:11px;color:var(--text-muted);text-align:center;padding:16px;">No knowledge entries yet — YOY will learn from your conversations automatically.</div>';

function knowledgeErrorHtml(e) {
  return (
    '<div style="font-size:11px;color:#dc2626;padding:10px;">Error loading knowledge: ' +
    escapeKnowledgeHtml(e && e.message ? e.message : e) +
    "</div>"
  );
}

// Sequencer only: fetch → empty check → render → badge → single error path.
async function loadKnowledgeViewer() {
  var container = document.getElementById("knowledge-entries");
  if (!container) return;
  container.innerHTML = KNOWLEDGE_LOADING_HTML;
  try {
    var result = await window.YOY.invoke("knowledge-list");
    var entries = result?.entries || [];
    if (!entries.length) {
      container.innerHTML = KNOWLEDGE_EMPTY_HTML;
      return;
    }
    container.innerHTML = entries.slice(0, 100).map(knowledgeEntryHtml).join("");

    // Update count badge if present
    var countEl = document.getElementById("knowledge-count");
    if (countEl) countEl.textContent = (result?.total || entries.length) + " entries";
  } catch (e) {
    container.innerHTML = knowledgeErrorHtml(e);
  }
}

async function deleteKnowledgeEntry(btn, encodedId) {
  try {
    var id = decodeURIComponent(encodedId);
    var row = btn.closest('div[style*="border-radius:8px"]');
    if (row) row.style.opacity = "0.4";
    var result = await window.YOY.invoke("knowledge-delete", { id: id });
    if (!result?.success) {
      result = await window.YOY.invoke("knowledge-delete", id);
    }
    if (result?.success) {
      if (row) row.remove();
      showToast("Entry deleted", "success");
    } else {
      if (row) row.style.opacity = "1";
      showToast("Could not delete entry", "error");
    }
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

async function clearAllKnowledge() {
  if (!confirm("Clear all learned knowledge? This cannot be undone.")) return;
  try {
    var result = await window.YOY.invoke("knowledge-clear");
    if (result?.success) {
      showToast("Knowledge cleared", "success");
      loadKnowledgeViewer();
    } else {
      showToast("Could not clear knowledge", "error");
    }
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

function saveDeveloperMode() {
  try {
    var enabled = document.getElementById("toggle-developer-mode")?.checked || false;
    window.YOY.invoke("save-security-setting", {
      setting: "developerMode",
      enabled: enabled,
    })
      .then((res) => {
        // [2026-11-23 11:30 code review] This used to toast success on ANY resolution. The IPC now answers
        // {success:false, error} when the key is unknown or the write failed, so honour it instead of lying.
        if (res && res.success === false) {
          showToast("❌ Could not save setting: " + (res.error || "unknown error"), "error");
          const box = document.getElementById("toggle-developer-mode");
          if (box) box.checked = !enabled;
          return;
        }
        showToast(enabled ? "🛠️ Developer Mode enabled" : "Developer Mode disabled", "success");
      })
      .catch((e) => {
        showToast("Could not save setting: " + e.message, "error");
      });
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

// ── Window exports for HTML onclick access ──
window.clearAllKnowledge = clearAllKnowledge;
window.loadKnowledgeViewer = loadKnowledgeViewer;
window.deleteKnowledgeEntry = deleteKnowledgeEntry;
window.saveDeveloperMode = saveDeveloperMode;
