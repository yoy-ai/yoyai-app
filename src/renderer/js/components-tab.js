// components-tab.js — Optional Components section (lives in Settings → Capabilities since 2026-12-05)
//
// WHY (Boss directive 2026-11-29): the installer must stop bundling third-party
// binaries (gh was 122MB of a 386MB DMG; a bundled GPL ffmpeg build is
// redistribution exposure — and the installer is the very package real users
// receive). Instead we ASK: list the recommended components, state licence,
// size and the named official source, and let the user install on demand.
//
// Hard rules shown in this UI:
//   - nothing installs silently — every install is one explicit button press
//   - licence + size + publisher are visible BEFORE the button
//   - a failed install leaves nothing behind (the main process guarantees it)
//   - optional components can be removed again at any time
/* global window */

(() => {
  const STATUS_LABEL = {
    "not-installed": "Not installed",
    installed: "Installed",
    "needs-update": "Needs update",
  };
  const STATUS_COLOR = {
    "not-installed": "#8a8f98",
    installed: "#2e9e5b",
    "needs-update": "#c98a12",
  };

  let _busy = false;
  // id → component card data (publisher, version) for repair copy.
  const _byId = {};

  function _bridge() {
    return (window.YOY && window.YOY.components) || null;
  }

  function _esc(s) {
    return String(s == null ? "" : s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }

  function _card(c) {
    const status = c.status || "not-installed";
    const canInstall = status !== "installed";
    const btnLabel = status === "installed" ? "Reinstall" : status === "needs-update" ? "Update" : "Install";

    const progress = `<div id="cmp-progress-${_esc(c.id)}" style="display:none;margin-top:10px">
        <div style="height:6px;border-radius:3px;background:var(--border,#333);overflow:hidden">
          <div id="cmp-bar-${_esc(c.id)}" style="height:6px;width:0%;background:#2e9e5b;transition:width .2s"></div>
        </div>
        <div id="cmp-pct-${_esc(c.id)}" style="font-size:11.5px;color:var(--text-muted);margin-top:4px">0%</div>
      </div>`;

    return `
      <div class="settings-section" style="border:1px solid var(--border,#333);border-radius:10px;padding:14px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
          <div>
            <div style="font-weight:600;font-size:14px">${_esc(c.name)}
              ${c.required ? '<span style="font-size:11px;color:#c98a12;margin-left:6px">required</span>' : '<span style="font-size:11px;color:var(--text-muted);margin-left:6px">optional</span>'}
            </div>
            <div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;line-height:1.5">${_esc(c.why)}</div>
          </div>
          <div style="text-align:right;white-space:nowrap">
            <span style="font-size:12px;font-weight:600;color:${STATUS_COLOR[status] || "#8a8f98"}">${STATUS_LABEL[status] || status}</span>
            ${c.installedVersion ? `<div style="font-size:11px;color:var(--text-muted)">v${_esc(c.installedVersion)}</div>` : ""}
          </div>
        </div>

        <div style="font-size:11.5px;color:var(--text-muted);margin-top:10px;line-height:1.6">
          <div><b>Licence:</b> ${_esc(c.license)}</div>
          <div><b>Download size:</b> ${_esc(c.sizeLabel)} &nbsp;·&nbsp; <b>Version:</b> ${_esc(c.version)}</div>
          <div><b>Downloaded from:</b> ${_esc(c.publisher)}${c.sourceUrl ? ` — <span style="word-break:break-all">${_esc(c.sourceUrl)}</span>` : ""}</div>
          ${c.checksumPolicy === "publisher-gpg-signature-only" ? "<div><b>Integrity:</b> publisher signs the file with GPG (no published hash); YOY records the hash at install time and Verify re-checks it.</div>" : "<div><b>Integrity:</b> SHA-256 verified against the publisher's published checksum.</div>"}
          ${c.installPath && status === "installed" ? `<div style="word-break:break-all"><b>Installed at:</b> ${_esc(c.installPath)}</div>` : ""}
        </div>

        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
          ${canInstall ? `<button class="btn-primary" style="padding:6px 14px;font-size:12.5px" onclick="componentsInstall('${_esc(c.id)}')">${btnLabel}</button>` : ""}
          ${status === "installed" ? `<button style="padding:6px 12px;font-size:12.5px" onclick="componentsVerify('${_esc(c.id)}')">Verify</button>` : ""}
          ${status === "installed" ? `<button id="cmp-repair-${_esc(c.id)}" style="padding:6px 12px;font-size:12.5px" onclick="componentsRepair('${_esc(c.id)}')">Repair</button>` : ""}
          ${status !== "not-installed" ? `<button style="padding:6px 12px;font-size:12.5px" onclick="componentsRemove('${_esc(c.id)}')">Remove</button>` : ""}
        </div>
        <div id="cmp-msg-${_esc(c.id)}" style="font-size:12px;margin-top:8px"></div>
        ${progress}
      </div>`;
  }

  async function renderComponentsTab() {
    const bridge = _bridge();
    const host = document.getElementById("components-list");
    if (!host) return;
    if (!bridge) {
      host.innerHTML = '<p style="color:#c0392b;font-size:12.5px">Component manager unavailable in this build.</p>';
      return;
    }
    try {
      const res = await bridge.list();
      if (!res || !res.ok) {
        host.innerHTML = `<p style="color:#c0392b;font-size:12.5px">Could not read the component list: ${_esc((res && res.error) || "unknown error")}</p>`;
        return;
      }
      res.components.forEach((c) => {
        _byId[c.id] = c;
      });
      host.innerHTML = res.components.map(_card).join("");
      try {
        const dirRes = await bridge.installDir();
        const dirEl = document.getElementById("components-install-dir");
        if (dirEl && dirRes && dirRes.ok) dirEl.textContent = `Components are stored outside the app: ${dirRes.dir}`;
      } catch (e) {
        console.warn("[components] install dir unavailable:", (e && e.message) || e);
      }
    } catch (e) {
      console.warn("[components] list unavailable:", (e && e.message) || e);
      host.innerHTML = `<p style="color:#c0392b;font-size:12.5px">Could not read the component list: ${_esc((e && e.message) || e)}</p>`;
    }
  }

  function _msg(id, text, color) {
    const el = document.getElementById(`cmp-msg-${id}`);
    if (el) {
      el.textContent = text;
      el.style.color = color || "var(--text-muted)";
    }
  }

  async function componentsInstall(id) {
    const bridge = _bridge();
    if (!bridge || _busy) return;
    _busy = true;
    const bar = document.getElementById(`cmp-bar-${id}`);
    const wrap = document.getElementById(`cmp-progress-${id}`);
    const pct = document.getElementById(`cmp-pct-${id}`);
    if (wrap) wrap.style.display = "block";
    _msg(id, "Downloading from the official publisher…", "var(--text-muted)");

    if (typeof bridge.onInstallProgress === "function") {
      bridge.onInstallProgress((p) => {
        if (!p || p.id !== id) return;
        if (bar) bar.style.width = `${p.pct || 0}%`;
        if (pct)
          pct.textContent = `${p.pct || 0}%  (${Math.round((p.done || 0) / 1048576)} / ${Math.round((p.total || 0) / 1048576)} MB)`;
      });
    }

    try {
      const res = await bridge.install(id);
      if (res && res.ok) {
        _msg(id, "Installed. The feature that needs it is now available.", "#2e9e5b");
      } else {
        // Honest failure: say what happened, state that nothing was installed.
        _msg(id, `${(res && (res.userMessage || res.error)) || "Install failed"} — nothing was installed.`, "#c0392b");
      }
    } catch (e) {
      console.warn("[components] install failed:", (e && e.message) || e);
      _msg(id, `${(e && e.message) || e} — nothing was installed.`, "#c0392b");
    } finally {
      _busy = false;
      if (wrap) wrap.style.display = "none";
      if (bar) bar.style.width = "0%";
      renderComponentsTab();
    }
  }

  async function componentsVerify(id) {
    const bridge = _bridge();
    if (!bridge) return;
    let res = null;
    try {
      res = await bridge.verify(id);
      assertIpcOk(res, "verify component"); // throws on ok:false — reason shown below
      _msg(id, "Verified — files match the recorded checksum.", "#2e9e5b");
    } catch (e) {
      console.warn("[components] verify failed:", (e && e.message) || e);
      const reason = (res && res.reason) || (e && e.message) || "unknown reason";
      _msg(id, `Check failed: ${reason}. Press Repair to download a fresh copy.`, "#c0392b");
    }
  }

  // [components-repair-ipc-reachability 2026-11-30] one-click recovery. The
  // manager's repair() is verify-gated and idempotent, so Repair is always a
  // safe press: healthy → "no repair needed", corrupt → re-download through
  // the same install() path (checksum → stage → atomic rename, no half state).
  async function componentsRepair(id) {
    const bridge = _bridge();
    if (!bridge || _busy) return;
    _busy = true;
    const btn = document.getElementById(`cmp-repair-${id}`);
    if (btn) btn.disabled = true; // disabled while a repair is running
    const bar = document.getElementById(`cmp-bar-${id}`);
    const wrap = document.getElementById(`cmp-progress-${id}`);
    const pct = document.getElementById(`cmp-pct-${id}`);
    if (wrap) wrap.style.display = "block";
    const publisher = (_byId[id] && _byId[id].publisher) || "the official publisher";
    // Plain sentence BEFORE it runs: what Repair will do.
    _msg(id, `Repair will download a fresh copy from ${publisher} and replace the damaged files…`, "var(--text-muted)");

    if (typeof bridge.onInstallProgress === "function") {
      bridge.onInstallProgress((p) => {
        if (!p || p.id !== id) return;
        if (bar) bar.style.width = `${p.pct || 0}%`;
        if (pct)
          pct.textContent = `${p.pct || 0}%  (${Math.round((p.done || 0) / 1048576)} / ${Math.round((p.total || 0) / 1048576)} MB)`;
      });
    }

    try {
      const res = assertIpcOk(await bridge.repair(id), "repair component");
      if (res.repaired) _msg(id, "Repaired — files match the recorded checksum again.", "#2e9e5b");
      else _msg(id, "No repair needed — files already healthy.", "#2e9e5b");
    } catch (e) {
      console.warn("[components] repair failed:", (e && e.message) || e);
      _msg(id, `Repair failed: ${(e && e.message) || e}`, "#c0392b");
    } finally {
      _busy = false;
      if (btn) btn.disabled = false;
      if (wrap) wrap.style.display = "none";
      if (bar) bar.style.width = "0%";
      renderComponentsTab();
    }
  }

  async function componentsRemove(id) {
    const bridge = _bridge();
    if (!bridge) return;
    const ok = window.confirm(
      "Remove this component? The feature that uses it will stop working until you install it again.",
    );
    if (!ok) return;
    try {
      const res = await bridge.remove(id);
      if (res && res.ok) {
        renderComponentsTab();
      } else {
        _msg(id, `Remove failed: ${(res && (res.userMessage || res.error)) || "unknown error"}`, "#c0392b");
      }
    } catch (e) {
      console.warn("[components] remove failed:", (e && e.message) || e);
      _msg(id, `Remove failed: ${(e && e.message) || e}`, "#c0392b");
    }
  }

  window.renderComponentsTab = renderComponentsTab;
  window.componentsInstall = componentsInstall;
  window.componentsVerify = componentsVerify;
  window.componentsRepair = componentsRepair;
  window.componentsRemove = componentsRemove;
})();
