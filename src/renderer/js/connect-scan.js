/**
 * AME Cycle 632 (2026-11-06): connect-scan.js — extracted from connect-tab.js.
 * Zone: L26-193 (168 lines) CHARLES banner + security/onboarding scan family:
 * openAccessibilitySettings / checkAccessibilityPermission / onFileAccessToggle /
 * onDesktopAutomationToggle / scanLocalTools / openConnectWizard.
 * All awaits try/catch-wrapped (W64 audit: zero new findings). Sole host caller is
 * scanLocalTools() at init (call-time); exports via connect-tail.js riders.
 * Flat classic script; loads immediately after connect-tab.js. Guard: r150-connect-scan.
 */
// ================================================
// CHARLES v1.6.7 — Security + Skills + Connect JS
// ================================================
async function openAccessibilitySettings() {
  try {
    await window.YOY.softwareControl.openAccessibilitySettings();
  } catch (e) {
    console.warn("[renderer:connect-tab:22]", e);
  }
}

async function checkAccessibilityPermission() {
  try {
    const r = await window.YOY.softwareControl.checkAccessibility();
    const el = document.getElementById("sc-permission-status");
    el.style.display = "block";
    if (r.granted) {
      el.style.background = "var(--success-light)";
      el.style.color = "var(--success)";
      el.innerHTML = "✅ Accessibility permission granted — Desktop Automation ready!";
      document.getElementById("desktop-automation-notice").style.display = "none";
    } else {
      el.style.background = "var(--danger-light)";
      el.style.color = "var(--danger)";
      el.innerHTML = "❌ Not granted yet. Please follow the steps above.";
    }
  } catch (e) {
    console.warn(e);
  }
}

function onFileAccessToggle() {
  const fileOn = !!document.getElementById("file-access")?.checked;
  const daEl = document.getElementById("desktop-automation-enabled");
  const depNotice = document.getElementById("automation-dependency-notice");
  // S4 fix: Desktop Automation requires File Access — correct dependency.
  // Browser Control (Playwright isolated) does NOT require File Access — removed that false gate.
  if (daEl) {
    if (!fileOn) {
      daEl.checked = false;
      daEl.disabled = true;
    } else {
      daEl.disabled = false;
    }
  }
  if (depNotice) depNotice.style.display = fileOn ? "none" : "block";
  if (!fileOn) {
    const notice = document.getElementById("desktop-automation-notice");
    if (notice) notice.style.display = "none";
    // P2 FIX: Software Control also requires File Access — chain the lock.
    const scEl = document.getElementById("software-control-apps-enabled");
    if (scEl) {
      scEl.checked = false;
      scEl.disabled = true;
    }
  } else {
    const scEl = document.getElementById("software-control-apps-enabled");
    if (scEl) scEl.disabled = false;
  }
  autoSaveSecurity();
}

function onDesktopAutomationToggle(cb) {
  const notice = document.getElementById("desktop-automation-notice");
  if (notice) notice.style.display = cb.checked ? "block" : "none";
  // S3 fix: show platform-correct accessibility instructions
  if (cb.checked) {
    const isMac = /mac/i.test(navigator.platform || navigator.userAgent);
    const winEl = document.getElementById("da-notice-win");
    const macEl = document.getElementById("da-notice-mac");
    if (winEl) winEl.style.display = isMac ? "none" : "inline";
    if (macEl) macEl.style.display = isMac ? "inline" : "none";
  }
  // P2 FIX: Software Control requires Desktop Automation — chain the lock.
  const scEl = document.getElementById("software-control-apps-enabled");
  if (scEl) {
    if (!cb.checked) {
      scEl.checked = false;
      scEl.disabled = true;
    } else {
      scEl.disabled = false;
    }
  }
  autoSaveSecurity();
}

async function scanLocalTools() {
  const grid = document.getElementById("local-tools-grid");
  if (!grid) return;
  grid.innerHTML =
    '<div style="font-size:12px;color:var(--text-muted);padding:8px;">&#128269; Scanning installed tools...</div>';
  try {
    const results = await window.YOY.appCtrl.scan();
    const icons = {
      ollama: "&#129302;",
      mermaid: "&#128202;",
      python3: "&#128444;&#65039;",
      libreoffice: "&#128196;",
      inkscape: "&#127912;",
      drawio: "&#128200;",
      blender: "&#127912;",
      "obs-studio": "&#127909;",
      audacity: "&#127925;",
      gimp: "&#128444;",
    };
    const entries = Object.values(results);
    if (!entries.length) {
      grid.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:8px;">No CLI tools detected.</div>';
      return;
    }
    grid.innerHTML = entries
      .map((h) => {
        const avail = h.available;
        const running = h.running !== undefined ? (h.running ? " &bull; running" : " &bull; offline") : "";
        const colour = avail ? "var(--success-dark)" : "var(--gray-light)";
        const bg = avail ? "var(--success-light)" : "var(--background)";
        const border = avail ? "var(--success-border)" : "var(--border)";
        const badge = avail ? "&#10003;" : "&#9679;";
        return `<div style="padding:8px 10px;background:${bg};border:1px solid ${border};border-radius:8px;">
            <div style="font-size:12px;font-weight:700;color:${colour};">${icons[h.id] || "&#128295;"} ${h.name}</div>
            <div style="font-size:11px;color:${colour};margin-top:2px;">${badge} ${avail ? "Available" : "Not installed"}${running}</div>
          </div>`;
      })
      .join("");
  } catch (e) {
    grid.innerHTML = `<div style="font-size:12px;color:var(--danger);padding:8px;">Scan failed: ${_ctEscape(e.message)}</div>`;
  }
}

function openConnectWizard(appId) {
  connectWizardApp = appId;
  connectWizardProvider = null;
  const overlay = document.getElementById("connect-wizard-overlay");
  if (overlay) overlay.style.display = "flex";
  const GOOGLE_SERVICES = ["gmail", "google-drive", "google-calendar", "google-tasks"];
  const MICROSOFT_SERVICES = ["outlook", "onedrive", "microsoft-todo", "microsoft"];
  // IMAP/CalDAV-first: Gmail opens the email wizard (App Password primary, OAuth advanced);
  // Google Calendar opens the calendar wizard (CalDAV/Apple first, Google OAuth as one option).
  if (appId === "gmail") {
    document.getElementById("wizard-title").textContent = "Connect Gmail";
    renderEmailWizardStep1();
    return;
  }
  if (appId === "google-calendar") {
    document.getElementById("wizard-title").textContent = "Connect Calendar";
    renderCalendarWizardStep1();
    return;
  }
  if (GOOGLE_SERVICES.includes(appId) || MICROSOFT_SERVICES.includes(appId)) {
    const label = appId
      .split("-")
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(" ");
    document.getElementById("wizard-title").textContent = "Connect " + label;
    startGoogleOAuthFlow(appId);
    return;
  } else if (appId === "email") {
    document.getElementById("wizard-title").textContent = "Connect Email";
    renderEmailWizardStep1();
  } else if (appId === "calendar") {
    document.getElementById("wizard-title").textContent = "Connect Calendar";
    renderCalendarWizardStep1();
  } else {
    renderGenericWizard(appId);
  }
}
