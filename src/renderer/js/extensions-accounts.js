// ═══════════════════════════════════════════════════════
// EXTENSIONS ACCOUNTS — accounts-first redesign (draft v3), split out of
// extensions-tab.js to keep that file under the r32 40k scanner red line.
// Global state (_extSeg / _extView) + the three bridges live in extensions-tab.js.
// ═══════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════
// ACCOUNTS-FIRST REDESIGN — glance chips + Email/Calendar account rows
// (draft v3 → real UI). Every button below calls a REAL IPC path:
//   email rows  → window.YOY.emailAccountsList(true) / emailAccountsSetEnabled(id, enabled)
//   check now   → window.YOY.emailSync.status() + .count()
//   calendar    → getConfig().calendar.icsUrl (calendar-get-ics-url)
//   cloud       → scConnectApp('onedrive' | 'dropbox')  → invoke('sc.connect')
//   apps        → connectMcpApp / renderBrowseApps      → existing MCP catalog
// ═══════════════════════════════════════════════════════

function _extSetText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(val);
}

function extToggleMore() {
  const body = document.getElementById("ext-more-body");
  const btn = document.getElementById("ext-more-toggle");
  if (!body) return;
  const open = body.style.display !== "none";
  body.style.display = open ? "none" : "block";
  if (btn) btn.textContent = open ? "Show" : "Hide";
  if (!open) {
    try {
      extSwitchSeg(_extSeg);
      extFilterView(_extView);
    } catch (e) {
      console.warn("[ext-redesign] segment init failed (non-fatal):", e?.message || e);
    }
  }
}

function extOpenAppDirectory() {
  // "Browse and connect from hundreds of available apps" — opens the Apps segment
  // with the full catalog view and scrolls to the browse list (real, wired path).
  try {
    extAccountsSwitchSeg("apps");
    extAccountsFilterView("all");
    const el = document.getElementById("ext-section-browse");
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start" });
  } catch (e) {
    console.warn("[ext-redesign] extOpenAppDirectory failed (non-fatal):", e?.message || e);
  }
}

function extAccountsSwitchSeg(which) {
  _extSeg = which === "skills" ? "skills" : "apps";
  const apps = document.getElementById("ext-panel-apps");
  const skills = document.getElementById("ext-panel-skills");
  const ba = document.getElementById("ext-seg-apps");
  const bs = document.getElementById("ext-seg-skills");
  if (apps) apps.style.display = _extSeg === "apps" ? "" : "none";
  if (skills) skills.style.display = _extSeg === "skills" ? "" : "none";
  if (ba) ba.classList.toggle("active", _extSeg === "apps");
  if (bs) bs.classList.toggle("active", _extSeg === "skills");
}

function extAccountsFilterView(view) {
  _extView = view;
  const conn = document.getElementById("ext-connected-block");
  const browse = document.getElementById("ext-section-browse");
  const cats = document.getElementById("ext-category-pills");
  const head = document.getElementById("ext-available-header");
  const isAll = view === "all";
  const isConn = view === "connected";
  if (conn) conn.style.display = isConn || isAll ? "" : "none";
  if (browse) browse.style.display = isConn ? "none" : "";
  if (cats) cats.style.display = isConn ? "none" : "";
  if (head) head.style.display = isConn ? "none" : "";
  ["all", "connected", "available"].forEach((v) => {
    const b = document.getElementById("ext-fchip-" + v);
    if (b) b.classList.toggle("active", v === view);
  });
}

function _extProviderLabel(p) {
  const k = String(p || "").toLowerCase();
  if (k === "imap") return "IMAP";
  if (k === "gmail" || k === "gmail-legacy") return "Gmail";
  if (k === "outlook" || k === "microsoft") return "Microsoft";
  return p ? String(p) : "Email";
}

async function extAccountsRefresh() {
  const esc = typeof __esc === "function" ? __esc : (s) => String(s || "");
  const jsArg = typeof _extJsArg === "function" ? _extJsArg : (s) => String(s || "");

  // ── Email accounts ── (real: email-accounts-list)
  const emailBox = document.getElementById("ext-email-accounts-list");
  let accounts = [];
  try {
    const r = await window.YOY?.emailAccountsList?.(true);
    accounts = r && Array.isArray(r.accounts) ? r.accounts : [];
  } catch (e) {
    console.warn("[ext-redesign] email accounts load failed (non-fatal):", e?.message || e);
  }
  const emailOn = accounts.filter((a) => a && a.enabled !== false).length;
  _extSetText("ext-glance-email", emailOn);
  if (emailBox) {
    if (!accounts.length) {
      emailBox.innerHTML = '<div class="ext-loading">No email account connected yet — add one below.</div>';
    } else {
      emailBox.innerHTML = accounts
        .map((a) => {
          const enabled = a.enabled !== false;
          const addr = esc(a.email || a.label || a.id);
          const meta = esc(_extProviderLabel(a.provider)) + (a.label ? " · " + esc(a.label) : "");
          return (
            '<div class="ext-row">' +
            '<span class="ext-dot' +
            (enabled ? "" : " off") +
            '"></span>' +
            '<div class="ext-who"><div class="ext-addr">' +
            addr +
            "</div>" +
            '<div class="ext-meta">' +
            meta +
            "</div></div>" +
            '<span class="ext-pill ' +
            (enabled ? "ok" : "off") +
            '">' +
            (enabled ? "Connected" : "Paused") +
            "</span>" +
            '<button class="ext-btn sm" onclick="extEmailAccountToggle(\'' +
            jsArg(a.id) +
            "', " +
            (enabled ? "false" : "true") +
            ')">' +
            (enabled ? "Pause" : "Resume") +
            "</button></div>"
          );
        })
        .join("");
    }
  }

  // ── Calendar ── (real: calendar-get-ics-url → cfg.calendar.icsUrl)
  const calBox = document.getElementById("ext-calendar-accounts-list");
  let icsUrl = null;
  try {
    const cfg = (await window.YOY?.getConfig?.()) || {};
    icsUrl = (cfg.calendar && cfg.calendar.icsUrl) || null;
  } catch (e) {
    console.warn("[ext-redesign] calendar config read failed (non-fatal):", e?.message || e);
  }
  _extSetText("ext-glance-cal", icsUrl ? 1 : 0);
  if (calBox) {
    if (!icsUrl) {
      calBox.innerHTML = '<div class="ext-loading">No calendar connected yet — add one below.</div>';
    } else {
      let host = "";
      try {
        host = new URL(icsUrl).hostname;
      } catch (_) {
        host = "iCal";
      }
      calBox.innerHTML =
        '<div class="ext-row">' +
        '<span class="ext-dot"></span>' +
        '<div class="ext-who"><div class="ext-addr">' +
        esc(host) +
        "</div>" +
        '<div class="ext-meta">iCal link · read-only</div></div>' +
        '<span class="ext-pill ok">Connected</span>' +
        '<button class="ext-btn sm" onclick="connectNativeApp(\'gcal\')">Change</button></div>';
    }
  }

  // ── Cloud (real: sc.getConfig → connected map, same call scConnectApp uses) ──
  let cloud = 0;
  try {
    const sc = await window.YOY?.invoke?.("sc.getConfig");
    const c = (sc && sc.connected) || {};
    if (c.onedrive) cloud++;
    if (c.dropbox) cloud++;
  } catch (e) {
    console.warn("[ext-redesign] cloud config read failed (non-fatal):", e?.message || e);
  }
  _extSetText("ext-glance-cloud", cloud);

  // ── Apps / Skills counts ──
  // [apps-count-fix] the glance chip counts CONNECTED apps, not the catalog
  // size — showing 183 when nothing is connected read as "183 connected".
  try {
    const servers = (await window.YOY?.mcpListServers?.()) || [];
    const connected = servers.filter((s) => s && (s.status === "running" || s.status === "connected")).length;
    _extSetText("ext-glance-apps", connected);
    _extSetText("ext-seg-apps-count", connected);
  } catch (e) {
    console.warn("[ext-redesign] apps count failed (non-fatal):", e?.message || e);
  }
  // skills total is rendered by unifiedRenderList() — mirror it after it paints
  const _syncSkills = () => {
    const t = document.getElementById("unified-total-count");
    if (t) _extSetText("ext-glance-skills", t.textContent || "0");
    if (t) _extSetText("ext-seg-skills-count", t.textContent || "0");
  };
  setTimeout(_syncSkills, 400);
  setTimeout(_syncSkills, 1500);
}

async function extEmailAccountToggle(id, enabled) {
  try {
    const r = await window.YOY?.emailAccountsSetEnabled?.(id, enabled);
    if (r && r.success === false) {
      showToast("Failed: " + (r.error || "unknown"), "error");
      return;
    }
    showToast(enabled ? "Account resumed" : "Account paused", "success");
    await extRefreshAccounts();
  } catch (e) {
    showToast("Failed: " + (e?.message || "unknown"), "error");
  }
}

async function extCheckEmailNow() {
  const btn = document.getElementById("ext-email-checknow");
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Checking…";
    }
    const api = (window.YOY && (window.YOY.emailSync || window.YOY.emailMemory)) || null;
    const cnt = api && typeof api.count === "function" ? await api.count() : null;
    const st = api && typeof api.status === "function" ? await api.status() : null;
    const n = cnt && (cnt.count ?? cnt.total ?? 0);
    const lastRaw = (cnt && cnt.lastSync) || (st && st.lastSync) || null;
    const last = lastRaw ? new Date(lastRaw).toLocaleString() : "—";
    showToast("Email checked — " + (n || 0) + " message(s) indexed. Last sync: " + last, "success");
    await extRefreshAccounts();
  } catch (e) {
    showToast("Email check failed: " + (e?.message || "unknown"), "error");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Check now";
    }
  }
}
