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
    if (_isAccountSectionItem(a)) return; // [browse-scope] account cards own these
    const c = (a.ucat || a.cat) && (a.ucat || a.cat).trim() ? a.ucat || a.cat : "Other";
    counts[c] = (counts[c] || 0) + 1;
  });
  // [connected-list-scope] Email / Calendar have their own cards above — keep
  // them out of the apps browse filter so the list is not confused/duplicated.
  const cats = Object.keys(counts).filter((c) => c !== "Email & Calendar");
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
      // [browse-scope] All = sum of the filtered per-category counts (email/calendar/drive excluded)
      const count = cat === "all" ? Object.values(counts).reduce((s, n) => s + n, 0) : counts[cat] || 0;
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

  // Google Calendar — Google sign-in (OAuth) only grants identity scopes
  // (openid + userinfo.*) by default: it can NEVER read calendar events unless
  // Google verification + YOY_GOOGLE_EXTENDED_SCOPES=1 are in place. The
  // working no-OAuth path is the calendar's secret iCal address (read-only).
  if (appId === "gcal" || appId === "google-calendar") {
    if (typeof openCalendarIcsModal === "function") await openCalendarIcsModal();
    return;
  }

  // Google Drive — no verified OAuth path ships in this build: the default
  // drive.file scope only sees files the app itself created, so it cannot
  // list or search the user's Drive. Say so instead of a sign-in that
  // cannot deliver what the card promises.
  if (appId === "gdrive" || appId === "google-drive") {
    showToast("Google Drive needs Google OAuth verification — not available in this build yet.", "error");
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
      await refreshNativeConnectorStates();
    } catch (e) {
      console.warn("[extensions-tab] native state refresh after connect failed (non-fatal):", e?.message || e);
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
  refreshNativeConnectorStates();
  // accounts-first redesign: glance chips + Email / Calendar rows + segment state.
  // Direct calls, no try/catch: the r32 call-resolution guard parses this body and
  // requires every callee to be a top-level declaration. extRefreshAccounts has its
  // own per-section try/catch, so a failure there stays non-fatal.
  extRefreshAccounts();
  extSwitchSeg(_extSeg);
  extFilterView(_extView);
}

// ── Google Calendar: secret iCal link dialog — no OAuth ───────────────────
// Google OAuth as shipped only grants identity scopes — name + email only — so a
// "Connect Google Calendar" sign-in cannot read events. The honest path is
// the calendar's secret iCal address: read-only, no OAuth, works today.
function _closeIcsCalendarModal() {
  const el = document.getElementById("ics-cal-modal");
  if (!el) return;
  if (typeof el.remove === "function") el.remove();
  else if (el.parentNode && typeof el.parentNode.removeChild === "function") el.parentNode.removeChild(el);
}

async function openCalendarIcsModal() {
  _closeIcsCalendarModal();
  let cur = "";
  try {
    const r = await window.YOY?.calendarGetIcsUrl?.();
    cur = (r && r.icsUrl) || "";
  } catch (e) {
    console.warn("[extensions-tab] calendar-get-ics-url:", e?.message || e);
  }
  const wrap = document.createElement("div");
  wrap.id = "ics-cal-modal";
  wrap.style.cssText =
    "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:100001;display:flex;align-items:center;justify-content:center;padding:20px;";
  wrap.innerHTML = `
    <div style="background:var(--surface,#fff);border-radius:14px;padding:20px;max-width:520px;width:100%;box-shadow:0 20px 50px rgba(0,0,0,.3)">
      <div style="font-size:16px;font-weight:700;margin-bottom:6px">Google Calendar — iCal link</div>
      <div style="font-size:12px;color:var(--text-muted);line-height:1.6;margin-bottom:10px">
        Google sign-in cannot read calendar events. Paste your <b>Secret address in iCal format</b>:
        Google Calendar → Settings → your calendar → <i>Secret address in iCal format</i> (read-only).
        This works without OAuth.
        <br><b>No &ldquo;Secret address&rdquo; on that page?</b> Your Google Workspace admin must set
        Admin console → Apps → Google Workspace → Calendar → Sharing settings →
        <i>External sharing options for primary calendars</i> → <i>Share all information, but outsiders cannot change calendars</i>.
      </div>
      <input id="ics-cal-input" type="url" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"
        style="width:100%;padding:10px;border:1px solid var(--border);border-radius:8px;font-size:13px;box-sizing:border-box"
        value="${__esc(cur)}" />
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
        ${cur ? '<button id="ics-cal-remove" style="padding:8px 14px;border:1px solid #fee2e2;background:#fef2f2;color:#991b1b;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer">Remove</button>' : ""}
        <button id="ics-cal-cancel" style="padding:8px 14px;border:1px solid var(--border);background:var(--surface,#fff);border-radius:8px;font-size:12px;cursor:pointer">Cancel</button>
        <button id="ics-cal-save" style="padding:8px 16px;border:none;background:var(--primary,#2563eb);color:#fff;border-radius:8px;font-size:12px;font-weight:700;cursor:pointer">Save</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const save = async (url) => {
    try {
      const res = await window.YOY.calendarSetIcsUrl(url);
      if (res && res.success) {
        showToast(url ? "Google Calendar connected via iCal link" : "Calendar iCal link removed", "success");
        _closeIcsCalendarModal();
        await renderConnectedList();
        await refreshNativeConnectorStates();
        // [ext-refresh-fix] the accounts-first Calendar card reads
        // cfg.calendar.icsUrl — repaint it now instead of waiting for a reopen.
        if (typeof extRefreshAccounts === "function") await extRefreshAccounts();
      } else {
        showToast((res && res.error) || "Could not save the iCal link", "error");
      }
    } catch (e) {
      showToast("Error: " + (e.message || "unknown"), "error");
    }
  };
  document.getElementById("ics-cal-save").addEventListener("click", () => save(document.getElementById("ics-cal-input").value.trim()));
  document.getElementById("ics-cal-cancel").addEventListener("click", _closeIcsCalendarModal);
  const rm = document.getElementById("ics-cal-remove");
  if (rm) rm.addEventListener("click", () => save(""));
  document.getElementById("ics-cal-input").focus();
}

// Buttons in the native-connector list were static "Connect" forever, even
// when already connected. Reflect real state (config connectors / oauth
// status / calendar icsUrl) so the page never contradicts the Connected list.
async function refreshNativeConnectorStates() {
  try {
    let cfg = {};
    try {
      cfg = (await window.YOY?.getConfig?.()) || {};
    } catch (e) {
      console.warn("[extensions-tab] native state: getConfig failed:", e?.message || e);
    }
    let oauth = {};
    try {
      const raw = (await window.YOY?.oauth?.status?.()) || {};
      oauth = raw.connections || raw;
    } catch (e) {
      console.warn("[extensions-tab] native state: oauth status failed:", e?.message || e);
    }
    const conns = cfg.connectors || {};
    const mark = (id, ok) => {
      const b = document.getElementById(id);
      if (!b || !ok) return;
      b.textContent = "Connected ✓";
      b.style.background = "var(--surface,#fff)";
      b.style.color = "#065f46";
      b.style.borderColor = "#86efac";
    };
    if (conns.gmail?.connected || conns.email?.connected || cfg.email?.connected) mark("ext-native-gmail-btn", true);
    if (cfg.calendar?.icsUrl || conns["google-calendar"]?.connected || oauth["google-calendar"]?.connected) {
      mark("ext-native-gcal-btn", true);
    }
    if (conns["google-drive"]?.connected || oauth["google-drive"]?.connected) mark("ext-native-gdrive-btn", true);
  } catch (e) {
    console.warn("[extensions-tab] native state refresh failed (non-fatal):", e?.message || e);
  }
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
    // [skills-dup-fix] an installed SKILL is also registered as an MCP server —
    // it already has its own card + toggle in the Skills segment, so it must
    // not be listed again in the connected apps list.
    let skillIds = new Set();
    try {
      const skills = (await window.YOY?.pluginGetAll?.()) || [];
      skillIds = new Set(
        (Array.isArray(skills) ? skills : []).map((k) => String((k && k.id) || "").toLowerCase()),
      );
    } catch (e) {
      console.warn("[extensions-tab] skill id set failed (non-fatal):", e?.message || e);
    }
    return servers
      .filter((s) => s.status === "running" || s.status === "connected")
      .filter((s) => !skillIds.has(String(s.id || s.config?.name || s.name || "").toLowerCase()))
      .map((s) =>
        _connCard({
          // [remove-fix] id + kind were missing → disconnectConnectedItem got
          // undefined and fell through to a toast that did nothing.
          id: s.id || s.name || s.config?.name || "",
          kind: "mcp",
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
        // [email-disconnect-fix r126] the same mailbox can be keyed "gmail" (oauth store)
        // and "email" (wizard connector) — alias them so the connected list shows one card.
        const alias = key === "google-calendar" ? "gcal" : key === "google-drive" ? "gdrive" : key === "email" ? "gmail" : key;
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

// [connected-list-scope] Email / Calendar / Cloud Drive live in the accounts
// section at the top, and channels (Telegram etc.) live in AnyWhere — the
// Add & Connect list is apps & connectors only (no duplicates).
const _ACCOUNT_SECTION_IDS = new Set([
  "email", "gmail", "gmail-legacy", "outlook", "microsoft", "imap",
  "google-calendar", "gcal", "calendar",
  "google-drive", "gdrive", "onedrive", "dropbox", "icloud-drive",
  // [browse-scope] MCP-registry ids for the same email/calendar/drive apps
  "ms365", "gdrive-mcp",
]);
function _isAccountSectionItem(it) {
  return _ACCOUNT_SECTION_IDS.has(String((it && it.id) || "").toLowerCase());
}

async function renderConnectedList() {
  const anchor = document.getElementById("ext-connected-list");
  if (!anchor) return;
  const items = [];
  items.push(...(await _collectMcpItems()).filter((c) => !_isAccountSectionItem(c)));
  items.push(...(await _collectOauthItems()).filter((c) => !_isAccountSectionItem(c)));
  items.push(...(await _collectConnectorFallbackItems(items)).filter((c) => !_isAccountSectionItem(c)));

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
      // [email-disconnect-fix r126] oauth.disconnect only deletes the token file and
      // always answers {success:true}. A mailbox connected via the email wizard
      // (IMAP + App Password) lives in cfg.connectors.email and in the email account
      // manager — without clearing those the card stayed "Connected" and Remove looked
      // like it did nothing. Clear every layer here (best-effort, never throws).
      if (["email", "gmail", "outlook", "microsoft", "imap"].includes(String(id || "").toLowerCase())) {
        try {
          const cfg = (await window.YOY.getConfig()) || {};
          const _ce = (cfg.connectors && cfg.connectors.email) || {};
          const _prov = _ce.provider || id || "gmail";
          const _email = String(_ce.email || "").toLowerCase();
          if (cfg.connectors) cfg.connectors.email = {};
          if (cfg.emailMemory) {
            delete cfg.emailMemory.oauthAccessToken;
            delete cfg.emailMemory.oauthRefreshToken;
            delete cfg.emailMemory.oauthEmail;
            delete cfg.emailMemory.oauthExpiry;
          }
          await window.YOY.saveConfig(cfg);
          await window.YOY?.invoke?.("integration-disconnect", _prov);
          const _list = (await window.YOY?.emailAccountsList?.(true)) || {};
          for (const a of Array.isArray(_list.accounts) ? _list.accounts : []) {
            if (!a || !a.id) continue;
            if (_email && String(a.email || "").toLowerCase() !== _email) continue;
            await window.YOY?.emailAccountsRemove?.(a.id);
          }
        } catch (e) {
          console.warn("[extensions-tab] email teardown non-fatal:", e?.message || e);
        }
      }
    } else if (kind === "mcp") {
      // [remove-fix] connected MCP servers never reached any remove IPC here —
      // the Remove button popped a toast and did nothing. Remove it for real.
      const r = window.YOY?.mcpRemoveServer ? await window.YOY.mcpRemoveServer(id).catch(() => null) : null;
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
  // [browse-scope] Email / Calendar / Drive live in the account cards above —
  // never list them again in Available Apps (avoids confusion/duplicates).
  const apps = MCP_REGISTRY_APPS.filter(
    (a) =>
      !_isAccountSectionItem(a) &&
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

// [extensions-accounts.js] Bridges — the implementation lives in
// src/renderer/js/extensions-accounts.js (keeps this file under the r32 40k red line).
// The r32 guard resolves every callee in loadExtensionsTab() to a top-level
// declaration in THIS file, so the three entry points stay declared here.
let _extSeg = "apps";
let _extView = "all";

function extRefreshAccounts() {
  return typeof extAccountsRefresh === "function" ? extAccountsRefresh() : undefined;
}
function extSwitchSeg(which) {
  _extSeg = which === "skills" ? "skills" : "apps";
  return typeof extAccountsSwitchSeg === "function" ? extAccountsSwitchSeg(_extSeg) : undefined;
}
function extFilterView(view) {
  _extView = view;
  return typeof extAccountsFilterView === "function" ? extAccountsFilterView(_extView) : undefined;
}
