/**
 * tab-sensor.js — [p29-u005, ported from p28-u006] Browser Sensor panel (renderer, self-mounting, platform-neutral)
 * ─────────────────────────────────────────────────────────────────
 * Card wall: browsers → tabs. Each card shows title / url / thumbnail
 * (data URI, capped) / capability badges. Clicking a card marks it ACTIVE —
 * every command is then addressed by that tab's targetId (never "active tab").
 *
 * Mount: auto on DOMContentLoaded (window.YOY.browserSensor present).
 * DOM: builds its own #yoy-tab-sensor root + styles (no index.html edit needed
 * beyond the <script> tag).
 */

(function () {
  "use strict";

  var ROOT_ID = "yoy-tab-sensor";
  var state = { report: null, activeTargetId: null, busy: false, visible: false };

  function api() {
    return window.YOY && window.YOY.browserSensor ? window.YOY.browserSensor : null;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function capBadges(tab) {
    var cap = tab.capabilities || {};
    var out = "";
    if (cap.canInteract === false) {
      out += '<span class="bs-badge bs-no" title="' + esc(cap.reason || "") + '">read-only</span>';
    } else {
      if (cap.restricted)
        out += '<span class="bs-badge bs-warn" title="' + esc(cap.reason || "") + '">restricted</span>';
      else out += '<span class="bs-badge bs-ok">interactive</span>';
      (cap.actions || []).forEach(function (a) {
        out += '<span class="bs-badge bs-act">' + esc(a) + "</span>";
      });
    }
    return out;
  }

  function renderCards() {
    var wrap = document.getElementById(ROOT_ID + "-cards");
    if (!wrap) return;
    var r = state.report;
    if (!r || !r.ok || !r.browsers || !r.browsers.length) {
      wrap.innerHTML =
        '<div class="bs-empty">' +
        esc((r && r.error) || "No CDP-reachable browsers found. Launch a browser with --remote-debugging-port.") +
        "</div>";
      return;
    }
    var html = "";
    r.browsers.forEach(function (b) {
      html +=
        '<div class="bs-browser"><div class="bs-browser-name">' +
        esc(b.name) +
        ' <span class="bs-port">port ' +
        esc(b.debugPort) +
        "</span></div>";
      (b.tabs || []).forEach(function (t) {
        var active = t.targetId === state.activeTargetId ? " bs-active" : "";
        var thumb = t.thumbDataUri
          ? '<img class="bs-thumb" src="' + t.thumbDataUri + '" alt="">'
          : '<div class="bs-thumb bs-thumb-none">no preview</div>';
        html +=
          '<div class="bs-card' +
          active +
          '" data-target="' +
          esc(t.targetId) +
          '" title="' +
          esc(t.targetId) +
          '">' +
          thumb +
          '<div class="bs-title">' +
          esc(t.title || "(untitled)") +
          "</div>" +
          '<div class="bs-url">' +
          esc(t.url || "") +
          "</div>" +
          '<div class="bs-badges">' +
          capBadges(t) +
          "</div>" +
          '<div class="bs-targetId">' +
          esc(t.targetId) +
          "</div>" +
          "</div>";
      });
      html += "</div>";
    });
    wrap.innerHTML = html;
    Array.prototype.forEach.call(wrap.querySelectorAll(".bs-card"), function (el) {
      el.addEventListener("click", function () {
        state.activeTargetId = el.getAttribute("data-target");
        Array.prototype.forEach.call(wrap.querySelectorAll(".bs-card"), function (c) {
          c.classList.remove("bs-active");
        });
        el.classList.add("bs-active");
      });
    });
  }

  function setStatus(msg, isError) {
    var el = document.getElementById(ROOT_ID + "-status");
    if (el) {
      el.textContent = msg || "";
      el.className = "bs-status" + (isError ? " bs-err" : "");
    }
  }

  function refresh() {
    var a = api();
    if (!a) return;
    state.busy = true;
    setStatus("scanning…");
    a.scan()
      .then(function (report) {
        state.report = report;
        state.busy = false;
        var n = 0;
        (report.browsers || []).forEach(function (b) {
          n += (b.tabs || []).length;
        });
        setStatus(
          (report.ok ? "ok" : "error") +
            " · " +
            (report.browsers || []).length +
            " browser(s) · " +
            n +
            " tab(s) · " +
            (report.ms || 0) +
            "ms",
          !report.ok,
        );
        renderCards();
      })
      .catch(function (e) {
        state.busy = false;
        setStatus("scan failed: " + ((e && e.message) || e), true);
      });
  }

  /** Every command addresses state.activeTargetId — never "active tab". */
  function sendCmd(cmd, params, confirmClose) {
    var a = api();
    if (!a) return;
    if (!state.activeTargetId) {
      setStatus("click a card first — commands address a targetId", true);
      return;
    }
    setStatus(cmd + " → " + state.activeTargetId + " …");
    a.command({ targetId: state.activeTargetId, cmd: cmd, params: params || {}, confirmClose: !!confirmClose })
      .then(function (res) {
        if (res && res.ok) {
          setStatus(cmd + " ok");
          if (cmd === "navigate" || cmd === "close") refresh();
        } else {
          var cands = res && res.candidates ? " — candidates: " + res.candidates.join(", ") : "";
          setStatus(cmd + " failed: " + ((res && res.error) || "unknown") + cands, true);
        }
      })
      .catch(function (e) {
        setStatus(cmd + " threw: " + ((e && e.message) || e), true);
      });
  }

  function buildDom() {
    if (document.getElementById(ROOT_ID)) return;
    var root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML =
      "<style>#" +
      ROOT_ID +
      "{position:fixed;right:12px;bottom:12px;width:360px;max-height:46vh;overflow:auto;background:rgba(20,20,24,.97);color:#e8e8ee;border:1px solid #444;border-radius:10px;z-index:9900;font:12px/1.4 system-ui;padding:10px;display:none}" +
      "#" +
      ROOT_ID +
      ".bs-open{display:block}" +
      "#" +
      ROOT_ID +
      " .bs-hd{display:flex;gap:6px;align-items:center;margin-bottom:8px}" +
      "#" +
      ROOT_ID +
      " .bs-hd b{flex:1}" +
      "#" +
      ROOT_ID +
      " .bs-btn{background:#3a3f4d;color:#fff;border:0;border-radius:6px;padding:3px 8px;cursor:pointer}" +
      "#" +
      ROOT_ID +
      " .bs-status{color:#9aa;font-size:11px;margin-bottom:6px;min-height:14px}" +
      "#" +
      ROOT_ID +
      " .bs-err{color:#ff8080}" +
      "#" +
      ROOT_ID +
      " .bs-browser{margin-bottom:8px}" +
      "#" +
      ROOT_ID +
      " .bs-browser-name{font-weight:600;color:#cfd4ff;margin-bottom:4px}" +
      "#" +
      ROOT_ID +
      " .bs-port{color:#889;font-weight:400}" +
      "#" +
      ROOT_ID +
      " .bs-card{border:1px solid #3a3a44;border-radius:8px;padding:6px;margin-bottom:6px;cursor:pointer;background:#1b1b22}" +
      "#" +
      ROOT_ID +
      " .bs-card:hover{border-color:#7a86ff}" +
      "#" +
      ROOT_ID +
      " .bs-card.bs-active{border-color:#7a86ff;box-shadow:0 0 0 1px #7a86ff}" +
      "#" +
      ROOT_ID +
      " .bs-thumb{width:100%;height:64px;object-fit:cover;border-radius:5px;background:#111}" +
      "#" +
      ROOT_ID +
      " .bs-thumb-none{display:flex;align-items:center;justify-content:center;color:#667}" +
      "#" +
      ROOT_ID +
      " .bs-title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:4px}" +
      "#" +
      ROOT_ID +
      " .bs-url{color:#8892aa;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
      "#" +
      ROOT_ID +
      " .bs-badges{margin-top:4px;display:flex;flex-wrap:wrap;gap:3px}" +
      "#" +
      ROOT_ID +
      " .bs-badge{font-size:10px;padding:1px 5px;border-radius:4px;background:#2a2a34;color:#ccd}" +
      "#" +
      ROOT_ID +
      " .bs-ok{background:#1d3a26;color:#8fe0a6}" +
      "#" +
      ROOT_ID +
      " .bs-warn{background:#3a2f1d;color:#e6c26e}" +
      "#" +
      ROOT_ID +
      " .bs-no{background:#3a1d1d;color:#f0a0a0}" +
      "#" +
      ROOT_ID +
      " .bs-act{background:#1d2a3a;color:#9ec2f0}" +
      "#" +
      ROOT_ID +
      " .bs-targetId{color:#667;font-size:9px;margin-top:3px;font-family:monospace}" +
      "#" +
      ROOT_ID +
      " .bs-cmds{display:flex;gap:4px;margin-top:6px}" +
      "</style>" +
      '<div class="bs-hd"><b>🌐 Browser Sensor</b>' +
      '<button class="bs-btn" data-x="refresh">rescan</button>' +
      '<button class="bs-btn" data-x="nav">nav</button>' +
      '<button class="bs-btn" data-x="act">activate</button>' +
      '<button class="bs-btn" data-x="close">close</button>' +
      '<button class="bs-btn" data-x="hide">✕</button></div>' +
      '<div class="bs-status" id="' +
      ROOT_ID +
      '-status"></div>' +
      '<div id="' +
      ROOT_ID +
      '-cards"></div>';
    document.body.appendChild(root);

    root.querySelector('[data-x="refresh"]').addEventListener("click", refresh);
    root.querySelector('[data-x="hide"]').addEventListener("click", function () {
      state.visible = false;
      root.classList.remove("bs-open");
    });
    root.querySelector('[data-x="act"]').addEventListener("click", function () {
      sendCmd("activate");
    });
    root.querySelector('[data-x="close"]').addEventListener("click", function () {
      if (window.confirm("Close this tab? (targetId-addressed)")) sendCmd("close", {}, true);
    });
    root.querySelector('[data-x="nav"]').addEventListener("click", function () {
      var url = window.prompt("Navigate ACTIVE tab to URL:");
      if (url) sendCmd("navigate", { url: url });
    });
  }

  /** Public toggle — callable from devtools/console: __yoyTabSensor.toggle() */
  window.__yoyTabSensor = {
    toggle: function () {
      buildDom();
      var root = document.getElementById(ROOT_ID);
      state.visible = !state.visible;
      root.classList.toggle("bs-open", state.visible);
      if (state.visible && !state.report && !state.busy) refresh();
    },
    refresh: refresh,
    state: state,
  };

  function boot() {
    if (!api()) return; // bridge absent (older preload) → stay dormant
    buildDom();
    // panel starts hidden — first scan only on first open (cheap boot)
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
