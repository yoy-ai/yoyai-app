/**
 * team-panel.js — [T2-BS renderer] the Team panel: what is each support agent doing?
 * ─────────────────────────────────────────────────────────────────────────────
 * Data + IPC already exist (#3324 support-agents-view, #3328 list-support-agents).
 * This module is the missing third piece: the UI. Read-only by design — it never
 * writes a task, never mints a lease, never starts a worker.
 *
 * Mount: self-mounting on DOMContentLoaded into #content-team (created by the
 * index.html tab edit). If that node is missing the panel degrades to a bounded
 * trail line and NEVER throws into the sidebar (req 6).
 *
 * Polling (req 5): every 5s ONLY while the tab content is active AND the document
 * is visible; both edges disarm the timer so a hidden tab makes zero IPC calls.
 *
 * Bounded log convention (same as _i18nTrail / _ddTrail): per-site dedupe, cap 6,
 * identity only — never err.message, which can carry user paths.
 */
(function () {
  "use strict";

  var CONTENT_ID = "content-team";
  var POLL_MS = 5000;

  var state = { data: null, expanded: {}, pollTimer: null, mounted: false };

  // ── bounded degraded-trail (identity only, cap 6) ──────────────────────────
  var _trail = (function () {
    var CAP = 6;
    var seen = Object.create(null);
    var count = 0;
    return {
      warn: function (site) {
        if (seen[site] || count >= CAP) return;
        seen[site] = true;
        count++;
        // Capability check, not exception control flow — nothing to swallow.
        if (typeof console !== "undefined" && typeof console.debug === "function") {
          console.debug("[team-panel] degraded:", site);
        }
      },
    };
  })();

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function t(key, fallback) {
    try {
      return (typeof window.t === "function" && window.t(key, fallback)) || fallback;
    } catch (_) {
      return fallback;
    }
  }

  function fmtElapsed(fromIso) {
    var ms = Date.now() - new Date(fromIso).getTime();
    if (!isFinite(ms) || ms < 0) return "";
    var s = Math.floor(ms / 1000);
    if (s < 60) return s + "s";
    var m = Math.floor(s / 60);
    if (m < 60) return m + "m";
    return Math.floor(m / 60) + "h";
  }

  function fmtTime(iso) {
    try {
      var d = new Date(iso);
      return isNaN(d.getTime()) ? "" : d.toLocaleTimeString();
    } catch (_) {
      return "";
    }
  }

  // ── data access (single owner for the IPC call) ─────────────────────────────
  // Failure mapping (honest, never blank): a broken bridge is NOT "no agents" —
  // it returns the same shape main uses for failures ({agents:[], error}) so the
  // panel says "unavailable", while a clean empty registry stays 未有支援 agent.
  function _bridgeFail(reason) {
    return {
      agents: [],
      counts: { total: 0, working: 0, idle: 0, unknown: 0, openTasks: 0 },
      registry: null,
      error: reason,
    };
  }

  function fetchTeam() {
    if (!(window.YOY && typeof window.YOY.invoke === "function")) {
      _trail.warn("no-bridge");
      return Promise.resolve(_bridgeFail("no-bridge")); // never a throw
    }
    try {
      return Promise.resolve(window.YOY.invoke("list-support-agents")).catch(function () {
        _trail.warn("invoke-rejected");
        return _bridgeFail("invoke-rejected");
      });
    } catch (_) {
      _trail.warn("invoke-threw");
      return Promise.resolve(_bridgeFail("invoke-threw"));
    }
  }

  // ── render helpers ─────────────────────────────────────────────────────────
  function whatDoing(agent) {
    var st = agent && agent.state;
    if (st === "working" && agent.openTasks && agent.openTasks.length) {
      var t0 = agent.openTasks[0];
      return t0.objective || t0.key || t("team_task", "task");
    }
    if (st === "working") return t("team_task", "task");
    // stuck = the queue has work and nobody claimed it. Say that, with the count, instead of implying work
    // is happening: on 2026-11-17 nineteen tasks sat unclaimed for hours behind green dots.
    if (st === "stuck") {
      var n = (agent.openTasks && agent.openTasks.length) || 0;
      var stale = agent.staleOpenTasks || 0;
      return t("team_stuck", "queued, not started") + " (" + n + (stale ? ", " + stale + " stale" : "") + ")";
    }
    if (st === "idle") return t("team_idle", "idle");
    if (st === "remote") return t("team_remote", "on another host");
    return (agent && agent.reason) || t("team_unknown", "unknown");
  }

  function elapsedOf(agent) {
    if (!agent) return "";
    if (agent.state === "working" && agent.openTasks && agent.openTasks.length) {
      return fmtElapsed(agent.openTasks[0].claimedAt || agent.openTasks[0].created);
    }
    if (agent.state === "stuck" && agent.openTasks && agent.openTasks.length) {
      // For a stuck worker the useful age is how long the OLDEST task has been waiting, not the last result.
      return fmtElapsed(agent.openTasks[0].created);
    }
    if (agent.lastResult && agent.lastResult.at) return fmtElapsed(agent.lastResult.at);
    return "";
  }

  function summaryLine(data) {
    var c = (data && data.counts) || {};
    var n = c.working || 0;
    return "🤝 " + n + " " + t("team_working_unit", "working now");
  }

  function rowHtml(agent) {
    var id = esc(agent && agent.id);
    var el = elapsedOf(agent);
    var head =
      '<div class="tp-row" data-tp-id="' +
      id +
      '">' +
      '<span class="tp-dot tp-' +
      esc(agent.state) +
      '"></span>' +
      '<span class="tp-id">' +
      id +
      "</span>" +
      '<span class="tp-doing">' +
      esc(whatDoing(agent)) +
      "</span>" +
      (el ? '<span class="tp-elapsed">' + esc(el) + "</span>" : "") +
      "</div>";
    if (!state.expanded[agent.id]) return head;
    var open = agent.openTasks || [];
    var leases = open.length
      ? open
          .map(function (tk) {
            return (
              "<div>• " + esc(tk.key) + (tk.readOnly ? " <em>(" + t("team_ro", "read-only") + ")</em>" : "") + "</div>"
            );
          })
          .join("")
      : "<div>" + esc(t("team_no_leases", "no open leases")) + "</div>";
    var lr = agent.lastResult;
    var lrHtml = lr
      ? '<div class="tp-kv"><span>' +
        esc(t("team_last_result", "Last result")) +
        ":</span> " +
        esc(lr.summary || lr.state) +
        (lr.at
          ? ' <span class="tp-elapsed">(' + esc(fmtElapsed(lr.at)) + " " + esc(t("team_ago", "ago")) + ")</span>"
          : "") +
        "</div>"
      : '<div class="tp-kv">' + esc(t("team_no_result", "No result yet")) + "</div>";
    var started = open.length ? fmtTime(open[0].claimedAt || open[0].created) : "";
    return (
      head +
      '<div class="tp-detail">' +
      (started
        ? '<div class="tp-kv"><span>' + esc(t("team_started", "Started")) + ":</span> " + esc(started) + "</div>"
        : "") +
      '<div class="tp-kv"><span>' +
      esc(t("team_leases", "Leased")) +
      ":</span> " +
      leases +
      "</div>" +
      lrHtml +
      "</div>"
    );
  }

  // ── invite path (A2 settings:team-invite-path) ───────────────────────────────
  // One affordance: a button that opens a prefilled mailto via the SAME
  // openExternal bridge account modules use (never window.location, never a
  // raw href navigation inside the app shell). Read-only: the only write is
  // the user's own mail client.
  var INVITE_MAILTO =
    "mailto:hello@yoyai.io?subject=" +
    encodeURIComponent("YOY team invite") +
    "&body=" +
    encodeURIComponent("I'd like to add a teammate to my YOY workspace.");

  function inviteBarHtml() {
    return (
      '<div class="tp-invitebar"><button type="button" class="tp-invite" data-tp-action="invite">' +
      esc(t("team_invite", "Invite a teammate")) +
      "</button></div>"
    );
  }

  function onInviteClick(ev) {
    try {
      var btn = ev.target && ev.target.closest ? ev.target.closest(".tp-invite") : null;
      if (!btn) return;
      if (window.YOY && typeof window.YOY.openExternal === "function") {
        window.YOY.openExternal(INVITE_MAILTO);
      } else {
        _trail.warn("invite-no-bridge");
      }
    } catch (_) {
      _trail.warn("invite");
    }
  }

  function render() {
    var root = document.getElementById(CONTENT_ID);
    if (!root) {
      _trail.warn("no-root");
      return;
    }
    var html = inviteBarHtml();
    var data = state.data;
    if (!data) {
      html += '<div class="tp-empty">' + esc(t("team_empty", "未有支援 agent")) + "</div>";
    } else if (data.error && !(data.agents && data.agents.length)) {
      html += '<div class="tp-empty">' + esc(t("team_error", "Team status unavailable")) + "</div>";
    } else if (!data.agents || !data.agents.length) {
      html += '<div class="tp-empty">' + esc(t("team_empty", "未有支援 agent")) + "</div>";
    } else {
      html += '<div class="tp-summary">' + esc(summaryLine(data)) + "</div>";
      for (var i = 0; i < data.agents.length; i++) html += rowHtml(data.agents[i]);
    }
    try {
      root.innerHTML = html;
    } catch (_) {
      _trail.warn("render");
      return;
    }
    // re-apply i18n to freshly injected nodes (same hook account/notice modules use)
    try {
      if (typeof window.__i18nApply === "function") window.__i18nApply(window.getUiLanguage && window.getUiLanguage());
    } catch (_) {
      _trail.warn("i18n-reapply");
    }
  }

  function refresh() {
    return fetchTeam().then(function (data) {
      state.data = data;
      render();
    });
  }

  // ── polling: armed only while tab active AND document visible (req 5) ──────
  function tabActive() {
    var root = document.getElementById(CONTENT_ID);
    return !!(root && root.classList && root.classList.contains("active"));
  }

  function visible() {
    try {
      return document.visibilityState === "visible";
    } catch (_) {
      return true;
    }
  }

  function disarm() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function arm() {
    if (state.pollTimer || !tabActive() || !visible()) return;
    state.pollTimer = setInterval(function () {
      if (!tabActive() || !visible()) {
        disarm(); // hidden → zero IPC until visible again
        return;
      }
      refresh();
    }, POLL_MS);
  }

  // ── mount ──────────────────────────────────────────────────────────────────
  function injectStyles() {
    if (document.getElementById("team-panel-styles")) return;
    var st = document.createElement("style");
    st.id = "team-panel-styles";
    st.textContent =
      "#content-team{padding:12px;font-size:12.5px}" +
      ".tp-invitebar{margin:0 0 10px}" +
      ".tp-invite{font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid var(--border,#8884);background:transparent;color:inherit;cursor:pointer}" +
      ".tp-invite:hover{background:rgba(128,128,128,.12)}" +
      ".tp-summary{font-weight:700;margin:0 0 10px}" +
      ".tp-row{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer}" +
      ".tp-row:hover{background:rgba(128,128,128,.12)}" +
      ".tp-dot{width:8px;height:8px;border-radius:50%;flex:none}" +
      ".tp-working{background:#2ecc71}.tp-idle{background:#95a5a6}.tp-remote{background:#3498db}.tp-unknown{background:#e67e22}" +
      // Red on purpose: a queued-but-unclaimed worker is a dispatch failure, not a neutral state.
      ".tp-stuck{background:#e74c3c}" +
      ".tp-id{font-weight:600;flex:none;max-width:34%;overflow:hidden;text-overflow:ellipsis}" +
      ".tp-doing{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".tp-elapsed{color:var(--text-muted,#888);flex:none}" +
      ".tp-detail{margin:2px 0 8px 22px;padding:6px 10px;border-left:2px solid rgba(128,128,128,.3);font-size:11.5px;color:var(--text-muted,#888)}" +
      ".tp-kv{margin:2px 0}" +
      ".tp-empty{color:var(--text-muted,#888);padding:16px 4px}";
    document.head.appendChild(st);
  }

  function mount() {
    if (state.mounted) return;
    var root = document.getElementById(CONTENT_ID);
    if (!root) {
      _trail.warn("no-root");
      return; // never throw into the sidebar
    }
    state.mounted = true;
    try {
      injectStyles();
    } catch (_) {
      _trail.warn("styles");
    }
    // arm/disarm on tab activation: showTab only flips the .active class on this
    // node, so a class observer is the single edge — zero coupling to ui-utilities.
    try {
      new MutationObserver(function () {
        if (tabActive() && visible()) arm();
        else disarm();
      }).observe(root, { attributes: true, attributeFilter: ["class"] });
    } catch (_) {
      _trail.warn("observer");
    }
    root.addEventListener("click", onInviteClick);
    root.addEventListener("click", function (ev) {
      try {
        var row = ev.target && ev.target.closest ? ev.target.closest(".tp-row") : null;
        if (!row) return;
        var id = row.getAttribute("data-tp-id");
        if (id == null) return;
        state.expanded[id] = !state.expanded[id];
        render();
      } catch (_) {
        _trail.warn("toggle");
      }
    });
    document.addEventListener("visibilitychange", function () {
      if (visible()) arm();
      else disarm();
    });
    // initial paint + start polling if we happen to mount while active
    refresh().then(arm);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      try {
        mount();
      } catch (_) {
        _trail.warn("mount");
      }
    });
  } else {
    try {
      mount();
    } catch (_) {
      _trail.warn("mount");
    }
  }

  // test seam (jsdom smoke) — refresh/render only; no write paths exist to expose
  window.__teamPanel = { refresh: refresh, render: render };
})();
