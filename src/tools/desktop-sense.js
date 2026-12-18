//
// desktop-sense.js — YOY Desktop Sense (W29 Part B)
// Node-side perception layer: spawns a11y-watch daemon, keeps rolling desktop
// state, ring-buffers events, and invalidates the a11y snapshot cache (W26)
// whenever the desktop mutates — so the agent's next a11y_snapshot is always
// fresh without re-scanning when nothing changed.
//
// Usage (SDK tool layer):
//   desktop_sense { action: "status" | "events" | "wait" }
//     status -> full desktop state (apps, focus, last events)
//     events -> recent event ring (default 25)
//     wait   -> block until next desktop event (timeoutMs, default 10000)
//
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const HELPER = path.join(__dirname, 'a11y-helper', 'a11y-watch');

// Bounded warn-once -> single owner (./warn-once-owner). Each failure site logs
// at most once per process, so a persistently failing detach/kill/invalidate
// cannot spam the log stream. The local map+emsg+warnOnce trio was a verbatim
// copy of that owner and was deleted 2026-11-14 (debt: duplicated mechanism).
const { makeWarnOnce, emsg: _emsg } = require('./warn-once-owner');
const _warnOnce = makeWarnOnce('desktop-sense');

class DesktopSense {
  constructor(opts = {}) {
    this._proc = null;
    this._events = [];            // ring buffer
    this._maxEvents = opts.maxEvents || 200;
    this._state = { apps: [], focusApp: null, focusTitle: null, startedAt: null };
    this._waiters = [];           // { resolve, timer, types }
    this._invalidations = 0;
    this._onInvalidate = null;    // callback hook (a11y bridge wires W26 cache here)
    // W32: unified stream — browser tab events feed the same ring/state
    this._extSources = {};       // name -> { tabs: [], lastSeq } (browser feeds)
    this._extEvents = 0;
  }

  // W32: external sources (browser-registry, future: safari/app events) push here.
  // evt shape: { source: 'browser', kind: 'tab_opened'|'tab_closed'|'tab_navigated'|'tab_activated', tabId, url, title, browser }
  ingestExternal(evt) {
    if (!evt || typeof evt !== 'object') return { ok: false, error: 'bad event' };
    const wrapped = {
      type: `ext_${(evt.source || 'ext')}_${evt.kind || 'event'}`,
      at: evt.at || new Date().toISOString(),
      payload: evt
    };
    // keep per-source tab snapshot (rolling state for /tabs queries)
    const srcName = evt.source || 'ext';
    if (!this._extSources[srcName]) this._extSources[srcName] = { tabs: [], lastSeq: 0 };
    const st = this._extSources[srcName];
    if (evt.kind === 'tab_opened') {
      if (!st.tabs.some(t => t.tabId === evt.tabId)) st.tabs.push({ tabId: evt.tabId, url: evt.url, title: evt.title, browser: evt.browser });
    } else if (evt.kind === 'tab_navigated') {
      const t = st.tabs.find(x => x.tabId === evt.tabId);
      if (t) { t.url = evt.url; t.title = evt.title; } else st.tabs.push({ tabId: evt.tabId, url: evt.url, title: evt.title, browser: evt.browser });
    } else if (evt.kind === 'tab_closed') {
      st.tabs = st.tabs.filter(t => t.tabId !== evt.tabId);
    }
    this._extEvents++;
    this._ingest(JSON.stringify(wrapped));   // reuse ring/waiters/invalidation path
    st.lastSeq = this._events.length ? this._events[this._events.length - 1].seq : 0;
    return { ok: true, buffered: this._events.length };
  }

  // [W40-PREFLIGHT 2026-10-17] One-line rolling desktop digest for pre-action context.
  // Called by cdp-browser navigate/click/type — returns null when daemon isn't running
  // (fail-open: actions NEVER block on sense). Cost: pure in-memory state read, 0 I/O.
  preflightDigest() {
    try {
      if (!this.isRunning() && !Object.keys(this._extSources).length) return null;
      const parts = [];
      if (this._state.focusApp) parts.push(`focus:${this._state.focusApp}${this._state.focusTitle ? ' (“' + String(this._state.focusTitle).slice(0, 40) + '”)' : ''}`);
      const apps = (this._state.apps || []).slice(0, 3).map(a => a.name).filter(Boolean);
      if (apps.length) parts.push(`apps:[${apps.join(', ')}]`);
      for (const [k, st] of Object.entries(this._extSources)) {
        const n = (st.tabs || []).length;
        if (n) parts.push(`${k}:${n}tab`);
      }
      if (this._state.displays && this._state.displays.length > 1) parts.push(`displays:${this._state.displays.length}`);
      if (!parts.length) return null;
      return `[desktop] ${parts.join(' | ')}`;
    } catch (e) {
      // Fail-open by design: preflight must never block an action. But a silent
      // null makes a THROWING digest indistinguishable from "nothing to report",
      // so cdp callers act blind on a perception layer that is actually broken.
      // Bounded voice (once/process) keeps the hot path cheap and the log quiet.
      _warnOnce('preflight-digest', 'preflightDigest threw - returning no desktop context, cdp actions proceed blind (' + _emsg(e) + ')');
      return null;
    }
  }

  // W32: unified view — desktop state + browser tab snapshots in one call
  unifiedStatus() {
    const out = this.status();
    out.browserSources = Object.keys(this._extSources).map(k => ({
      source: k, tabs: this._extSources[k].tabs, extEvents: this._extEvents
    }));
    return out;
  }

  isRunning() { return !!(this._proc && !this._proc.killed && this._proc.exitCode === null); }

  // AME W1110-A24: settle-once primitive. A handler belonging to a PREVIOUS
  // helper process must never clear the CURRENT handle — otherwise `stop()` can
  // no longer reach a live daemon (orphan) and isRunning() lies about it.
  // Listener detachment is unconditional; only the slot reset is identity-bound.
  _settleProc(proc) {
    if (!proc) return;
    try { if (proc.stdout) proc.stdout.removeAllListeners('data'); } catch (e) { _warnOnce('settle-stdout', 'stdout listener detach failed during settle (' + _emsg(e) + ')'); }
    try { proc.removeAllListeners('exit'); } catch (e) { _warnOnce('settle-exit', 'exit listener detach failed during settle (' + _emsg(e) + ')'); }
    try { proc.removeAllListeners('error'); } catch (e) { _warnOnce('settle-error', 'error listener detach failed during settle (' + _emsg(e) + ')'); }
    if (this._proc === proc) this._proc = null;
  }

  start() {
    if (this.isRunning()) return { ok: true, alreadyRunning: true };
    // Drop a dead/stale handle (crashed proc, or one nulled by an old handler)
    // BEFORE the new spawn, so its listeners cannot outlive the swap.
    if (this._proc) this._settleProc(this._proc);
    let proc;
    try {
      proc = spawn(HELPER, ['--heartbeat', '30'], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) {
      return { ok: false, error: `spawn failed: ${e.message}` };
    }
    this._proc = proc;
    // W69: HELPER missing -> async ENOENT 'error' -> would crash the process.
    proc.on('error', () => { this._settleProc(proc); });
    this._state.startedAt = new Date().toISOString();
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) this._ingest(line);
      }
    });
    proc.on('exit', (code) => { this._settleProc(proc); });
    return { ok: true, pid: proc.pid };
  }

  stop() {
    const proc = this._proc;
    if (proc) {
      this._settleProc(proc);   // detach first: a late exit/data must not act
      try { proc.kill('SIGTERM'); } catch (e) { _warnOnce('kill', 'SIGTERM on stop failed - daemon may linger until exit (' + _emsg(e) + ')'); }
    }
    // release any waiters
    for (const w of this._waiters.splice(0)) { clearTimeout(w.timer); w.resolve({ ok: false, error: 'sense stopped' }); }
    return { ok: true };
  }

  _ingest(line) {
    let evt;
    try { evt = JSON.parse(line); } catch (e) {
      // An unparseable daemon line means the event stream is now LYING: state,
      // ring and cache-invalidation all silently freeze while isRunning() stays
      // true. Drop the line (ring must stay well-formed) but say so, bounded.
      _warnOnce('ingest-parse', 'daemon line unparseable - desktop state may be stale until next event (' + _emsg(e) + ')');
      return;
    }
    evt.seq = (this._events.length ? this._events[this._events.length - 1].seq + 1 : 1);
    this._events.push(evt);
    if (this._events.length > this._maxEvents) this._events.shift();

    // rolling state
    switch (evt.type) {
      case 'sense_hello': this._state.apps = evt.apps || []; if (evt.displays) this._state.displays = evt.displays; break;
      case 'app_launched': this._state.apps = this._unionApps(evt); break;
      case 'app_terminated': this._state.apps = (this._state.apps || []).filter(a => a.pid !== evt.pid); break;
      case 'app_focus': this._state.focusApp = evt.name; this._state.focusTitle = evt.title; break;
      case 'window_title': if (evt.pid != null) this._state.focusTitle = evt.title; break;
      // W36: multi-display events
      case 'display_change': this._state.displays = evt.displays || this._state.displays; break;
      case 'window_display': this._state.focusDisplay = evt.display; break;
      default: break;
    }

    // W26 cache invalidation on any real desktop mutation
    const mutating = evt.type !== 'sense_hello' && evt.type !== 'sense_heartbeat';  // W32: ext_* events count as mutations (already excluded from heartbeat/hello)
    if (mutating) {
      this._invalidations++;
      if (this._onInvalidate) { try { this._onInvalidate(evt); } catch (e) { _warnOnce('invalidate', 'a11y cache invalidation callback threw - snapshot cache may be stale (' + _emsg(e) + ')'); } }
    }

    // wake waiters (filtered by subscribed types if provided)
    for (const w of this._waiters.splice(0)) {
      if (w.types && w.types.length && !w.types.includes(evt.type)) {
        this._waiters.push(w); continue;   // not this waiter's type — keep waiting
      }
      clearTimeout(w.timer);
      w.resolve({ ok: true, event: evt });
    }
  }

  _unionApps(evt) {
    const apps = this._state.apps || [];
    if (apps.some(a => a.pid === evt.pid)) return apps;
    return apps.concat([{ name: evt.name, pid: evt.pid }]);
  }

  status() {
    return {
      ok: true, running: this.isRunning(), pid: this._proc ? this._proc.pid : null,
      state: this._state, invalidations: this._invalidations, eventsBuffered: this._events.length, extEvents: this._extEvents
    };
  }

  recentEvents(n = 25) {
    return { ok: true, events: this._events.slice(-n) };
  }

  wait(types, timeoutMs = 10000) {
    return new Promise((resolve) => {
      const w = { resolve, types: Array.isArray(types) && types.length ? types : null, timer: null };
      w.timer = setTimeout(() => {
        const i = this._waiters.indexOf(w);
        if (i >= 0) this._waiters.splice(i, 1);
        resolve({ ok: false, error: 'timeout', timeoutMs });
      }, Math.min(timeoutMs, 60000));
      this._waiters.push(w);
    });
  }
}

// singleton (shared by tools + a11y bridge)
const sense = new DesktopSense();
module.exports = { DesktopSense, sense, HELPER };
