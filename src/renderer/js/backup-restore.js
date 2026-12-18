// Backup/Restore - extracted from index.html
// Functions: backupNow, restoreFromBackup, viewBackupHistory, toggleAutoBackup,
//            loadAutoBackupSettings, saveAutoBackup

async function backupNow() {
  try {
    showToast("🔒 Creating backup…", "info");
    const result = await window.YOY.createBackup();
    if (result.success) {
      showToast("✅ Backup created — saved to your Saved Works folder.", "success");
      loadMemoryStats();
    } else {
      showToast("❌ Backup failed: " + (result.error || "unknown error"), "error");
    }
  } catch (e) {
    showToast("❌ " + e.message, "error");
  }
}

async function restoreFromBackup() {
  if (
    !(await _yoyConfirm({
      icon: "💾",
      title: "Restore from backup?",
      body: "This will REPLACE your current memories with the backup file. Make sure you have a current backup before doing this.",
      okText: "Restore",
      okColor: "#FF8F00",
    }))
  )
    return;
  try {
    const result = await window.YOY.restoreBackup();
    if (result.success) {
      showToast("✅ Restored from backup!", "success");
      loadMemoryStats();
    } else showToast("❌ " + (result.error || "Restore cancelled"), "error");
  } catch (e) {
    showToast("❌ " + e.message, "error");
  }
}

// View backup history in a proper YOY card
async function viewBackupHistory() {
  try {
    const status = await window.YOY.getBackupStatus?.();
    if (!status) {
      showToast("Backup status unavailable.", "info");
      return;
    }
    if (!status.hasBackup) {
      await _yoyConfirm({
        icon: "💾",
        title: "No Backups Found",
        body: 'No backups have been created yet. Click "Backup Now" to create your first backup.',
        okText: "OK",
        okColor: "#4CAF50",
        hideCancel: true,
      });
    } else {
      const dt = status.lastBackup ? new Date(status.lastBackup).toLocaleString() : "Unknown";
      const sz = status.backupSizeMB ? status.backupSizeMB + " MB" : "Size unknown";
      await _yoyConfirm({
        icon: "📋",
        title: "Backup History",
        body: `Last backup: ${dt}\nSize: ${sz}\nLocation: ${status.backupPath || "Saved Works folder"}\n\n${status.backupCount > 1 ? status.backupCount + " backups stored (keeping last 7)." : "1 backup stored."}`,
        okText: "OK",
        okColor: "#1976D2",
        hideCancel: true,
      });
    }
  } catch (e) {
    showToast("Could not load backup history.", "error");
  }
}

// Auto-backup toggle — show/hide settings (always visible when ON by default)
function toggleAutoBackup() {
  const checked = document.getElementById("auto-backup-toggle")?.checked;
  const s = document.getElementById("auto-backup-settings");
  if (s) s.style.display = checked ? "block" : "none";
}

// Load saved auto-backup settings from config and restore toggle state
async function loadAutoBackupSettings() {
  try {
    const raw = await window.YOY.loadSecurity?.();
    // [2026-11-25] ipc-result.js convention: the main process answers {success:false,error}
    // instead of throwing. The old `(await ...) || {}` swallowed that envelope and silently
    // painted the DEFAULT schedule (enabled/daily/01:00) over the user's saved one — the user
    // saw their auto-backup settings "reset" with no error to diagnose. Surface the reason.
    const loadFailed =
      typeof window.ipcFailed === "function"
        ? window.ipcFailed(raw)
        : !!(raw && (raw.success === false || raw.ok === false));
    if (loadFailed) {
      showToast(
        "❌ Could not load auto-backup settings: " + (raw.error || raw.message || "config read failed"),
        "error",
      );
      return;
    }
    const sec = raw || {};
    const ab = sec.autoBackup || {
      enabled: true,
      frequency: "daily",
      time: "01:00",
      includeSettings: true,
      includeWorks: false,
    };
    const tog = document.getElementById("auto-backup-toggle");
    const freq = document.getElementById("backup-frequency");
    const time = document.getElementById("backup-time");
    const incSet = document.getElementById("backup-settings");
    const incWrk = document.getElementById("backup-works");
    if (tog) tog.checked = ab.enabled !== false; // default ON
    if (freq) freq.value = ab.frequency || "daily";
    if (time) time.value = ab.time || "01:00";
    if (incSet) incSet.checked = ab.includeSettings !== false;
    if (incWrk) incWrk.checked = !!ab.includeWorks;
    const s = document.getElementById("auto-backup-settings");
    if (s) s.style.display = ab.enabled !== false ? "block" : "none";
  } catch (e) {
    console.warn("[backup-restore] auto-backup settings load failed:", e && e.message);
  }
}

async function saveAutoBackup() {
  const settings = {
    enabled: document.getElementById("auto-backup-toggle")?.checked !== false,
    frequency: document.getElementById("backup-frequency")?.value || "daily",
    time: document.getElementById("backup-time")?.value || "01:00",
    includeSettings: document.getElementById("backup-settings")?.checked !== false,
    includeWorks: !!document.getElementById("backup-works")?.checked,
  };
  try {
    const sec = (await window.YOY.loadSecurity?.()) || {};
    if (typeof window.YOY.saveSecurity !== "function") {
      throw new Error("saveSecurity unavailable - auto-backup settings were NOT saved");
    }
    // The main process answers {success:false} instead of throwing when the config write fails
    // (read-only data dir, full disk, locked keyring). Previously the answer was discarded here, so a
    // failed save still showed "✅ Auto-backup schedule saved!" and the user believed backups were
    // scheduled while nothing was written — the schedule vanished on restart. Assert the RESULT.
    const saved = await window.YOY.saveSecurity({
      ...sec,
      autoBackup: settings,
    });
    const saveFailed =
      typeof window.ipcFailed === "function"
        ? window.ipcFailed(saved)
        : !!(saved && (saved.success === false || saved.ok === false));
    if (saveFailed) {
      throw new Error(
        "auto-backup settings were NOT saved: " + (saved.error || saved.message || "config write failed"),
      );
    }
    showToast("✅ Auto-backup schedule saved!", "success");
  } catch (e) {
    showToast("❌ " + e.message, "error");
  }
}

// ── Export / Import Modals ─────────────────────────────────────────────
// biome-ignore lint/style/useConst: _exportOpt is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
let _exportOpt = "memory"; // 'memory' | 'full'
// biome-ignore lint/style/useConst: _importOpt is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
let _importOpt = "merge"; // 'merge' | 'replace'

// ── Window exports for HTML onclick access ──
window.backupNow = backupNow;
window.restoreFromBackup = restoreFromBackup;
window.saveAutoBackup = saveAutoBackup;
window.viewBackupHistory = viewBackupHistory;
window.loadAutoBackupSettings = loadAutoBackupSettings;

// ── Auto-export to window (for cross-file scope sharing) ──
window.toggleAutoBackup = toggleAutoBackup;
