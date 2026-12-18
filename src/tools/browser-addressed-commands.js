/**
 * YOY Browser — targetId-addressed commands (p28-u006, ported to macOS p29-u004) [PLATFORM: CROSS-PLATFORM - pure CDP, zero platform API]
 *
 * The control layer on top of the sensor (u004) + enrichment (u005):
 * resolve WHICH tab to act on, then send ONE CDP command to exactly that tab.
 *
 *   resolveTarget(report, selector) -> { browser, tab } | { error, candidates }
 *     selector: { targetId } | { browser, title|url|index } | "chrome#2" |
 *               "targetId:<id>" | plain title/url substring
 *
 *   executeCommand(browser, tab, cmd, opts)
 *     navigate | click | type | evaluate | screenshot | activate | close
 *     - close is DESTRUCTIVE: refused unless opts.allowDestructive === true
 *     - never spawns/kills browser processes; never touches other tabs
 *
 * Transport is injected (sendToTab / sendToBrowser) so the whole layer is
 * unit-testable without a live browser, mirroring u004/u005 house style.
 */

/* ─────────────────────── 1. TARGET RESOLUTION ─────────────────────── */

// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const { defaultThumbDir } = require("./browser-thumb-dir");

function normaliseSelector(selector) {
  if (selector == null) return null;
  if (typeof selector === "string") {
    const s = selector.trim();
    const ordinal = s.match(/^([A-Za-z]+)#(\d+)$/); // "chrome#2"
    if (ordinal) return { browser: ordinal[1].toLowerCase(), index: Number(ordinal[2]) };
    const byId = s.match(/^targetId:(.+)$/);
    if (byId) return { targetId: byId[1] };
    return { substring: s };
  }
  if (typeof selector === "object") return selector;
  return null;
}

/** Case-insensitive substring match against a possibly-null field. */
function _has(x, q) {
  return String(x || "")
    .toLowerCase()
    .includes(q);
}

/**
 * Single owner for selector-miss envelopes: ONE hit resolves directly; several
 * hits ask for a narrower selector; zero hits falls back to `miss` verbatim.
 * (Was hand-copied across the title/url/substring branches — they had drifted.)
 */
function _selResult(hits, pool, plural, miss) {
  if (hits.length === 1) return hits[0];
  return {
    error: hits.length ? `${plural} matched ${hits.length} tabs — narrow it` : miss,
    candidates: (hits.length ? hits : pool).map(describe),
  };
}

/**
 * Pure: find ONE tab in a sensor report. Ambiguity = error with candidates.
 */
function resolveTarget(report, selector) {
  const sel = normaliseSelector(selector);
  const r = report || {};
  const browsers = Array.isArray(r.browsers) ? r.browsers : [];
  const allTabs = [];
  for (const b of browsers) for (const t of b.tabs || []) allTabs.push({ browser: b, tab: t });

  if (!sel) return { error: "no selector given", candidates: allTabs.map(describe) };
  if (!allTabs.length) return { error: "no tabs known to the sensor", candidates: [] };

  if (sel.targetId) {
    const hit = allTabs.find((x) => x.tab.targetId === sel.targetId);
    return hit || { error: `no tab with targetId ${sel.targetId}`, candidates: allTabs.map(describe) };
  }

  let pool = allTabs;
  if (sel.browser) {
    const wanted = String(sel.browser).toLowerCase();
    pool = allTabs.filter((x) => x.browser.name.toLowerCase().includes(wanted));
    if (!pool.length) return { error: `no browser matching "${sel.browser}"`, candidates: allTabs.map(describe) };
  }
  if (typeof sel.index === "number") {
    const hit = pool[sel.index - 1]; // 1-based
    return (
      hit || { error: `index ${sel.index} out of range (${pool.length} tabs in pool)`, candidates: pool.map(describe) }
    );
  }
  if (sel.title) {
    const q = String(sel.title).toLowerCase();
    const hits = pool.filter((x) => _has(x.tab.title, q));
    return _selResult(hits, pool, `title "${sel.title}"`, `no tab titled ~"${sel.title}"`);
  }
  if (sel.url) {
    const q = String(sel.url).toLowerCase();
    const hits = pool.filter((x) => _has(x.tab.url, q));
    return _selResult(hits, pool, `url "${sel.url}"`, `no tab with url ~"${sel.url}"`);
  }
  if (sel.substring) {
    const q = String(sel.substring).toLowerCase();
    const hits = pool.filter((x) => _has(x.tab.title, q) || _has(x.tab.url, q));
    return _selResult(hits, pool, `"${sel.substring}"`, `nothing matches "${sel.substring}"`);
  }
  return { error: "selector had no usable field", candidates: allTabs.map(describe) };
}

function describe(x) {
  return {
    browser: x.browser.name,
    port: x.browser.debugPort,
    targetId: x.tab.targetId,
    title: x.tab.title,
    url: x.tab.url,
  };
}

/* ─────────────────────── 2. COMMAND EXECUTION ─────────────────────── */

const DESTRUCTIVE = new Set(["close"]);

function buildTabMessage(cmd, params) {
  switch (cmd) {
    case "navigate":
      return { method: "Page.navigate", params: { url: params.url } };
    case "evaluate":
      return {
        method: "Runtime.evaluate",
        params: { expression: params.expression, returnByValue: true, awaitPromise: true },
      };
    case "click":
      return {
        method: "Runtime.evaluate",
        params: {
          expression: `(() => { const el = document.querySelector(${JSON.stringify(params.selector)}); if (!el) return {clicked:false, reason:"not found"}; el.click(); return {clicked:true}; })()`,
          returnByValue: true,
        },
      };
    case "type":
      return {
        method: "Runtime.evaluate",
        params: {
          expression: `(() => { const el = document.querySelector(${JSON.stringify(params.selector)}); if (!el) return {typed:false, reason:"not found"}; el.focus(); el.value = ${JSON.stringify(params.text)}; el.dispatchEvent(new Event("input", {bubbles:true})); return {typed:true}; })()`,
          returnByValue: true,
        },
      };
    case "screenshot":
      return { method: "Page.captureScreenshot", params: { format: "jpeg", quality: 60 } };
    default:
      return null;
  }
}

function buildBrowserMessage(cmd, params, targetId) {
  if (cmd === "activate") return { method: "Target.activateTarget", params: { targetId } };
  if (cmd === "close") return { method: "Target.closeTarget", params: { targetId } };
  return null;
}

/** (e && e.message) || String(e) — single owner for thrown-value text. */
function _errText(e) {
  return (e && e.message) || String(e);
}

/**
 * activate/close are browser-level CDP commands (Target.*), not tab-level.
 * Returns the fully-shaped response envelope, or null when `cmd` is tab-level
 * so the caller falls through to buildTabMessage.
 */
async function _sendBrowserLevel(browser, tab, cmd, params, opts, out) {
  if (cmd !== "activate" && cmd !== "close") return null;
  const send = opts.sendToBrowser;
  if (typeof send !== "function") return { ...out, error: "sendToBrowser transport not wired" };
  const res = await send(browser, buildBrowserMessage(cmd, params, tab.targetId));
  return {
    ...out,
    ok: !res || res.error ? false : true,
    result: res && res.result ? res.result : null,
    error: res && res.error ? res.error : undefined,
  };
}

/**
 * evaluate/click/type all come back as Runtime.evaluate payloads: surface
 * page-thrown exceptions first, then the click/type failure sentinels.
 */
function _evalResult(payload, out) {
  const ex = payload.result || {};
  if (payload.exceptionDetails)
    return {
      ...out,
      error: (payload.exceptionDetails.exception && payload.exceptionDetails.exception.description) || "page threw",
    };
  const v = ex.value;
  if (v && v.clicked === false) return { ...out, error: `click failed: ${v.reason}` };
  if (v && v.typed === false) return { ...out, error: `type failed: ${v.reason}` };
  return { ...out, ok: true, result: v };
}

/**
 * screenshot: persist the thumb; a blank one (<200B) is deleted AND reported.
 */
function _saveScreenshot(tab, payload, opts, out) {
  const fs = require("fs");
  const path = require("path");
  const dir = opts.thumbDir || defaultThumbDir();
  fs.mkdirSync(dir, { recursive: true });
  const safe =
    String(tab.targetId || "tab")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 24) || "tab";
  const p = path.join(dir, `cmd-${Date.now()}-${safe}.jpg`);
  fs.writeFileSync(p, Buffer.from(payload.data || "", "base64"));
  if (fs.statSync(p).size < 200) {
    try {
      fs.unlinkSync(p);
    } catch (_) {
      /* intentional: best-effort cleanup — unlink of a blank screenshot thumb must not mask the "blank screenshot" error returned below */
    }
    return { ...out, error: "blank screenshot" };
  }
  return { ...out, ok: true, result: { path: p } };
}

/**
 * Map one answered tab-level CDP payload to the caller envelope.
 */
function _tabPayloadResult(cmd, params, payload, tab, opts, out) {
  if (cmd === "navigate") {
    if (payload.errorText) return { ...out, error: payload.errorText };
    return { ...out, ok: true, result: { url: payload.url || params.url } };
  }
  if (cmd === "evaluate" || cmd === "click" || cmd === "type") return _evalResult(payload, out);
  if (cmd === "screenshot") return _saveScreenshot(tab, payload, opts, out);
  return { ...out, error: "unhandled" };
}

/**
 * Execute one command against one resolved tab.
 * opts: { sendToTab(port,targetId,msg), sendToBrowser(browser,msg), allowDestructive, thumbDir }
 * Returns { ok, ...payload } — never throws.
 */
async function executeCommand(browser, tab, cmd, params = {}, opts = {}) {
  const out = { ok: false, cmd, targetId: tab && tab.targetId };
  try {
    if (!browser || !tab) return { ...out, error: "resolve a target first" };

    if (DESTRUCTIVE.has(cmd) && opts.allowDestructive !== true) {
      return { ...out, error: `command "${cmd}" is destructive — pass allowDestructive:true` };
    }

    const browserLevel = await _sendBrowserLevel(browser, tab, cmd, params, opts, out);
    if (browserLevel) return browserLevel;

    const msg = buildTabMessage(cmd, params);
    if (!msg)
      return { ...out, error: `unknown command "${cmd}" (navigate|click|type|evaluate|screenshot|activate|close)` };
    if (typeof opts.sendToTab !== "function") return { ...out, error: "sendToTab transport not wired" };

    // [U7 wiring 2026-11-29] the sendToTab funnel guards every Runtime.evaluate
    // message-builder (evaluate/click/type) via one wrap — navigate/screenshot pass
    // through the same race, harmless: they return fast or fail by their own errors.
    const res =
      msg && msg.method === "Runtime.evaluate"
        ? await withEvaluateTimeout(async () => opts.sendToTab(browser.debugPort, tab.targetId, msg), {
            label: "browser-addressed-commands:258",
          })
        : await opts.sendToTab(browser.debugPort, tab.targetId, msg);
    if (res && res.error) return { ...out, error: res.error };

    return _tabPayloadResult(cmd, params, (res && res.result) || {}, tab, opts, out);
  } catch (e) {
    return { ...out, error: _errText(e) };
  }
}

/* ───────────── 3. PRODUCTION TRANSPORTS (ws, lazy-required) ───────── */

function makeWsTransports(timeoutMs = 6000) {
  const sendOverWs = (url, msg) =>
    new Promise((resolve) => {
      let WebSocket;
      try {
        WebSocket = require("ws");
      } catch (_) {
        return resolve({ error: "ws module unavailable" });
      }
      let ws;
      let settled = false;
      const done = (r) => {
        if (settled) return;
        settled = true;
        try {
          if (ws) ws.close();
        } catch (_) {
          /* intentional: best-effort cleanup — socket may already be dead/closed; the settled promise result is the source of truth */
        }
        resolve(r);
      };
      const timer = setTimeout(() => done({ error: `timeout ${timeoutMs}ms` }), timeoutMs);
      if (timer.unref) timer.unref();
      try {
        ws = new WebSocket(url, { handshakeTimeout: timeoutMs });
      } catch (e) {
        clearTimeout(timer);
        return resolve({ error: (e && e.message) || "ws open failed" });
      }
      ws.on("open", () => {
        try {
          ws.send(JSON.stringify({ id: 1, ...msg }));
        } catch (e) {
          clearTimeout(timer);
          done({ error: "send failed" });
        }
      });
      ws.on("message", (raw) => {
        let m;
        try {
          m = JSON.parse(String(raw));
        } catch (_) {
          return;
        }
        if (m && m.id === 1) {
          clearTimeout(timer);
          done(m.error ? { error: m.error.message } : { result: m.result });
        }
      });
      ws.on("error", (e) => {
        clearTimeout(timer);
        done({ error: (e && e.message) || "ws error" });
      });
      ws.on("close", () => {
        clearTimeout(timer);
        done({ error: "ws closed before reply" });
      });
    });

  return {
    async sendToTab(port, targetId, msg) {
      return sendOverWs(`ws://127.0.0.1:${port}/devtools/page/${encodeURIComponent(targetId)}`, msg);
    },
    async sendToBrowser(browser, msg) {
      if (!browser.wsUrl) return { error: "browser has no wsUrl (not CDP-reachable)" };
      return sendOverWs(browser.wsUrl, msg);
    },
  };
}

module.exports = { resolveTarget, executeCommand, makeWsTransports, buildTabMessage, buildBrowserMessage, DESTRUCTIVE };
