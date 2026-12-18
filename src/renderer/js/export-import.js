// Export/Import Memories - extracted from index.html
// Functions: selectExportOpt, selectImportOpt, showExportModal, hideExportModal,
//            doExport, showImportModal, hideImportModal, doImport,
//            exportMemories, importMemories, importFromOpenClaw, clearAllMemories

function selectExportOpt(opt) {
  _exportOpt = opt;
  ["memory", "full"].forEach((o) => {
    const lbl = document.getElementById("export-opt-" + o + "-label");
    const chk = document.getElementById("export-check-" + o);
    const active = o === opt;
    if (lbl) {
      lbl.style.borderColor = active ? "var(--primary,#7c3aed)" : "var(--border)";
      lbl.style.background = active ? "rgba(124,58,237,0.06)" : "var(--card-bg,#1e2130)";
    }
    if (chk) chk.style.opacity = active ? "1" : "0";
  });
}

function selectImportOpt(opt) {
  _importOpt = opt;
  ["merge", "replace"].forEach((o) => {
    const lbl = document.getElementById("import-opt-" + o + "-label");
    const chk = document.getElementById("import-check-" + o);
    const active = o === opt;
    const activeColor = o === "replace" ? "#b91c1c" : "#FF8F00";
    if (lbl) {
      lbl.style.borderColor = active ? (o === "replace" ? "#b91c1c" : "#FF8F00") : "var(--border)";
      lbl.style.background = active
        ? o === "replace"
          ? "rgba(185,28,28,0.06)"
          : "rgba(255,143,0,0.06)"
        : "var(--card-bg,#1e2130)";
    }
    if (chk) chk.style.opacity = active ? "1" : "0";
  });
}

async function showExportModal() {
  document.getElementById("export-modal").style.display = "block";
  document.getElementById("import-modal").style.display = "none";
  document.getElementById("export-modal").scrollIntoView({ behavior: "smooth", block: "center" });
  selectExportOpt("memory");
  // Estimate sizes
  try {
    const stats = await window.YOY.getWorkspaceStats?.();
    const memMB = stats?.storageMB || stats?.memSizeMB || "< 1";
    const worksMB = stats?.worksSizeMB;
    // memMB can be the string "< 1" - never do arithmetic on it directly
    const memNum = Number(memMB);
    const memBaseMB = Number.isFinite(memNum) ? memNum : 1;
    const el1 = document.getElementById("export-size-memory");
    const el2 = document.getElementById("export-size-full");
    if (el1) el1.textContent = "≈ " + memMB + " MB — memories, settings, and personality";
    if (el2)
      el2.textContent = worksMB
        ? "≈ " + (memBaseMB + Number(worksMB)).toFixed(0) + " MB — memories + " + worksMB + " MB of saved works"
        : "≈ " + memMB + " MB + saved works (size varies)";
  } catch (e) {
    /* non-critical */
  }
}

function hideExportModal() {
  document.getElementById("export-modal").style.display = "none";
}

async function doExport() {
  try {
    showToast("📤 Exporting…", "info");
    const result = await window.YOY.createBackup({
      includeWorks: _exportOpt === "full",
    });
    if (result?.success) {
      hideExportModal();
      showToast("✅ Exported to: " + (result.backupPath || "Saved Works folder"), "success");
    } else {
      showToast("❌ Export failed: " + (result?.error || "unknown"), "error");
    }
  } catch (e) {
    showToast("❌ " + e.message, "error");
  }
}

async function showImportModal() {
  document.getElementById("import-modal").style.display = "block";
  document.getElementById("export-modal").style.display = "none";
  document.getElementById("import-modal").scrollIntoView({ behavior: "smooth", block: "center" });
  selectImportOpt("merge");
}

function hideImportModal() {
  document.getElementById("import-modal").style.display = "none";
}

async function doImport() {
  if (_importOpt === "replace") {
    const confirmed = await _yoyConfirm({
      icon: "⚠️",
      title: "Replace ALL memories?",
      body: "This will DELETE all your current memories and replace them with the imported file. This CANNOT be undone. Are you absolutely sure?",
      okText: "Yes, Replace Everything",
      okColor: "#EF4444",
    });
    if (!confirmed) return;
  }
  try {
    const result = await window.YOY.restoreBackup({ mode: _importOpt });
    if (result?.success) {
      hideImportModal();
      showToast("✅ Memories " + (_importOpt === "merge" ? "merged" : "replaced") + " successfully!", "success");
      loadMemoryStats();
    } else {
      showToast("❌ " + (result?.error || "Import cancelled"), "error");
    }
  } catch (e) {
    showToast("❌ " + e.message, "error");
  }
}

// Keep old names as aliases for any code that still calls them
function exportMemories() {
  showExportModal();
}
function importMemories() {
  showImportModal();
}

// Import from OpenClaw workspace
async function importFromOpenClaw() {
  if (
    !(await _yoyConfirm({
      icon: "🤖",
      title: "Import from OpenClaw?",
      body: "Copies your OpenClaw workspace and extracts memory files into YOY. Your OpenClaw files will not be modified.",
      okText: "Import",
      okColor: "#4CAF50",
    }))
  )
    return;
  try {
    const result = await window.YOY.importOpenClawMemory();
    if (result.success) {
      showToast("✅ OpenClaw imported! " + result.imported + " items", "success");
    } else showToast("❌ " + (result.error || "Import cancelled"), "error");
  } catch (e) {
    showToast("❌ " + e.message, "error");
  }
}

// Clear all memories — only called from the reset gate after user typed "RESET"
async function clearAllMemories() {
  try {
    assertIpcOk(await window.YOY.clearMemory(), "clear all memories");
    closeResetGate();
    showToast("✅ All memories cleared. YOY has been reset.", "success");
    setTimeout(() => loadMemoryStats(), 800);
  } catch (e) {
    showToast("❌ Reset failed: " + e.message, "error");
  }
}

// ============ TTS TEXT STRIPPING ============

// ── Window exports for HTML onclick access ──
window.clearAllMemories = clearAllMemories;
window.doExport = doExport;
window.doImport = doImport;
window.hideExportModal = hideExportModal;
window.hideImportModal = hideImportModal;
window.selectExportOpt = selectExportOpt;
window.selectImportOpt = selectImportOpt;
window.showExportModal = showExportModal;
window.showImportModal = showImportModal;

// ── Auto-export to window (for cross-file scope sharing) ──
window.exportMemories = exportMemories;
window.importFromOpenClaw = importFromOpenClaw;
window.importMemories = importMemories;
