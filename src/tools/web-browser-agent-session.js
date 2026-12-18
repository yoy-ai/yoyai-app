/**
 * web-browser-agent.js — web_agent_* session: checkpoints, callbacks, orphan
 * reaper, getPage and the AGENT_TOOLS implementations.
 * Extracted from web-browser.js [AME C80] — ALL mutable agent state lives here
 * (_agent* lets + globalThis.__YOY_WEB_AGENT__ singleton).
 */
/**
 * web-browser.js — YOY Web Browser Automation Tool
 *
 * Read-only tools (web_navigate, web_get_text, web_get_html, web_extract_links)
 *   → use node-fetch (always available, no extra install)
 *
 * Interactive tools (web_click, web_type, web_screenshot, web_search_google, web_wait_for)
 *   → require Playwright. If not installed, returns a clear install instruction.
 *
 * Session state: last navigated URL and HTML cached per process lifetime.
 */

// [P2-14] abort-safe wrapper: observers keep a late AbortError from becoming an
// uncaughtException (kept local so vi.mock("node-fetch") still intercepts).
const fetch = require("./safe-fetch").wrap((...args) => import("node-fetch").then(({ default: f }) => f(...args)));
const _fs = require("fs");
const _path = require("path");
const { getDataDir } = require("../runtime/paths");
const { buildPageRepresentation, buildPageRepresentationFromHTML } = require("./page-representation");
const turndownExtractor = require("./turndown-extractor");
const { resolveClickTarget, verifyClickEffect } = require("./click-target-resolver");
const { guardClick } = require("./web-dialog-intercept");
// [2026-12-12] Single launch owner: system-browser fallback when Playwright's bundled
// Chromium is not installed (see playwright-launch.js).
const { launchChromium } = require("./playwright-launch");

// ── Bounded-trail owner — the ONE place a swallowed failure becomes visible ───
// Every silent path used to spell this itself (checkpoint: a private bool +
// inline console.warn; 7 others: a prose comment). Fail-open: count + one warn,
// never a throw. Declared before its first user so no site can fork it again.
const _reaperFaults = new Map(); // label → { count, warned }
function _reaperFaultCount(label) {
  const f = _reaperFaults.get(label);
  return f ? f.count : 0;
}
function _reaperWarnOnce(label, message) {
  const fault = _reaperFaults.get(label) || { count: 0, warned: false };
  fault.count += 1;
  _reaperFaults.set(label, fault);
  if (fault.warned) return;
  fault.warned = true;
  console.warn(`[browser-reaper] ${message}`);
}

// ── Checkpoint helpers ────────────────────────────────────────────────────────
const CHECKPOINT_FILE = _path.join(getDataDir(), "browser-agent-session.json");

// [LaneB b32] silent-catch visibility: counter here, warn-once trail owned below
// by _reaperWarnOnce (fail-open semantics unchanged).
let _laneBCheckpointErrors = 0;

function saveCheckpoint(data) {
  try {
    const dir = _path.dirname(CHECKPOINT_FILE);
    if (!_fs.existsSync(dir)) _fs.mkdirSync(dir, { recursive: true });
    const payload = { ...data, updatedAt: new Date().toISOString() };
    _fs.writeFileSync(CHECKPOINT_FILE, JSON.stringify(payload, null, 2));
    return payload;
  } catch (e) {
    return null;
  }
}

function loadCheckpoint() {
  try {
    if (_fs.existsSync(CHECKPOINT_FILE)) {
      return JSON.parse(_fs.readFileSync(CHECKPOINT_FILE, "utf8"));
    }
  } catch (e) {
    /* intentional: corrupt checkpoint stays fail-open — state simply not restored */
    _laneBCheckpointErrors += 1;
    _reaperWarnOnce(
      "checkpoint-read",
      `[web-browser-agent-session] checkpoint read/parse failed — agent session state not restored: ${e && e.message}`,
    );
  }
  return null;
}

// Module-level callbacks (set by tool-executor via setBrowserAgentCallbacks — idempotent)
let _captchaCallback = null; // fn({ requestId, captchaType, url, message }) => Promise<bool>
let _getProfileCallback = null; // fn() => Promise<object>
let _getPriceMonitorsCallback = null; // fn() => Promise<array>
let _savePriceMonitorsCallback = null; // fn(monitors) => Promise<void>

function setBrowserAgentCallbacks({
  captchaCallback,
  getProfileCallback,
  getPriceMonitorsCallback,
  savePriceMonitorsCallback,
} = {}) {
  if (captchaCallback) _captchaCallback = captchaCallback;
  if (getProfileCallback) _getProfileCallback = getProfileCallback;
  if (getPriceMonitorsCallback) _getPriceMonitorsCallback = getPriceMonitorsCallback;
  if (savePriceMonitorsCallback) _savePriceMonitorsCallback = savePriceMonitorsCallback;
}

// ── Playwright lazy-load ──────────────────────────────────────────────────────
let _pw = null;
let _browser = null;
let _page = null;

async function getPlaywright() {
  if (_pw) return _pw;
  try {
    _pw = require("playwright");
    return _pw;
  } catch (e) {
    return null;
  }
}

// ── Orphan-browser reaper ─────────────────────────────────────────────────────
// ROOT CAUSE (2026-09-17): YOY crash/restart leaves Playwright "Chrome for
// Testing" processes orphaned (parent becomes launchd). Boss saw 91 zombies
// in the Dock. Fix: (1) on process exit, kill all browsers we own;
// (2) every 10 min, reap any "Chrome for Testing" process whose PPID is 1.
let _reaperTimer = null;

// ── Orphan sweep — ONE owner for every orphan class ──────────────────────────
// ROOT CAUSE of the shape this replaces: each orphan class carried its OWN
// ps/awk/kill loop AND its own error-counter pair, so a fix to one sweep never
// reached the other (the CDP tier stayed invisible for 1.5h — PID 67376).
// Classes are data now; the loop and the kill policy are owned here exactly once.
// The warn-once trail itself is the single owner declared at the top of this file.

const _ORPHAN_CLASSES = [
  {
    label: "Playwright browser",
    // macOS: zombie "Chrome for Testing" whose parent is launchd (PID 1).
    // Scope: only Playwright's test browser — never the user's real Chrome.
    ps: `ps -eo pid,ppid,comm | grep -i "Chrome for Testing" | awk '$2 == 1 {print $1}'`,
    parse: (line) => (/^\d+$/.test(line) ? { pid: parseInt(line, 10), cmdline: "" } : null),
    accept: () => true,
  },
  {
    // [R20-F001] CDP-tier orphans: chrome-headless-shell detached by a crashed
    // harness/session. EXEMPT the production CDP port (9222 / ports.cdp) —
    // cdp-browser.js keeps that browser alive ACROSS app restarts by design
    // (fast reconnect), so only non-production-port shells are reaped.
    label: "chrome-headless-shell",
    ps: `ps -eo pid,ppid,command | grep chrome-headless-shell | awk '$2 == 1'`,
    parse: (line) => {
      const m = line && line.match(/^\s*(\d+)\s+1\s+(.*)$/);
      return m ? { pid: parseInt(m[1], 10), cmdline: m[2] || "" } : null;
    },
    accept: (_pid, cmdline) => {
      const portMatch = cmdline.match(/--remote-debugging-port=(\d+)/);
      // No debugging port = not one of ours; production CDP port = persistent by design.
      if (!portMatch) return false;
      return parseInt(portMatch[1], 10) !== _cdpProdPortSafe();
    },
  },
];

function reapOrphanBrowsers() {
  const { execSync } = require("child_process");
  let killed = 0;
  for (const cls of _ORPHAN_CLASSES) {
    try {
      const out = execSync(cls.ps, { encoding: "utf8", timeout: 5000 }).trim();
      if (!out) continue;
      let n = 0;
      for (const line of out.split("\n")) {
        const hit = cls.parse(line);
        if (!hit || !cls.accept(hit.pid, hit.cmdline)) continue;
        try {
          process.kill(hit.pid, "SIGKILL");
          n++;
        } catch (e) {
          /* already gone — expected: SIGKILL races the process exit, nothing to recover */
        }
      }
      if (n > 0) {
        killed += n;
        console.log(`🧟 [browser-reaper] Reaped ${n} orphaned ${cls.label}(s)`);
      }
    } catch (e) {
      // One class failing must not hide the other — per-class boundary by
      // design: non-fatal, best-effort, the sweep keeps going.
      _reaperWarnOnce(cls.label, `orphan sweep failed for ${cls.label} — leftovers may accumulate: ${e && e.message}`);
    }
  }
  return killed;
}

// Resolve the production CDP port without hard-coding: cdp-browser owns the
// real config (ports.cdp, fallback 9222). Never throw from the reaper path.
function _cdpProdPortSafe() {
  try {
    const cdp = require("../tools/cdp-browser.js");
    const p = cdp && (cdp.CDP_PORT || cdp.getCDPPort);
    if (typeof p === "function") {
      const v = p();
      return Number(v) || 9222;
    }
    if (typeof p === "number") return p;
  } catch (e) {
    // best-effort, non-fatal: the reaper path stays fail-open; fall back to 9222.
    _reaperWarnOnce(
      "cdp-port",
      `cdp-browser port resolve failed — reaper falls back to 9222 (a non-default production CDP browser could be killed by mistake): ${e && e.message}`,
    );
  }
  return 9222;
}
function startOrphanReaper() {
  if (_reaperTimer) return;
  // Layer 1: process-exit hook — our browsers die with us (normal + crash signals)
  const closeQuietly = (browser) => {
    const swallowTeardown = (e) => _reaperWarnOnce("browser-close", `teardown failed — ${e && e.message}`);
    try {
      if (browser) browser.close().catch(swallowTeardown);
    } catch (e) {
      /* best-effort cleanup: browser is already tearing down — expected */ swallowTeardown(e);
    }
  };
  const killOurs = () => {
    closeQuietly(_agentBrowser);
    closeQuietly(_browser);
    reapOrphanBrowsers();
  };
  process.once("exit", killOurs);
  // ROOT CAUSE of the shape this replaces: this module called process.exit(0) on
  // SIGINT/SIGTERM, so a signal that MEANS "killed" reported success and skipped
  // every other owner's exit work. Clean up, then hand the signal back to the
  // default disposition — 130/143 semantics without this module owning the exit.
  const onSignal = (sig) => {
    killOurs();
    process.removeListener(sig, onSignal);
    process.kill(process.pid, sig);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("uncaughtException", () => {
    killOurs();
  });
  // Layer 2: periodic sweep — catches orphans from PREVIOUS crashed sessions
  // [W-audit interval-leaks] The stored handle was never released and not
  // unref'd: in any node-only path that requires this module (test runners,
  // scripts) the 10-min interval pinned the event loop for its full lifetime.
  // Guarded unref (same convention as scheduler health-family): the sweep
  // still runs while the process is alive, but never keeps it alive.
  _reaperTimer = setInterval(reapOrphanBrowsers, 10 * 60 * 1000);
  if (_reaperTimer && _reaperTimer.unref) _reaperTimer.unref();
  // Sweep once shortly after boot — cleans leftovers from the last crash
  const bootSweep = setTimeout(reapOrphanBrowsers, 30 * 1000);
  if (bootSweep && bootSweep.unref) bootSweep.unref();
}

async function getPage() {
  const pw = await getPlaywright();
  if (!pw) return null;
  // [P1-2 UNIFIED BROWSER] If a visible agent session is alive, reuse its page
  // so read-only tools (web_navigate / web_get_text / web_extract_links …)
  // operate in the SAME window the user already sees — one browser on screen,
  // never two. Falls back silently to the invisible singleton when no agent
  // session exists (quick read-only fetches stay headless by design).
  try {
    _adoptGlobalAgent();
    if (_agentPage && !_agentPage.isClosed && !_agentPage.isClosed()) {
      return _agentPage;
    }
  } catch (e) {
    /* intentional: adoption is optional — fall through to headless singleton */
    _reaperWarnOnce("agent-adopt", `adoption skipped — headless singleton: ${e && e.message}`);
  }
  if (!_browser) {
    _browser = await launchChromium(pw, { headless: true });
  }
  if (!_page || _page.isClosed()) {
    // [P1-1] The headless singleton is invisible to the user, so the governor
    // has no visible tab to arbitrate — but the creation is still AUDITED so
    // the trail can answer "邊個 lane 開咗呢個 page" for headless reads too.
    _page = await require("./lane-governor").createTracked(_browser, {
      lane: "headless_read",
      wantUrl: null,
      why: "headless read-only singleton getPage",
    });
  }
  return _page;
}

// ── Privacy sanitiser — strip password field values before any storage or AI delivery ──

// ════════════════════════════════════════════════════════════════════════════════
// BROWSER AGENT — Privacy-safe headed browser automation (web_agent_*)
// Uses browser-privacy-filter.js to ensure passwords/cards are never read.
// ════════════════════════════════════════════════════════════════════════════════

// Agent session state (one active session at a time per YOY instance)
let _agentBrowser = null; // Playwright Browser object
let _agentPage = null; // Playwright Page object
let _agentTier = null; // 'isolated' | 'live'
let _agentUrl = null; // current page URL
let _agentCdpUrl = null; // CDP endpoint if tier=live

// ── Global singleton state (defence against duplicate browser windows) ────────
// If this module is ever instantiated twice (reload, two require paths), the
// module-level vars above would each hold their own browser — the classic cause
// of "a new browser window on every call". These helpers adopt/sync a single
// process-wide session so only ONE agent window can ever exist.
function _globalAgentState() {
  if (!globalThis.__YOY_WEB_AGENT__) {
    globalThis.__YOY_WEB_AGENT__ = { browser: null, page: null, tier: null, url: null, cdpUrl: null };
  }
  return globalThis.__YOY_WEB_AGENT__;
}

function _adoptGlobalAgent() {
  const g = _globalAgentState();
  if (!_agentBrowser && g.browser) {
    _agentBrowser = g.browser;
    _agentPage = g.page;
    _agentTier = g.tier;
    _agentUrl = g.url;
    _agentCdpUrl = g.cdpUrl;
  }
  return g;
}

function _syncGlobalAgent() {
  const g = _globalAgentState();
  g.browser = _agentBrowser;
  g.page = _agentPage;
  g.tier = _agentTier;
  g.url = _agentUrl;
  g.cdpUrl = _agentCdpUrl;
  return g;
}

function _isBrowserAlive(b) {
  try {
    return !!b && (typeof b.isConnected !== "function" || b.isConnected());
  } catch (e) {
    return false;
  }
}

// Reuse an existing tab, else add a TAB to the existing window.
// A new window (newContext) is only ever created when no context exists at all.
//
// [P1-4 G3 2026-11-07] LANE GOVERNOR — this used to grab pages[0] blindly: no
// same-origin preference, no blank-tab reuse, no audit trail. Now the web_agent
// lane asks the SAME TabGovernor every other lane asks (L0 identity → L1
// same-origin → L2 blank → L3 create). Fail-open: any error (or kill switch
// YOY_DISABLE_LANE_GOVERNOR=1) falls through to the original pick-first logic,
// so behaviour can only improve, never break. Cross-lane hits (a Safari or
// Firefox tab id) can never resolve here — the byId map only holds this
// browser's own pages — which enforces the no-cross-app-drive rule for free.
async function _getAgentPageFromBrowser(browser, wantUrl) {
  try {
    const laneGov = require("./lane-governor");
    const byId = new Map();
    const listing = [];
    let i = 0;
    for (const c of browser.contexts()) {
      for (const p of c.pages()) {
        const id = "pw-agent-" + i++;
        let u = "";
        try {
          u = p.url() || "";
        } catch {
          /* page closed mid-enumeration — safe to ignore, url falls back to about:blank */
          _reaperWarnOnce("tab-url-enum", "closed mid-enumeration — url falls back to about:blank");
        }
        byId.set(id, p);
        listing.push({ id, url: u || "about:blank", title: "", type: "page", browser: "chromium" });
      }
    }
    const d = laneGov.decide({
      lane: "web_agent",
      wantUrl: wantUrl || null,
      tabs: listing,
      why: "getAgentPage",
    });
    if (d && d.governed && (d.action === "reuse-tab" || d.action === "reuse-blank")) {
      const hit = byId.get(d.tabId);
      if (hit && !(hit.isClosed && hit.isClosed())) {
        laneGov.auditReuse({ lane: "web_agent", wantUrl, tabId: d.tabId });
        return hit;
      }
    }
    if (d && d.governed) {
      laneGov.auditCreate({ lane: "web_agent", wantUrl, why: "no reusable tab in agent browser", decision: d });
    }
  } catch {
    /* non-fatal: tab governor unavailable — fail-open to the legacy pick below */
    _reaperWarnOnce("tab-governor", "tab governor unavailable — fail-open to legacy pick");
  }
  const ctxs = browser.contexts();
  for (const c of ctxs) {
    const pages = c.pages();
    // [P1-4] skip closed pages — a stale closed page must never be picked
    for (const p of pages) {
      if (!p.isClosed || !p.isClosed()) return p;
    }
  }
  // [P1-1] Even the ungoverned fallback creates are tagged — the audit trail
  // must never contain an anonymous newPage.
  let _gov = null;
  try {
    _gov = require("./lane-governor");
  } catch {
    /* optional dependency: governor unavailable — fail-open to plain newPage below */
    _reaperWarnOnce("governor-optional", "governor unavailable — fail-open to plain newPage");
  }
  if (ctxs.length > 0) {
    const c0 = ctxs[0];
    return _gov && _gov.createTracked
      ? await _gov.createTracked(c0, { lane: "web_agent", wantUrl, why: "governor fallback — no reusable tab" })
      : await c0.newPage();
  }
  const ctx = await browser.newContext();
  return _gov && _gov.createTracked
    ? await _gov.createTracked(ctx, { lane: "web_agent", wantUrl, why: "governor fallback — first context" })
    : await ctx.newPage();
}

// Lazy-load privacy filter
function getPrivacyFilter() {
  return require("./browser-privacy-filter");
}

// Check if Playwright is available
async function getPlaywrightForAgent() {
  try {
    return require("playwright");
  } catch (e) {
    return null;
  }
}

const PLAYWRIGHT_MISSING = {
  ok: false,
  error:
    "Browser Agent requires Playwright. Install with:\n  npm install playwright\n  npx playwright install chromium\nThen restart YOY.",
};

const NO_AGENT_SESSION = {
  ok: false,
  error: "No browser agent session active. Call web_agent_start first.",
};

// ── Self-Healing Selector Engine ─────────────────────────────────────────────
// When a selector fails (site changed, dynamic ids, A/B layouts), instead of
// returning a blind error, we search the live DOM for the BEST matching element
// and retry once automatically. Zero LLM cost, zero extra deps — pure DOM
// analysis. Concept adapted from Stagehand's self-healing, made deterministic.
//
// Session-level cache: once a selector is healed, future clicks on the original
// selector resolve instantly to the healed one.

const _healedSelectors = new Map(); // failedSel → healedSel (per agent session)

function _resetSelectorHealCache() {
  _healedSelectors.clear();
}

/**
 * _healSelector — find the best DOM candidate matching a failed selector.
 * Returns { candidates: [{ selector, score, tag, text }], best }
 */
async function _healSelector(page, failedSelector, label = "") {
  try {
    const result = await page.evaluate(
      (sel, lbl) => {
        // The four helpers below are declared INSIDE this arrow on purpose:
        // page.evaluate serializes the arrow into the page, so module-scope
        // helpers would be ReferenceErrors in the browser. Each helper owns
        // one concern; bodies are verbatim relocations of the inline code
        // (debt row 4.0 web-browser-agent-session.js:456, CC 42 -> thin).

        // Owner 1: parse what the failed selector was targeting.
        const parseTarget = (s) => {
          const target = { tag: null, id: null, classes: [], text: null };
          const idMatch = s.match(/^#([\w-]+)$/);
          if (idMatch) target.id = idMatch[1];
          const tagMatch = s.match(/^([a-z][a-z0-9]*)/i);
          if (tagMatch && !s.startsWith("#") && !s.startsWith(".") && !s.startsWith("text="))
            target.tag = tagMatch[1].toLowerCase();
          const classMatches = s.match(/\.([\w-]+)/g);
          if (classMatches) target.classes = classMatches.map((c) => c.slice(1));
          const textMatch = s.match(/^text=(.+)$/);
          if (textMatch) target.text = textMatch[1].toLowerCase();
          return target;
        };

        // Owner 2: a node's best-effort click text.
        const nodeText = (n) => (n.innerText || n.value || n.getAttribute("aria-label") || "").trim().slice(0, 60);

        // Owner 3: the 6 scoring rules (label text, target text, id, class
        // overlap, tag, viewport) — weights verbatim.
        const scoreNode = (n, rect, text, tag, target, label) => {
          let score = 0;
          // 1. Text match with label (strongest signal — label is gold)
          if (label && text) {
            const l = label.toLowerCase();
            const t = text.toLowerCase();
            if (t === l)
              score += 60; // exact label match alone qualifies for auto-heal
            else if (t.includes(l) || l.includes(t)) score += 35;
            else if (l.split(/\s+/).some((w) => w.length > 3 && t.includes(w))) score += 20;
          }
          // 2. Text match with failed text= selector
          if (target.text && text && text.toLowerCase().includes(target.text)) score += 30;
          // 3. ID match
          const id = n.id || null;
          if (target.id && id === target.id) score += 40;
          else if (target.id && id && (id.includes(target.id) || target.id.includes(id))) score += 25;
          // 4. Class overlap
          const classes = Array.from(n.classList || []);
          if (target.classes.length && classes.length) {
            const overlap = target.classes.filter((c) => classes.includes(c)).length;
            score += Math.min(overlap * 10, 30);
          }
          // 5. Same tag
          if (target.tag && tag === target.tag) score += 10;
          // 6. In viewport bonus
          if (rect.top >= 0 && rect.bottom <= window.innerHeight) score += 5;
          return score;
        };

        // Owner 4: build a stable selector for one candidate node.
        const candidateSelector = (n, text, tag) => {
          const id = n.id || null;
          if (id) return `#${id}`;
          if (n.getAttribute("data-testid")) return `[data-testid="${n.getAttribute("data-testid")}"]`;
          if (text) return `text=${text.slice(0, 40)}`;
          return `${tag}:nth-of-type(${1 + Array.from(n.parentNode.children).indexOf(n)})`;
        };

        // Collect all visible clickable elements, score, keep the top 5.
        const nodes = Array.from(
          document.querySelectorAll(
            'a, button, input[type="button"], input[type="submit"], [role="button"], [onclick], select, summary',
          ),
        );
        const target = parseTarget(sel);
        const candidates = [];
        for (const n of nodes) {
          // Must be visible
          const rect = n.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const style = window.getComputedStyle(n);
          if (style.display === "none" || style.visibility === "hidden") continue;

          const tag = n.tagName.toLowerCase();
          const text = nodeText(n);
          const score = scoreNode(n, rect, text, tag, target, lbl);
          if (score <= 0) continue;

          candidates.push({ selector: candidateSelector(n, text, tag), score, tag, text: text || null });
        }

        candidates.sort((a, b) => b.score - a.score);
        return { candidates: candidates.slice(0, 5), best: candidates[0] || null };
      },
      failedSelector,
      label,
    );
    return result;
  } catch {
    return { candidates: [], best: null };
  }
}

/**
 * _clickWithHeal — click with automatic self-healing retry.
 * 1. Check heal cache (previously healed mapping) → instant redirect
 * 2. Try original selector
 * 3. On failure → _healSelector finds best candidate → retry once
 * 4. Success → cache mapping + return with healed metadata
 * 5. Still failing → return error WITH candidates (informed retry for LLM)
 */
async function _clickWithHeal(page, selector, label = "", timeoutMs = 8000) {
  // 0. Obstruction pre-flight — a modal covering the page makes any click
  //    below it invisible-but-blocking. Before this guard the failure fell
  //    through to _healSelector, which scored the dialog own look-alike
  //    buttons and stalled the run (Google Ads "Save filter as new custom
  //    view"). Now the caller gets the dialog described instead of a guess.
  try {
    const guard = await guardClick(page, selector);
    if (guard.blocked) {
      return {
        ok: false,
        blockedBy: "dialog",
        error: `Click on "${selector}" is blocked by an open dialog`,
        dialogs: guard.dialogs,
        dialogNotice: guard.notice,
        resolution: guard.resolution,
        hint:
          "A modal is covering the page. Do NOT retry this selector. " +
          "Act INSIDE the dialog (see dialogNotice) or close it first.",
      };
    }
  } catch (e) {
    // Non-fatal: obstruction probing must never break a working click.
    // (w1116 ratchet: comment-only catch reads as EMPTY — route through the
    // file's single bounded-trail owner so the swallow is counted + visible once.)
    _reaperWarnOnce(
      "dialog-guard",
      `[web-browser-agent-session] obstruction probe failed — click proceeds unguarded: ${e && e.message}`,
    );
  }

  // 1. Heal cache fast-path
  const cached = _healedSelectors.get(selector);
  if (cached) {
    try {
      await page.click(cached, { timeout: 4000 });
      return { ok: true, selector: cached, healedFrom: selector, via: "cache" };
    } catch {
      // expected: stale heal-cache entry — drop it and let the original selector try
      _healedSelectors.delete(selector);
    }
  }

  // 2. Original attempt — SCOPED + VERIFIED (never click the first DOM match blind)
  // ROOT CAUSE (2026-11-18): page.click("text=Save") resolved to the toolbar's
  // "Save filters as new custom view" instead of the Save button inside the open
  // drawer, and still returned ok:true — so the caller retried forever.
  // resolveClickTarget scopes to the open dialog, reports ambiguity instead of
  // guessing, and verifyClickEffect proves the click actually changed something.
  try {
    const target = await resolveClickTarget(page, selector, { timeoutMs });
    if (!target.ok) return target;
    await target.locator.click({ timeout: timeoutMs });
    const verified = await verifyClickEffect(page, target.signature);
    return {
      ok: true,
      selector,
      scope: target.scope,
      verified,
      ...(verified
        ? {}
        : {
            warning:
              "Click landed but the page did not change — the element may have been the wrong target, or this action needs a different control. Re-read state (web_get_text / screenshot) before retrying; do NOT loop on the same selector.",
          }),
    };
  } catch (originalErr) {
    // 3. Self-heal
    const { candidates, best } = await _healSelector(page, selector, label);
    if (best && best.score >= 60) {
      try {
        await page.click(best.selector, { timeout: 5000 });
        _healedSelectors.set(selector, best.selector);
        return {
          ok: true,
          selector: best.selector,
          healedFrom: selector,
          healedScore: best.score,
          via: "self-heal",
        };
      } catch (e) {
        /* intentional: fall through to the informed error returned to the caller */
        _reaperWarnOnce("self-heal", `healed click failed — informed error: ${e && e.message}`);
      }
    }
    // 3b. [BU-gap U4] AX-tree fallback — BU grounds clicks through the
    // accessibility tree when DOM selectors miss. One bounded label-driven
    // attempt AFTER self-heal fails, BEFORE giving up. Additive: failures
    // merge into the existing informed error; nothing above changes.
    let axCandidatesForCaller = null;
    try {
      const { axResolveClickTarget } = require("./ax-tree-resolver");
      if (label && typeof axResolveClickTarget === "function") {
        const axr = await axResolveClickTarget(page, { label });
        if (axr && axr.ok && axr.clicked) {
          return {
            ok: true,
            selector: axr.selector,
            healedFrom: selector,
            axRole: axr.role,
            axName: axr.name,
            via: "ax-tree",
          };
        }
        if (axr && Array.isArray(axr.candidates) && axr.candidates.length) {
          axCandidatesForCaller = axr.candidates;
        }
      }
    } catch (e) {
      _reaperWarnOnce(
        "ax-fallback",
        `[web-browser-agent-session] AX-tree fallback failed (non-fatal): ${e && e.message}`,
      );
    }
    // 4. Informed failure — give the LLM candidates instead of a blind error
    return {
      ok: false,
      error: `Click failed on "${selector}": ${originalErr.message}`,
      healCandidates: candidates.length
        ? candidates.map((c) => ({ selector: c.selector, score: c.score, text: c.text }))
        : undefined,
      axCandidates: axCandidatesForCaller || undefined,
      hint:
        candidates.length || (axCandidatesForCaller && axCandidatesForCaller.length)
          ? "Self-heal could not auto-match. Top similar elements listed in healCandidates/axCandidates — retry with one of those selectors."
          : "No similar clickable elements found. Take a screenshot (web_agent_screenshot) and re-identify the target.",
    };
  }
}

// ─── [C82] S state accessor ─────────────────────────────────────────────────
// C80 lesson: CommonJS module.exports snapshots let values at require time, so
// two files both requiring this module each see their own frozen null copies.
// Solution: expose the mutables behind getter/setters on one shared object.
// Read:  S._agentPage        Write: S._agentPage = value
const S = {
  get _captchaCallback() {
    return _captchaCallback;
  },
  set _captchaCallback(v) {
    _captchaCallback = v;
  },
  get _getProfileCallback() {
    return _getProfileCallback;
  },
  set _getProfileCallback(v) {
    _getProfileCallback = v;
  },
  get _getPriceMonitorsCallback() {
    return _getPriceMonitorsCallback;
  },
  set _getPriceMonitorsCallback(v) {
    _getPriceMonitorsCallback = v;
  },
  get _savePriceMonitorsCallback() {
    return _savePriceMonitorsCallback;
  },
  set _savePriceMonitorsCallback(v) {
    _savePriceMonitorsCallback = v;
  },
  get _agentBrowser() {
    return _agentBrowser;
  },
  set _agentBrowser(v) {
    _agentBrowser = v;
  },
  get _agentPage() {
    return _agentPage;
  },
  set _agentPage(v) {
    _agentPage = v;
  },
  get _agentTier() {
    return _agentTier;
  },
  set _agentTier(v) {
    _agentTier = v;
  },
  get _agentUrl() {
    return _agentUrl;
  },
  set _agentUrl(v) {
    _agentUrl = v;
  },
  get _agentCdpUrl() {
    return _agentCdpUrl;
  },
  set _agentCdpUrl(v) {
    _agentCdpUrl = v;
  },
};

module.exports = {
  _cdpProdPortSafe, // [LaneB b32] test seam (internal helper already underscore-conv)
  // [LaneB b32] test seam — silent-catch counters (see §5 convention)
  __laneBCounters: () => ({
    checkpointErrors: _laneBCheckpointErrors,
    reapErrors: _reaperFaultCount("Playwright browser"),
    shellReapErrors: _reaperFaultCount("chrome-headless-shell"),
    cdpPortResolveFailures: _reaperFaultCount("cdp-port"),
  }),

  S,
  NO_AGENT_SESSION,
  setBrowserAgentCallbacks,
  startOrphanReaper,
  getPage,

  getPlaywrightForAgent,
  getPrivacyFilter,
  saveCheckpoint,
  loadCheckpoint,
  reapOrphanBrowsers,

  _adoptGlobalAgent,
  _syncGlobalAgent,
  _isBrowserAlive,
  _getAgentPageFromBrowser,
  _resetSelectorHealCache,

  _clickWithHeal,
  PLAYWRIGHT_MISSING,
};
