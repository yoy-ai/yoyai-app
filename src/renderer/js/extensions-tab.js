// ═══════════════════════════════════════════════════════
// EXTENSIONS TAB — Sub-tab navigation + Browse Apps
// ═══════════════════════════════════════════════════════
let _extActiveCategory = "all";

function filterExtensions(query) {
  const q = (query || "").toLowerCase().trim();
  // Show/hide the ✕ clear button
  const clearBtn = document.getElementById("ext-search-clear");
  if (clearBtn) clearBtn.style.display = q ? "block" : "none";
  // Reset pagination on new search
  _extShown = 30;
  // Filter browse apps by both text and active category
  renderBrowseApps(q, _extActiveCategory);
  // Also filter skills if visible
  const skillList = document.getElementById("unified-addon-list");
  [skillList].forEach((container) => {
    if (!container) return;
    container.querySelectorAll("div").forEach((card) => {
      // Only filter top-level cards (not nested divs)
      if (card.parentElement !== container) return;
      const text = card.textContent.toLowerCase();
      card.style.display = !q || text.includes(q) ? "" : "none";
    });
  });
}

// ── Dynamic category pills from the real catalog categories ──
// Preferred display order (categories not listed here appear after, alphabetically)
const _CAT_ORDER = [
  "All",
  "Productivity",
  "Email & Calendar",
  "Project Mgmt",
  "Business & Finance",
  "Developer & DevOps",
  "Design & CAD",
  "Database & Data",
  "Web & CMS",
  "Marketing & SEO",
  "HR & Recruiting",
  "Automation",
  "Security",
  "Travel",
  "Other",
];
function renderCategoryPills(activeCat) {
  const cont = document.getElementById("ext-category-pills");
  if (!cont) return;
  const target = activeCat || _extActiveCategory || "all";
  // Count apps per real category
  const counts = {};
  (MCP_REGISTRY_APPS || []).forEach((a) => {
    const c = (a.ucat || a.cat) && (a.ucat || a.cat).trim() ? a.ucat || a.cat : "Other";
    counts[c] = (counts[c] || 0) + 1;
  });
  const cats = Object.keys(counts);
  cats.sort((a, b) => {
    const ia = _CAT_ORDER.indexOf(a),
      ib = _CAT_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  cont.innerHTML = ["all", ...cats]
    .map((cat) => {
      const label = cat === "all" ? "All" : cat;
      const count = cat === "all" ? (MCP_REGISTRY_APPS || []).length : counts[cat] || 0;
      const isActive = target === cat;
      return `<button class="ext-cat-pill${isActive ? " ext-cat-active" : ""}" onclick="filterByCategory('${cat}', this)" style="padding:4px 12px;border-radius:999px;border:1px solid ${isActive ? "var(--primary)" : "var(--border)"};background:${isActive ? "var(--primary)" : "var(--surface)"};color:${isActive ? "white" : "var(--text-secondary)"};font-size:11px;font-weight:${isActive ? 600 : 500};cursor:pointer;white-space:nowrap">${label} (${count})</button>`;
    })
    .join("");
}

function setBrowseCategory(cat) {
  _extActiveCategory = cat;
  _extShown = 30; // reset pagination on category switch
  renderCategoryPills(cat);
  const searchBox = document.getElementById("ext-search");
  const q = searchBox ? searchBox.value.toLowerCase().trim() : "";
  renderBrowseApps(q, cat);
}

function filterByCategory(cat, btn) {
  setBrowseCategory(cat);
}

// [AME C582] JS-string escaper for values injected into single-quoted inline
// onclick arguments (connection names are user/provider derived). HTML entities
// would be decoded before the JS is compiled, so quote/backslash escaping must
// happen here, not via __esc.
function _extJsArg(v) {
  return String(v == null ? "" : v)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/"/g, "&quot;")
    .replace(/</g, "\\x3c")
    .replace(/[\r\n]+/g, " ");
}

function __esc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

// [AME C582] Single source of truth for the loading-state button id. Two cards
// broke the appId→id derivation: the CalDAV card's button is
// #ext-native-icloudcal-btn while its provider slug is "icloud" (the old code
// resolved to the iCloud MAIL button and put the wrong control into
// "Authorizing…"), and the Microsoft Calendar card is #ext-native-mscal-btn, so
// its click never set any loading state at all.
function _extNativeBtnId(appId, provider) {
  const NATIVE_BTN_IDS = {
    caldav: "ext-native-icloudcal-btn",
    "microsoft-calendar": "ext-native-mscal-btn",
  };
  if (NATIVE_BTN_IDS[appId]) return NATIVE_BTN_IDS[appId];
  if (provider) return "ext-native-" + provider + "-btn";
  return "ext-native-" + appId + "-btn";
}

async function connectNativeApp(appId, provider) {
  // Native OAuth flow — calls window.YOY.oauth.connect() directly
  // appId: 'gmail', 'gcal', 'gdrive', 'outlook', 'imap', 'caldav', 'microsoft-calendar'
  // provider: optional sub-provider for IMAP ('icloud', 'yahoo', 'proton', 'zoho')
  const btnId = _extNativeBtnId(appId, provider);
  const btn = document.getElementById(btnId);
  if (btn) {
    btn.textContent = "Authorizing...";
    btn.disabled = true;
    btn.style.opacity = "0.6";
  }

  const serviceMap = {
    // [AME C582] caldav + microsoft-calendar were missing, so the label fell back
    // to the raw app id and the error toast read "caldav setup error: …".
    gmail: "gmail",
    gcal: "google-calendar",
    gdrive: "google-drive",
    outlook: "outlook",
    imap: "imap",
    caldav: "caldav",
    "microsoft-calendar": "microsoft-calendar",
  };
  const service = serviceMap[appId] || appId;
  const labelMap = {
    gmail: "Gmail",
    gcal: "Google Calendar",
    gdrive: "Google Drive",
    outlook: "Outlook",
    imap: provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : "IMAP",
    caldav: "Apple iCloud Calendar",
    "microsoft-calendar": "Microsoft Calendar",
  };
  const label = labelMap[appId] || appId;

  // IMAP — open the connect wizard (no OAuth needed)
  if (appId === "imap") {
    if (typeof openConnectWizard === "function") {
      openConnectWizard("email", provider || null);
    }
    if (btn) {
      btn.textContent = "Set Up";
      btn.disabled = false;
      btn.style.opacity = "1";
    }
    return;
  }

  // CalDAV / iCloud Calendar — no OAuth at all. The calendar wizard owns CalDAV
  // setup (server URL + app-specific password), so open it on the Apple step.
  // [AME C582] This card used to fall through to startMicrosoftOAuthFlow('caldav'),
  // i.e. clicking "Apple iCloud Calendar" launched a Microsoft sign-in.
  if (appId === "caldav") {
    if (typeof openConnectWizard === "function") {
      openConnectWizard("calendar");
      if (typeof renderCalendarWizardStep2 === "function") renderCalendarWizardStep2("apple-cal");
    }
    if (btn) {
      btn.textContent = "Connect";
      btn.disabled = false;
      btn.style.opacity = "1";
    }
    return;
  }

  // Gmail — the Google OAuth YOY can ship only grants identity scopes
  // (openid + userinfo.*): gmail.readonly is a Google RESTRICTED scope, so the
  // OAuth connector can never read mail. The email wizard is the working path
  // (IMAP + App Password primary; Google sign-in stays available inside it).
  if (appId === "gmail") {
    if (typeof openConnectWizard === "function") {
      openConnectWizard("gmail");
    }
    if (btn) {
      btn.textContent = "Connect";
      btn.disabled = false;
      btn.style.opacity = "1";
    }
    return;
  }

  // Google/Microsoft OAuth — check if window.YOY.oauth exists
  if (!window.YOY?.oauth?.connect) {
    showToast("OAuth not available in this build", "error");
    if (btn) {
      btn.textContent = "Connect";
      btn.disabled = false;
      btn.style.opacity = "1";
    }
    return;
  }

  // [AME C582] Whitelist: only real Microsoft services may reach the Microsoft
  // OAuth flow. The old `else` sent every unknown app id there.
  const MS_OAUTH_SERVICES = ["outlook", "microsoft", "microsoft-calendar", "onedrive", "microsoft-todo"];
  try {
    if (appId.startsWith("g")) {
      await startGoogleOAuthFlow(service);
    } else if (MS_OAUTH_SERVICES.includes(service)) {
      await startMicrosoftOAuthFlow(service);
    } else {
      showToast(label + " can't be connected from here yet.", "error");
    }
  } catch (e) {
    showToast(label + " setup error: " + (e.message || "unknown"), "error");
  } finally {
    // ALWAYS reset button — no matter what happened
    if (btn) {
      btn.textContent = "Connect";
      btn.disabled = false;
      btn.style.opacity = "1";
    }
    // Refresh connection states across tabs (Extensions list, Connect summary)
    try {
      renderConnectedList();
    } catch (e) {
      console.warn("[extensions-tab] connected-list refresh after connect failed (non-fatal):", e?.message || e);
    }
    try {
      if (typeof updateConnectSummary === "function") updateConnectSummary();
    } catch (e) {
      console.warn("[extensions-tab] connect-summary refresh after connect failed (non-fatal):", e?.message || e);
    }
  }
}

function loadExtensionsTab() {
  renderConnectedList();
  renderCategoryPills(_extActiveCategory);
  renderBrowseApps("", _extActiveCategory);
  renderSkillsIntoExtensions();
  hydrateMcpCatalog();
}

// [debt:ext242] Single owner for the "live connection" card shape: badge palette
// + 2-char initials. Four collectors hand-copied both, so a tweak in one
// silently desynced the other three.
function _connCard({ id, kind, name, desc, badge = "Connected", initialsFrom }) {
  return {
    id,
    kind,
    name,
    desc,
    badge,
    initials: String(initialsFrom ?? name ?? "").substring(0, 2).toUpperCase(),
    badgeColor: "#059669",
    badgeBg: "#dcfce7",
    badgeBorder: "#86efac",
  };
}

// [debt:ext242] One owner for the bounded-log scaffolding the four collectors
// used to repeat: a failed fetch is non-fatal, logged once, and yields [].
async function _collectSafely(label, fn) {
  try {
    return await fn();
  } catch (e) {
    console.warn("[renderer:extensions-tab:" + label + "]", e);
    return [];
  }
}

// [debt:ext242] Single-owner collectors — each connection source owns its
// fetch, filter, item shape and bounded log; renderConnectedList only
// orchestrates + renders. Mechanical extract, zero behaviour change.
function _collectChannelItems() {
  return _collectSafely("142", async () => {
    const statuses = (await window.YOY?.getAllChannelStatuses?.()) || {};
    return Object.entries(statuses)
      .filter(([, info]) => info.status === "connected")
      .map(([ch, info]) =>
        _connCard({
          id: ch,
          kind: "channel",
          name: ch.charAt(0).toUpperCase() + ch.slice(1),
          desc: info.connectionName || info.message || "Connected",
          initialsFrom: ch,
        }),
      );
  });
}

function _collectMcpItems() {
  return _collectSafely("162", async () => {
    const servers = (await window.YOY?.mcpListServers?.()) || [];
    return servers
      .filter((s) => s.status === "running" || s.status === "connected")
      .map((s) =>
        _connCard({
          name: s.config?.name || s.name || s.id || "MCP Server",
          desc: "MCP Server · " + (s.toolCount || (Array.isArray(s.tools) ? s.tools.length : "?")) + " tools",
          badge: "Running",
        }),
      );
  });
}

function _collectOauthItems() {
  return _collectSafely("oauth-status", async () => {
    const oauthStatusRaw = (await window.YOY?.oauth?.status?.()) || {};
    // IPC handler wraps the map as { success, connections } — unwrap both shapes
    const oauthStatus = oauthStatusRaw.connections || oauthStatusRaw;
    return Object.entries(oauthStatus)
      .filter(([, info]) => info?.connected)
      .map(([svc, info]) => {
        const expiryTxt = info.expiry ? new Date(info.expiry).toLocaleDateString() : "";
        return _connCard({
          id: svc,
          kind: "oauth",
          name: info.name || svc,
          desc: "Connected via OAuth" + (expiryTxt ? " · token refreshed " + expiryTxt : ""),
        });
      });
  });
}

function _collectConnectorFallbackItems(existingItems) {
  return _collectSafely("cfg-fallback", async () => {
    // Fallback — config connectors. Native OAuth flows also persist the
    // connection into config.connectors via the integration manager; the
    // oauth token store alone can miss them, so a connected Gmail/Calendar
    // would silently not appear. Merge any connected connector not already listed.
    const cfg = (await window.YOY?.getConfig?.()) || {};
    const connMap = cfg.connectors || {};
    const haveKey = new Set(existingItems.map((i) => String(i.id || "").toLowerCase()));
    return Object.entries(connMap)
      .filter(([, info]) => info && info.connected)
      .filter(([cid]) => {
        const key = cid.toLowerCase();
        const alias = key === "google-calendar" ? "gcal" : key === "google-drive" ? "gdrive" : key;
        return !haveKey.has(key) && !haveKey.has(alias);
      })
      .map(([cid, info]) =>
        _connCard({
          id: cid,
          kind: "oauth",
          name: info.email || info.name || cid.charAt(0).toUpperCase() + cid.slice(1),
          desc: "Connected" + (info.email ? " · " + info.email : ""),
          initialsFrom: info.name || cid,
        }),
      );
  });
}

async function renderConnectedList() {
  const anchor = document.getElementById("ext-connected-list");
  if (!anchor) return;
  const items = [];
  items.push(...(await _collectChannelItems()));
  items.push(...(await _collectMcpItems()));
  items.push(...(await _collectOauthItems()));
  items.push(...(await _collectConnectorFallbackItems(items)));

  // 3. Render
  if (items.length === 0) {
    anchor.innerHTML =
      '<div style="text-align:center;padding:20px;color:var(--text-muted);font-size:13px">No active connections yet. Connect an app or channel above.</div>';
  } else {
    anchor.innerHTML = items
      // [AME C582] every interpolation is escaped: __esc for HTML text context,
      // _extJsArg for the single-quoted inline onclick arguments.
      .map(
        (c) => `
            <div style="display:flex;align-items:center;gap:12px;padding:12px;border:1px solid ${c.badgeBorder};border-radius:10px;background:${c.badgeBg}">
              <div style="width:36px;height:36px;border-radius:8px;background:var(--primary);color:white;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex-shrink:0">${__esc(c.initials)}</div>
              <div style="flex:1;min-width:0">
                <div style="font-weight:600;font-size:14px">${__esc(c.name)}</div>
                <div style="font-size:12px;color:var(--text-muted);margin-top:2px">${__esc(c.desc)}</div>
              </div>
              <span style="font-size:11px;font-weight:700;padding:4px 12px;border-radius:999px;background:${c.badgeBg};color:${c.badgeColor};border:1px solid ${c.badgeBorder};white-space:nowrap">${__esc(c.badge)}</span>
              <button onclick="disconnectConnectedItem('${_extJsArg(c.kind)}','${_extJsArg(c.id)}','${_extJsArg(c.name)}')" title="Remove this connection" style="background:none;border:1px solid var(--border);border-radius:8px;padding:6px 10px;cursor:pointer;color:var(--text-muted);font-size:12px;flex-shrink:0" onmouseover="this.style.color='#dc2626';this.style.borderColor='#dc2626'" onmouseout="this.style.color='var(--text-muted)';this.style.borderColor='var(--border)'">Remove</button>
            </div>`,
      )
      .join("");
  }
}

async function disconnectConnectedItem(kind, id, name) {
  if (
    !confirm("Remove " + name + " connection?\n\nYOY will no longer be able to access it. You can reconnect anytime.")
  )
    return;
  try {
    if (kind === "oauth") {
      const r = await window.YOY?.oauth?.disconnect?.(id);
      if (r && r.success === false) {
        showToast("Remove failed: " + (r.error || "unknown"), "error");
        return;
      }
    } else {
      showToast("Use the " + name + " card above to disconnect this channel.", "info");
      return;
    }
    showToast(name + " removed", "success");
    try {
      renderConnectedList();
    } catch (e) {
      console.warn("[extensions-tab] connected-list refresh after remove failed (non-fatal):", e?.message || e);
    }
    try {
      if (typeof updateConnectSummary === "function") updateConnectSummary();
    } catch (e) {
      console.warn("[extensions-tab] connect-summary refresh after remove failed (non-fatal):", e?.message || e);
    }
  } catch (e) {
    showToast("Remove failed: " + (e.message || "unknown"), "error");
  }
}

function renderSkillsIntoExtensions() {
  // Init MCP event listeners ONCE (not on every render)
  if (typeof _initMcpEventListeners === "function") {
    _initMcpEventListeners();
  }
  if (typeof unifiedRenderList === "function") {
    unifiedRenderList();
  }
}

// Hydrate from main-process catalog (adds setup type + install config for one-click)
async function hydrateMcpCatalog() {
  try {
    const res = await window.YOY?.mcpCatalog?.();
    if (res?.success && Array.isArray(res.catalog) && res.catalog.length > 0) {
      MCP_REGISTRY_APPS = res.catalog;
      renderCategoryPills(_extActiveCategory);
      const searchBox = document.getElementById("ext-search");
      const q = searchBox ? searchBox.value.toLowerCase().trim() : "";
      renderBrowseApps(q, _extActiveCategory);
    }
  } catch (e) {
    console.warn("[extensions-tab] mcp catalog hydration failed — fallback list stays (non-fatal):", e?.message || e);
  }
}

function _substituteKeyDeep(value, key) {
  for (const k of Object.keys(value)) {
    if (typeof value[k] === "string") value[k] = value[k].replace(/__KEY__/g, key);
    else if (value[k] && typeof value[k] === "object") _substituteKeyDeep(value[k], key);
  }
  return value;
}

// [debt:ext443] One-click install owner: prompt (key apps) -> add -> auto-start.
// true = caller stops here (connected or cancelled); false = fall through to docs.
async function _mcpOneClickInstall(app, appName) {
  let config = app.install;
  if (app.setup === "key") {
    const key = prompt(app.name + " — " + (app.keyHint || "Enter your API key:"));
    if (!key) {
      skillShowToast(appName + " setup cancelled", "info");
      return true;
    }
    config = _substituteKeyDeep(JSON.parse(JSON.stringify(app.install)), key);
  }
  try {
    skillShowToast("Connecting " + appName + "…", "info");
    const addRes = await window.YOY?.mcpAddServer?.({ id: app.id, name: app.name, ...config });
    if (addRes && addRes.success !== false) {
      try {
        await window.YOY?.mcpStartServer?.(app.id);
      } catch (e) {
        console.warn("[extensions-tab] " + (appName || app.id) + " auto-start after add failed (non-fatal):", e?.message || e);
      }
      skillShowToast("✅ " + appName + " connected", "success");
      renderConnectedList();
      return true;
    }
    if (addRes?.error) skillShowToast("Connect failed: " + addRes.error, "error");
  } catch (e) {
    // non-fatal: surfaced to the user via error toast — docs fallback continues below
    skillShowToast("Connect failed: " + e.message, "error");
  }
  return false;
}

async function _mcpAlreadyConfigured(appId, appName) {
  try {
    const servers = (await window.YOY?.mcpListServers?.()) || [];
    const existing = servers.find((s) => (s.id || s.name || "").toLowerCase().includes(appId.toLowerCase()));
    if (existing) {
      skillShowToast(appName + " is already configured", "info");
      return true;
    }
  } catch (e) {
    console.warn("[extensions-tab] mcpListServers already-configured check failed — proceeding with setup (non-fatal):", e?.message || e);
  }
  return false;
}

// [debt:ext443] Orchestrator only — pick the app, delegate, then the docs fallback.
async function connectMcpApp(appId, appName) {
  const app = MCP_REGISTRY_APPS.find((a) => a.id === appId);
  if (!app) return;
  if (await _mcpAlreadyConfigured(appId, appName)) return;
  if (app.install && (await _mcpOneClickInstall(app, appName))) return;
  // ── Docs fallback (oauth / manual / no install config) ──
  skillShowToast("Opening " + appName + " docs...", "info");
  if (window.YOY?.openExternal) window.YOY.openExternal(app.docs);
  const form = document.getElementById("ext-custom-form");
  if (form && form.style.display === "none") toggleCustomMcpForm();
  const nameInput = document.getElementById("ext-custom-name");
  if (nameInput) nameInput.value = appName + " (MCP)";
}

// ── Setup-type badge (tells user what connection requires BEFORE clicking) ──
function _setupBadge(setup, hasInstall) {
  if (setup === "oauth")
    return '<span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:600;background:#dbeafe;color:#1d4ed8;white-space:nowrap">OAuth</span>';
  if (setup === "key")
    return '<span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:600;background:#fef3c7;color:#b45309;white-space:nowrap">API Key</span>';
  if (setup === "instant")
    return '<span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:600;background:#dcfce7;color:#15803d;white-space:nowrap">No Key</span>';
  if (setup === "manual")
    return '<span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:600;background:#e5e7eb;color:#4b5563;white-space:nowrap">Manual</span>';
  return hasInstall
    ? '<span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:600;background:#dcfce7;color:#15803d;white-space:nowrap">One-click</span>'
    : "";
}

let _extShown = 30; // pagination — rows rendered per "page"
function renderBrowseApps(filter, category) {
  const list = document.getElementById("ext-browse-list");
  if (!list) return;
  const q = (filter || "").toLowerCase();
  const cat = category || "all";
  const apps = MCP_REGISTRY_APPS.filter(
    (a) =>
      (cat === "all" || (a.ucat || a.cat) === cat) &&
      (!q ||
        a.name.toLowerCase().includes(q) ||
        (a.ucat || a.cat).toLowerCase().includes(q) ||
        a.desc.toLowerCase().includes(q)),
  );
  // Header count — ALWAYS visible (was only shown when a category was selected)
  const header = document.getElementById("ext-available-header");
  if (header)
    header.textContent =
      "Available Apps" +
      (apps.length !== MCP_REGISTRY_APPS.length
        ? ` (${apps.length} of ${MCP_REGISTRY_APPS.length})`
        : ` (${apps.length})`);
  // Pagination — render first N, "Show more" appends
  const shown = apps.slice(0, _extShown);
  list.innerHTML = shown
    .map(
      (a) => `
          <div class="ext-app-row" style="display:flex;align-items:center;gap:12px;padding:9px 12px;border:1px solid var(--border);border-radius:8px;background:var(--surface);transition:border-color 0.15s"
               onmouseover="this.style.borderColor='var(--primary)'" onmouseout="this.style.borderColor='var(--border)'">
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span style="font-weight:600;font-size:13px">${a.name}</span>
                <span title="${a.apiConnector ? "API-key connector" : "MCP server"}" style="padding:1px 7px;border-radius:999px;font-size:9.5px;font-weight:600;letter-spacing:.02em;border:1px solid ${a.apiConnector ? "var(--primary)" : "var(--border)"};color:${a.apiConnector ? "var(--primary)" : "var(--text-muted)"}">${a.apiConnector ? "🔌 API" : "🔗 MCP"}</span>
                ${_setupBadge(a.setup, !!a.install)}
              </div>
              <div style="font-size:11px;color:var(--text-muted);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${a.desc}</div>
            </div>
            <div style="display:flex;gap:4px;flex-shrink:0">
              <a href="${a.docs}" target="_blank" style="padding:4px 10px;border:1px solid var(--border);border-radius:6px;font-size:11px;color:var(--text-muted);text-decoration:none">Docs</a>
              <button onclick="connectMcpApp('${a.id}','${a.name}')" style="padding:5px 16px;border:1px solid var(--primary);border-radius:7px;background:var(--primary);color:white;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap">Connect</button>
            </div>
          </div>
        `,
    )
    .join("");
  if (apps.length === 0) {
    list.innerHTML =
      '<div style="text-align:center;padding:24px;color:var(--text-muted);font-size:13px">No apps match your search.</div>';
    return;
  }
  if (apps.length > _extShown) {
    list.innerHTML += `<button onclick="extShowMore()" style="display:block;width:100%;margin-top:4px;padding:9px;border:1px dashed var(--border);border-radius:8px;background:none;color:var(--text-muted);font-size:12px;cursor:pointer">Show more — ${apps.length - _extShown} remaining</button>`;
  }
}

function extShowMore() {
  _extShown += 30;
  renderBrowseApps(getExtQuery(), _extActiveCategory);
}
function getExtQuery() {
  const searchBox = document.getElementById("ext-search");
  return searchBox ? searchBox.value.toLowerCase().trim() : "";
}
function clearExtSearch() {
  const searchBox = document.getElementById("ext-search");
  const clearBtn = document.getElementById("ext-search-clear");
  if (searchBox) {
    searchBox.value = "";
    searchBox.focus();
  }
  if (clearBtn) clearBtn.style.display = "none";
  _extShown = 30;
  renderBrowseApps("", _extActiveCategory);
}

function filterBrowseApps(q) {
  renderBrowseApps(q, _extActiveCategory);
}

function toggleCustomMcpForm() {
  const form = document.getElementById("ext-custom-form");
  const toggle = document.getElementById("ext-custom-toggle");
  if (!form) return;
  if (form.style.display === "none") {
    form.style.display = "block";
    if (toggle) {
      toggle.textContent = "Close";
    }
  } else {
    form.style.display = "none";
    if (toggle) {
      toggle.textContent = "Add";
    }
  }
}

async function addCustomMcpServer() {
  const name = document.getElementById("ext-custom-name")?.value?.trim();
  const url = document.getElementById("ext-custom-url")?.value?.trim();
  const transport = document.getElementById("ext-custom-transport")?.value;
  if (!name || !url) {
    alert("Please enter both a name and server URL.");
    return;
  }
  try {
    if (window.YOY?.mcpAddServer) {
      const result = await window.YOY.mcpAddServer({ name, url, transport, enabled: true });
      if (result?.success) {
        alert(`"${name}" added. It will start on next YOY restart.`);
        toggleCustomMcpForm();
        document.getElementById("ext-custom-name").value = "";
        document.getElementById("ext-custom-url").value = "";
      } else {
        alert(result?.error || "Failed to add server. Check the URL and try again.");
      }
    } else {
      alert(`"${name}" requires a YOY restart to activate. Please restart YOY after adding.`);
      toggleCustomMcpForm();
    }
  } catch (e) {
    // non-fatal: surfaced to the user via alert
    alert("Error: " + (e.message || "Unknown error"));
  }
}
