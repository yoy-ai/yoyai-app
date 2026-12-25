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
//
// [components-ux 2026-12-20] Boss UX report — three real bugs fixed here:
//   1. ONE install used to lock the whole section: `_busy` was a module-level
//      boolean, so pressing Install on ffmpeg made every other button dead.
//      `_running` is now PER-ID — each card installs on its own.
//   2. Install state was lost the moment you left the page: the card was
//      painted from disk status only, so coming back showed a fresh
//      "Not installed" + Install button while the 1.5GB download was still
//      running in the main process (and invited a second download). `_running`
//      is module state and every card is painted FROM it, so returning to the
//      page shows the live percentage instead of amnesia.
//   3. The result line ("Installed…" / "…nothing was installed") was written
//      BEFORE the re-render, so it got wiped instantly. Notes are now kept in
//      `_notes` and survive re-renders.
//   Plus: "Install all (N)" — press once, walk away.
/* global window */

(() => {
  const STATUS_LABEL = {
    "not-installed": "Not installed",
    installed: "Installed",
    "needs-update": "Needs update",
    installing: "Installing…",
  };
  const STATUS_COLOR = {
    "not-installed": "#8a8f98",
    installed: "#2e9e5b",
    "needs-update": "#c98a12",
    installing: "#2f7bd6",
  };

  // id → { pct, done, total } for installs that are in flight RIGHT NOW.
  // Module-scoped on purpose: it must survive leaving and re-entering the page.
  const _running = new Map();
  // id → { text, color } — last result line per component (survives re-render).
  const _notes = new Map();
  // id → component card data (publisher, version) for repair copy.
  const _byId = {};
  let _installAllRunning = false;

  function _bridge() {
    return (window.YOY && window.YOY.components) || null;
  }

  function _esc(s) {
    return String(s == null ? "" : s).replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  }

  // Progress events come from the main process for whichever install is
  // running. Registered on every render (the bridge's onInstallProgress
  // replaces listeners), routed by id into `_running` + the live DOM.
  function _bindProgress(bridge) {
    if (!bridge || typeof bridge.onInstallProgress !== "function") return;
    bridge.onInstallProgress((p) => {
      if (!p || !p.id) return;
      const r = _running.get(p.id);
      if (!r) return;
      r.pct = p.pct || 0;
      r.done = p.done || 0;
      r.total = p.total || 0;
      const bar = document.getElementById(`cmp-bar-${p.id}`);
      const pct = document.getElementById(`cmp-pct-${p.id}`);
      if (bar) bar.style.width = `${r.pct}%`;
      if (pct) pct.textContent = _pctLine(r);
    });
  }

  function _pctLine(r) {
    return `${r.pct || 0}%  (${Math.round((r.done || 0) / 1048576)} / ${Math.round((r.total || 0) / 1048576)} MB)`;
  }

  function _card(c) {
    const r = _running.get(c.id) || null;
    const status = r ? "installing" : c.status || "not-installed";
    const canInstall = status !== "installed" && !r;
    const btnLabel = status === "installed" ? "Reinstall" : status === "needs-update" ? "Update" : "Install";
    const note = _notes.get(c.id);
    const installBtn = r
      ? '<button class="btn-primary" disabled style="padding:6px 14px;font-size:12.5px;opacity:.65;cursor:default">Installing…</button>'
      : canInstall
        ? `<button class="btn-primary" style="padding:6px 14px;font-size:12.5px" onclick="componentsInstall('${_esc(c.id)}')">${btnLabel}</button>`
        : "";

    const progress = `<div id="cmp-progress-${_esc(c.id)}" style="display:${r ? "block" : "none"};margin-top:10px">
        <div style="height:6px;border-radius:3px;background:var(--border,#333);overflow:hidden">
          <div id="cmp-bar-${_esc(c.id)}" style="height:6px;width:${r ? r.pct || 0 : 0}%;background:#2e9e5b;transition:width .2s"></div>
        </div>
        <div id="cmp-pct-${_esc(c.id)}" style="font-size:11.5px;color:var(--text-muted);margin-top:4px">${r ? _esc(_pctLine(r)) : "0%"}</div>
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
          ${installBtn}
          ${status === "installed" ? `<button style="padding:6px 12px;font-size:12.5px" onclick="componentsVerify('${_esc(c.id)}')">Verify</button>` : ""}
          ${status === "installed" ? `<button id="cmp-repair-${_esc(c.id)}" style="padding:6px 12px;font-size:12.5px" onclick="componentsRepair('${_esc(c.id)}')">Repair</button>` : ""}
          ${status !== "not-installed" && !r ? `<button style="padding:6px 12px;font-size:12.5px" onclick="componentsRemove('${_esc(c.id)}')">Remove</button>` : ""}
        </div>
        ${r ? '<div style="font-size:11.5px;color:var(--text-muted);margin-top:8px">Downloading in the background — you can leave this page, it keeps going.</div>' : ""}
        <div id="cmp-msg-${_esc(c.id)}" style="font-size:12px;margin-top:8px;${note ? `color:${note.color}` : ""}">${note ? _esc(note.text) : ""}</div>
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
    _bindProgress(bridge);
    try {
      const res = await bridge.list();
      if (!res || !res.ok) {
        host.innerHTML = `<p style="color:#c0392b;font-size:12.5px">Could not read the component list: ${_esc((res && res.error) || "unknown error")}</p>`;
        return;
      }
      res.components.forEach((c) => {
        _byId[c.id] = c;
      });
      const total = res.components.length;
      const installedCount = res.components.filter((c) => c.status === "installed").length;
      const pending = total - installedCount;
      const topBar = pending
        ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid var(--border,#333);border-radius:10px;padding:12px 14px;margin-bottom:12px">
            <div style="font-size:12.5px;color:var(--text-muted);line-height:1.5">
              <b>${installedCount} of ${total} installed.</b>
              Press once and walk away — the download keeps running if you leave this page.
            </div>
            <button class="btn-primary" style="padding:6px 14px;font-size:12.5px;white-space:nowrap" onclick="componentsInstallAll()"${_installAllRunning ? " disabled" : ""}>${_installAllRunning ? "Installing…" : `Install all (${pending})`}</button>
          </div>`
        : "";
      host.innerHTML = topBar + res.components.map(_card).join("");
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
    _notes.set(id, { text, color: color || "var(--text-muted)" });
    const el = document.getElementById(`cmp-msg-${id}`);
    if (el) {
      el.textContent = text;
      el.style.color = color || "var(--text-muted)";
    }
  }

  async function componentsInstall(id) {
    const bridge = _bridge();
    if (!bridge || _running.has(id)) return;
    _running.set(id, { pct: 0, done: 0, total: 0 });
    _notes.delete(id);
    await renderComponentsTab();
    _msg(id, "Downloading from the official publisher…", "var(--text-muted)");

    try {
      const res = await bridge.install(id);
      _running.delete(id);
      await renderComponentsTab();
      if (res && res.ok) {
        _msg(id, "Installed. The feature that needs it is now available.", "#2e9e5b");
        if (typeof window.showToast === "function") {
          window.showToast(`Installed: ${(_byId[id] && _byId[id].name) || id}`, "success");
        }
      } else {
        // Honest failure: say what happened, state that nothing was installed.
        _msg(id, `${(res && (res.userMessage || res.error)) || "Install failed"} — nothing was installed.`, "#c0392b");
      }
    } catch (e) {
      console.warn("[components] install failed:", (e && e.message) || e);
      _running.delete(id);
      await renderComponentsTab();
      _msg(id, `${(e && e.message) || e} — nothing was installed.`, "#c0392b");
    }
  }

  // Press once, walk away: install every component that is not installed yet.
  // Two at a time — enough to feel instant, not enough to thrash the disk.
  async function componentsInstallAll() {
    const bridge = _bridge();
    if (!bridge || _installAllRunning) return;
    let res = null;
    try {
      res = await bridge.list();
    } catch (e) {
      console.warn("[components] install-all list failed:", (e && e.message) || e);
      return;
    }
    if (!res || !res.ok) return;
    const queue = res.components.filter((c) => c.status !== "installed" && !_running.has(c.id)).map((c) => c.id);
    if (!queue.length) return;
    _installAllRunning = true;
    await renderComponentsTab();
    const workers = Array.from({ length: Math.min(2, queue.length) }, async () => {
      while (queue.length) {
        const id = queue.shift();
        try {
          await componentsInstall(id);
        } catch (e) {
          console.warn("[components] install-all item failed:", id, (e && e.message) || e);
        }
      }
    });
    await Promise.all(workers);
    _installAllRunning = false;
    await renderComponentsTab();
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
    if (!bridge || _running.has(id)) return;
    _running.set(id, { pct: 0, done: 0, total: 0 });
    _notes.delete(id);
    await renderComponentsTab();
    const publisher = (_byId[id] && _byId[id].publisher) || "the official publisher";
    // Plain sentence BEFORE it runs: what Repair will do.
    _msg(id, `Repair will download a fresh copy from ${publisher} and replace the damaged files…`, "var(--text-muted)");

    try {
      const res = assertIpcOk(await bridge.repair(id), "repair component");
      _running.delete(id);
      await renderComponentsTab();
      if (res.repaired) _msg(id, "Repaired — files match the recorded checksum again.", "#2e9e5b");
      else _msg(id, "No repair needed — files already healthy.", "#2e9e5b");
    } catch (e) {
      console.warn("[components] repair failed:", (e && e.message) || e);
      _running.delete(id);
      await renderComponentsTab();
      _msg(id, `Repair failed: ${(e && e.message) || e}`, "#c0392b");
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
        _notes.delete(id);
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
  window.componentsInstallAll = componentsInstallAll;
  window.componentsVerify = componentsVerify;
  window.componentsRepair = componentsRepair;
  window.componentsRemove = componentsRemove;
})();
