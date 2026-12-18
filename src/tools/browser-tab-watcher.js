//
// browser-tab-watcher.js — W32 unified perception: browser tab events → Desktop Sense
//
// Polls CDP /json/list on the attached Chromium-family browser at an interval,
// diffs tab sets, and pushes tab_opened / tab_closed / tab_navigated / tab_activated
// events into desktop-sense's unified ring — so the agent "feels" browser changes
// with ZERO screenshots, exactly like it feels desktop app changes (W29).
//
// Design rules:
//  - Fail-open: any CDP error just skips a tick (never throws, never restarts browser)
//  - Single instance per browser; start() is idempotent
//  - Pure diffing — no page evaluation, no mutation of the browser
//
"use strict";
// [G1] CDP endpoint must be required from cdp-launch (leaf), never cdp-browser:
// that edge alone recreates watcher -> cdp-browser -> tab-governor -> watcher.
const { sense } = require("./desktop-sense");
const { makeWarnOnce, emsg } = require("./warn-once-owner"); // single owner for bounded warn-once
const _warnOnce = makeWarnOnce("tab-watcher");

const DEFAULT_INTERVAL_MS = 4000; // 4s — cheap JSON endpoint, far below any rate limit

class BrowserTabWatcher {
  constructor(opts = {}) {
    this._timer = null;
    this._interval = opts.intervalMs || DEFAULT_INTERVAL_MS;
    this._prev = null; // Map tabId -> {url,title}
    this._browser = opts.browser || "chrome";
    this._source = `browser:${this._browser}`;
  }

  isRunning() {
    return !!this._timer;
  }

  // [PC-AUTOMATION Wave1 P0-1] public read of the latest tab snapshot so the
  // Situation Block (situation-injection.js) can report live tabs to every
  // agent turn without touching private state. Returns [] when idle.
  lastTabs() {
    return this._lastSnapshot || [];
  }

  start() {
    if (this.isRunning()) return { ok: true, alreadyRunning: true };
    this._timer = setInterval(() => this._safeTick(), this._interval);
    if (this._timer.unref) this._timer.unref(); // never hold the process open
    this._safeTick();
    return { ok: true, intervalMs: this._interval, source: this._source };
  }

  // SINGLE OWNER for fire-and-forget ticks (was 2 copy-pasted `.catch(() => {})`
  // sites that made a failing poll indistinguishable from a quiet browser).
  _safeTick() {
    return this._tick().catch((e) =>
      _warnOnce("tick", "tick failed, tab events paused until next poll (" + emsg(e) + ")"),
    );
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    return { ok: true };
  }

  async _tick() {
    const res = await this._fetchTargets();
    if (res && res.ok && Array.isArray(res.tabs)) this._lastSnapshot = res.tabs; // [P0 FIX 2026-10-28] feed the governor provider below
    if (!res.ok) return; // browser gone — keep timer, it may come back
    // [TabGovernor 2026-10-23] feed the central registry every tick —
    // keeps leases/urls fresh for ALL browsers (CDP/JXA/RemoteAgent). Fail-open.
    try {
      const gov = require("./tab-governor");
      // registration seam (breaks governor -> watcher require cycle)
      if (typeof gov.setSnapshotProvider === "function" && !this._snapshotRegistered) {
        this._snapshotRegistered = true;
        // Serve the last successfully-fetched listing (P0 FIX 2026-10-28).
        gov.setSnapshotProvider(() => this._lastSnapshot || []);
      }
      gov.syncFromListing(res.tabs);
    } catch (e) {
      console.debug("[tab-watcher] governor sync skipped:", e && e.message);
    }
    const now = new Map(res.tabs.map((t) => [t.id, { url: t.url || "", title: t.title || "" }]));
    const events = [];

    if (this._prev) {
      // opened / navigated / activated
      for (const [id, t] of now) {
        const p = this._prev.get(id);
        if (!p) events.push({ kind: "tab_opened", tabId: id, ...t });
        else if (p.url !== t.url) events.push({ kind: "tab_navigated", tabId: id, ...t, prevUrl: p.url });
        else if (p.title !== t.title) events.push({ kind: "tab_activated", tabId: id, ...t }); // title-only change ≈ user switched tab
      }
      // closed
      for (const [id, p] of this._prev) {
        if (!now.has(id)) events.push({ kind: "tab_closed", tabId: id, ...p });
      }
    }

    this._prev = now;
    for (const e of events) {
      sense.ingestExternal({ source: this._source, browser: this._browser, at: new Date().toISOString(), ...e });
    }
    return { ok: true, tabs: now.size, emitted: events.length };
  }

  async _fetchTargets() {
    // Prefer the already-attached CDP endpoint (W17 attach-first); fall back to 9222.
    try {
      // Port from cdp-launch CDP_PORT (leaf module), same 9222 fallback when absent.
      let cdpPort = 9222;
      try {
        cdpPort = require("./cdp-launch").CDP_PORT || 9222;
      } catch (e) {
        console.debug("[tab-watcher] cdp-launch unavailable, defaulting to 9222:", e && e.message);
      }
      const base = `http://127.0.0.1:${cdpPort}`; // ep.replace(/^ws/…/devtools…) was a no-op on this literal
      // [W49 2026-10-18] local CDP endpoint: bound it. If Chrome's devtools HTTP
      // server accepts the socket but never answers (hung/半死 browser, stale
      // socket after sleep), an unbounded fetch never throws — the watcher tick
      // hangs forever and _prev stops advancing, so tab events silently stop.
      const res = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const list = await res.json();
      const tabs = (Array.isArray(list) ? list : []).filter((t) => t.type === "page");
      return { ok: true, tabs };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }
}

// [W34 2026-10-17 SAFARI-SENSE] Safari has no CDP — sense tabs WITHOUT Apple
// Events. [2026-11-09 STORM FIX] The old JXA poll (`Application('Safari')`)
// sent an Apple Event to Safari every tick; on this fleet every such event
// raises Safari to the front (measured: tccd logged `com.apple.Safari, type`
// at an exact 10s cadence matching the poller — the "Safari keeps popping up"
// storm; see window-governor v2 header R1). So Safari is now sensed ONLY via
// System Events (Accessibility): window count + front window title. Zero
// Apple Events reach Safari => zero activation, zero popups. Tab-level
// URL/title detail is traded away deliberately — sensing must stay passive.
// Fail-open: if Safari isn't running or the AX readout fails, the tick is
// skipped (we NEVER auto-launch Safari just to sense it).
class SafariTabWatcher extends BrowserTabWatcher {
  constructor(opts = {}) {
    super({ ...opts, browser: "safari" });
  }

  async _fetchTargets() {
    const { execFile } = require("child_process");
    // The Apple Event goes to System Events ONLY; System Events inspects
    // Safari over the Accessibility API (never launches or raises Safari).
    // processes['Safari'].exists() on a non-running Safari returns false
    // WITHOUT launching it.
    const jxa = `function run() {
      const se = Application('System Events');
      if (!se.processes['Safari'].exists()) return JSON.stringify({running:false});
      const wins = se.processes['Safari'].windows();
      if (!wins.length) return JSON.stringify({running:true,tabs:[]});
      let t = '';
      try { t = wins[0].name() || ''; } catch (e) { t = ''; }
      return JSON.stringify({running:true,tabs:[{id:'safari-w1',type:'page',url:'',title:t,active:true,tabIndex:1}]});
    }`;
    return new Promise((resolve) => {
      execFile("osascript", ["-l", "JavaScript", "-e", jxa], { timeout: 4000 }, (err, stdout) => {
        if (err) return resolve({ ok: false, error: err.message });
        try {
          const parsed = JSON.parse(String(stdout || "").trim() || '{"running":false}');
          if (!parsed.running) return resolve({ ok: false, error: "safari-not-running" });
          resolve({ ok: true, tabs: parsed.tabs || [] });
        } catch (e) {
          resolve({ ok: false, error: "bad-jxa-json: " + e.message });
        }
      });
    });
  }
}

// [W35 2026-10-17 FIREFOX-SENSE] Firefox has no JXA dictionary (unlike Safari)
// and no CDP by default — poll its Remote Agent (/json/list) via firefox-remote.js
// instead. Same contract as SafariTabWatcher: reuses the SAME diff engine (_tick)
// so Firefox tab events land in the SAME unified ring; fail-open if Firefox (or
// its --start-debugging-server port) isn't there — we NEVER launch Firefox.
class FirefoxTabWatcher extends BrowserTabWatcher {
  constructor(opts = {}) {
    super({ ...opts, browser: "firefox" });
  }

  async _fetchTargets() {
    const ff = require("./firefox-remote");
    const res = await ff.listTabs(); // detect() inside — fail-open by design
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, tabs: res.tabs };
  }
}

// singleton
const watcher = new BrowserTabWatcher(); // chrome/CDP family
const safariWatcher = new SafariTabWatcher(); // [W34] safari via JXA
const firefoxWatcher = new FirefoxTabWatcher(); // [W35] firefox via Remote Agent
module.exports = {
  BrowserTabWatcher,
  SafariTabWatcher,
  FirefoxTabWatcher,
  watcher,
  safariWatcher,
  firefoxWatcher,
  DEFAULT_INTERVAL_MS,
};
