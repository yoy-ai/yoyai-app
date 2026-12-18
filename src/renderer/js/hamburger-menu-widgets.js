/**
 * Hamburger Menu — widget builders (extracted from hamburger-menu.js, AME L2 knife).
 *
 * ZERO BEHAVIOUR CHANGE: the four builder bodies below are byte-identical to the
 * pre-cut host blob (proven by scripted reverse-diff against git). They are pure
 * DOM constructors: they touch only their own arguments plus document/window
 * globals (incl. window._getThinkDepthEntry family resolved at call time).
 *
 * Load contract: this file loads AFTER hamburger-menu.js via <script defer>
 * (defer scripts execute in document order). The host declares call-time
 * wrappers, so module-load order cannot race. Single window export:
 * window.HMWidgets = { _label, _item, _divider, _depthRow }.
 */
(function () {
  "use strict";

  // ── Section helpers ────────────────────────────────────────────
  function _label(text) {
    const d = document.createElement("div");
    d.textContent = text;
    d.style.cssText =
      "font-size:10px;font-weight:800;letter-spacing:.08em;color:#94a3b8;padding:10px 16px 4px;text-transform:uppercase;flex-shrink:0";
    return d;
  }

  function _item(opts) {
    const b = document.createElement(opts.as === "div" ? "div" : "button");
    if (opts.id) b.id = opts.id;
    b.style.cssText = [
      "display:flex",
      "align-items:center",
      "gap:10px",
      "width:100%",
      "padding:8px 16px",
      "border:none",
      "background:none",
      "cursor:pointer",
      "font-size:13px",
      "color:var(--navy,#1e293b)",
      "text-align:left",
      "font-family:inherit",
      "flex-shrink:0",
    ].join(";");
    b.onmouseover = () => (b.style.background = "rgba(0,0,0,.05)");
    b.onmouseout = () => (b.style.background = "none");
    if (opts.icon) {
      const i = document.createElement("span");
      i.textContent = opts.icon;
      i.style.cssText = "font-size:15px;width:20px;text-align:center;flex-shrink:0";
      b.appendChild(i);
    }
    const wrap = document.createElement("div");
    wrap.style.cssText = "flex:1;min-width:0";
    const main = document.createElement("div");
    main.textContent = opts.text;
    main.style.cssText = "font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
    wrap.appendChild(main);
    if (opts.sub) {
      const s = document.createElement("div");
      s.textContent = opts.sub;
      s.style.cssText = "font-size:10px;color:#94a3b8;margin-top:1px";
      wrap.appendChild(s);
    }
    b.appendChild(wrap);
    if (opts.right) {
      const r = document.createElement("span");
      r.innerHTML = opts.right;
      r.style.cssText = "font-size:11px;color:#64748b;flex-shrink:0";
      b.appendChild(r);
    }
    if (opts.onclick) b.onclick = (e) => { e.stopPropagation(); opts.onclick(e); };
    return b;
  }

  function _divider() {
    const d = document.createElement("div");
    d.style.cssText = "height:1px;background:var(--border,#e2e8f0);margin:6px 12px;flex-shrink:0";
    return d;
  }

  // ── Depth row (reuses global cycle fns, mirrors hidden toolbar btns) ──
  function _depthRow(icon, label, desc, btnId, labelId, cycleFn) {
    const row = document.createElement("div");
    row.style.cssText =
      "display:flex;align-items:center;gap:10px;padding:7px 16px;flex-shrink:0";
    const info = document.createElement("div");
    info.style.cssText = "flex:1;min-width:0";
    const t = document.createElement("div");
    t.style.cssText = "font-size:13px;font-weight:600;color:var(--navy,#1e293b)";
    t.textContent = icon + " " + label;
    const d = document.createElement("div");
    d.style.cssText = "font-size:10px;color:#94a3b8;margin-top:1px";
    d.textContent = desc;
    info.appendChild(t); info.appendChild(d);
    const btn = document.createElement("button");
    btn.id = "hm-" + btnId;
    btn.style.cssText = [
      "flex-shrink:0",
      "padding:4px 12px",
      "font-size:11px",
      "font-weight:700",
      "border-radius:999px",
      "cursor:pointer",
      "font-family:inherit",
      "border:1px solid #e0e7ff",
      "background:#eef2ff",
      "color:#6366f1",
    ].join(";");
    // [Boss 2026-10-17] toolbar buttons removed from DOM — sync via state
    // getters exported by hardware-mlx.js; DOM label is only a legacy fallback.
    const _getter = {
      "think-depth-btn": window._getThinkDepthEntry,
      "context-profile-btn": window._getContextProfileEntry,
      "research-mode-btn": window._getResearchModeEntry,
    }[btnId];
    const _sync = () => {
      const l = document.getElementById(labelId);
      if (l) { btn.textContent = l.textContent.trim(); return; }
      if (typeof _getter === "function") {
        const st = _getter();
        if (st) btn.textContent = ((st.icon || "") + " " + (st.label || "")).trim();
      }
    };
    _sync();
    if (btnId === "context-profile-btn") {
      btn.style.border = "1px solid #d1fae5"; btn.style.background = "#ecfdf5"; btn.style.color = "#059669";
    } else if (btnId === "research-mode-btn") {
      btn.style.border = "1px solid #fde68a"; btn.style.background = "#fffbeb"; btn.style.color = "#b45309";
    }
    btn.onclick = async (e) => {
      e.stopPropagation();
      if (typeof cycleFn === "function") await cycleFn();
      requestAnimationFrame(_sync);
    };
    row.appendChild(info); row.appendChild(btn);
    return row;
  }

  window.HMWidgets = { _label, _item, _divider, _depthRow };
})();
