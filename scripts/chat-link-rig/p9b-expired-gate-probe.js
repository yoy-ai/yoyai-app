#!/usr/bin/env node
/**
 * W220 / P9-2 probe — "expired persisted invite = dead end" (D2 + part of D3)
 *
 * WHY: W219 measured that a returning visit with only `?room=` re-shows the invite
 * gate with a re-started countdown (D2). Static reading of the code says the far
 * worse case is one step later: when the persisted invite is ALREADY EXPIRED,
 * `_startExpiryCountdown()` clears the invite, shows `#cg-expired`, and does NOT
 * call connect(). Since `window.__yoyRequestNewInvite()` only sends when
 * `ws.readyState === OPEN` and connect() is what opens ws, the user lands on a
 * screen whose only button asks for a new QR code over a socket that was never
 * opened. Boss's report ("QR scan -> no follow-up", "connect keeps failing") is
 * exactly this shape, so we measure it instead of arguing about it.
 *
 * HOW (hermetic): serves the REAL deploy/chat-web/ bytes from 127.0.0.1 and stubs
 * `WebSocket` with a recorder that never dials. The stub is deliberate: the
 * question is "was connect() reached at all?", not "what did the relay say".
 * Every arm's instrument is checked by arm C (control) — if arm C does not
 * register a ws attempt after tapping Connect, the instrument is broken and the
 * whole run is void.
 *
 * Usage: node scripts/chat-link-rig/p9b-expired-gate-probe.js [--out <path>]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const WEB_DIR = process.env.P9B_WEB_DIR
  ? path.resolve(process.env.P9B_WEB_DIR)
  : path.resolve(__dirname, '../../deploy/chat-web');
const OUT = (() => {
  const i = process.argv.indexOf('--out');
  return i > -1 ? process.argv[i + 1] : null;
})();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      const file = path.join(WEB_DIR, rel);
      if (!file.startsWith(WEB_DIR)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      fs.readFile(file, (err, buf) => {
        if (err) {
          res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
          return;
        }
        res.writeHead(200, {
          'content-type': MIME[path.extname(file)] || 'application/octet-stream',
          // Match the header fix under test in C9: never let the probe itself
          // prove staleness. Local only.
          'cache-control': 'no-cache',
          'service-worker-allowed': '/',
        });
        res.end(buf);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

// Records every `new WebSocket()` call and never dials. Readiness stays CONNECTING
// forever, which is exactly what "connect() was never called" vs "called" looks like.
const WS_STUB = `
(() => {
  window.__wsAttempts = [];
  window.__wsSends = [];
  const Real = window.WebSocket;
  function FakeWS(url) {
    const self = this;
    window.__wsAttempts.push({ url: String(url), t: Date.now() });
    this.url = url;
    this.readyState = 0; // CONNECTING, then opens shortly so onopen-driven paths run
    this.send = (d) => { window.__wsSends.push(String(d).slice(0, 120)); };
    this.close = () => { self.readyState = 3; };
    this.addEventListener = () => {};
    this.removeEventListener = () => {};
    setTimeout(() => {
      self.readyState = 1;
      if (typeof self.onopen === 'function') { try { self.onopen({}); } catch (_) {} }
    }, 120);
  }
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
  FakeWS.prototype.CONNECTING = 0; FakeWS.prototype.OPEN = 1;
  FakeWS.prototype.CLOSING = 2; FakeWS.prototype.CLOSED = 3;
  window.WebSocket = FakeWS;
})();
`;

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

async function snapshot(page) {
  return page.evaluate(() => {
    const el = (id) => document.getElementById(id);
    const vis = (id) => {
      const n = el(id);
      if (!n) return 'MISSING';
      // Rect-based: a child of a display:none ancestor reports its OWN display
      // value, which is how probe v1 wrongly reported cg-connect-btn as visible
      // while its parent #cg-active was hidden. Rects cannot be fooled that way.
      const r = n.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return 'hidden';
      let p = n;
      while (p && p !== document.body) {
        if (getComputedStyle(p).display === 'none' || getComputedStyle(p).visibility === 'hidden') return 'hidden';
        p = p.parentElement;
      }
      return 'visible';
    };
    return {
      gate: vis('connect-gate'),
      cgActive: vis('cg-active'),
      cgExpired: vis('cg-expired'),
      cgExpiryText: (el('cg-expiry') && el('cg-expiry').textContent || '').trim(),
      connectBtn: vis('cg-connect-btn'),
      installBanner: vis('install-banner'),
      bodyLen: document.body ? document.body.innerHTML.length : 0,
      hasConnectGateProceed: typeof window.connectGateProceed,
      hasRequestNewInvite: typeof window.__yoyRequestNewInvite,
      hasOpenQRScanner: typeof window.openQRScanner,
      wsAttempts: (window.__wsAttempts || []).length,
      wsUrls: (window.__wsAttempts || []).map((a) => a.url),
      wsSends: (window.__wsSends || []),
      repairSent: (window.__wsSends || []).some((d) => d.indexOf('request_new_invite') > -1),
      toasts: Array.from(document.querySelectorAll('[class*="toast"], #toast'))
        .map((n) => (n.textContent || '').trim()).filter(Boolean).slice(0, 4),
      ls: (() => {
        try {
          const o = {};
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (/^yoy-(invite|registered|confirmed|dev-token|last-room)/.test(k)) {
              o[k] = String(localStorage.getItem(k)).slice(0, 40);
            }
          }
          return o;
        } catch (_) { return { __blocked: true }; }
      })(),
    };
  });
}

async function runArm(browser, port, { name, seed, room, clickExpired, clickConnect }) {
  const ctx = await browser.newContext({
    userAgent: IPHONE_UA,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const errors = [];
  const consoleErrs = [];
  let navs = 0;
  page.on('pageerror', (e) => errors.push(String(e && e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrs.push(m.text().slice(0, 200)); });
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });

  await ctx.addInitScript(WS_STUB);
  await ctx.addInitScript(`(() => {
    try {
      ${Object.entries(seed).map(([k, v]) =>
        `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(String(v))});`).join('\n      ')}
    } catch (_) { window.__seedFailed = true; }
  })();`);

  const url = `http://127.0.0.1:${port}/${room ? `?room=${encodeURIComponent(room)}` : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);
  const before = await snapshot(page);

  let after = null;
  if (clickExpired) {
    // The only button on the expired screen: onclick="window.openQRScanner ? window.openQRScanner() : location.reload()"
    try {
      const btn = page.locator('#cg-expired button').first();
      if (await btn.count()) { await btn.click({ timeout: 1500 }); } else { before.expiredButton = 'MISSING'; }
    } catch (e) { before.expiredClickError = String(e.message).slice(0, 160); }
    await page.waitForTimeout(1500);
    after = await snapshot(page);
  }
  if (clickConnect) {
    try {
      const btn = page.locator('#cg-connect-btn').first();
      if (await btn.count()) { await btn.click({ timeout: 1500 }); } else { before.connectButton = 'MISSING'; }
    } catch (e) { before.connectClickError = String(e.message).slice(0, 160); }
    await page.waitForTimeout(1800);
    after = await snapshot(page);
  }

  const out = { arm: name, url, seed, before, after, navs, pageErrors: errors.slice(0, 6), consoleErrors: consoleErrs.slice(0, 6) };
  await ctx.close();
  return out;
}

(async () => {
  const { srv, port } = await startServer();
  const now = Date.now();
  const ROOM = 'ROOMW220TEST';
  const STALE = 'STALEINVITEW220';

  const arms = [
    {
      // D2 return case: scanned QR, never registered, comes back to the clean URL
      // after the 15-min window — the persisted invite is already dead.
      name: 'A_expired_persisted_invite',
      seed: { 'yoy-invite-code': STALE, 'yoy-invite-exp': String(now - 60000) },
      room: ROOM,
    },
    {
      // Same state, then the user taps the ONLY button the expired screen offers.
      name: 'B_expired_then_tap_only_button',
      seed: { 'yoy-invite-code': STALE, 'yoy-invite-exp': String(now - 60000) },
      room: ROOM,
      clickExpired: true,
    },
    {
      // CONTROL for the instrument: live invite, gate should be active and the
      // Connect tap must register exactly one ws attempt. If this stays 0 the
      // probe is broken and A/B prove nothing.
      name: 'C_control_live_invite_then_connect',
      seed: { 'yoy-invite-code': STALE, 'yoy-invite-exp': String(now + 15 * 60 * 1000) },
      room: ROOM,
      clickConnect: true,
    },
  ];

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const results = [];
  for (const a of arms) {
    try {
      results.push(await runArm(browser, port, a));
    } catch (e) {
      results.push({ arm: a.name, fatal: String(e && e.message || e) });
    }
  }

  await browser.close();
  srv.close();

  const report = {
    probe: 'p9b-expired-gate-probe',
    mission: 'm-chatlink-rnd-20261024',
    unit: 'W220 / P9-2',
    ranAt: new Date().toISOString(),
    servedFrom: WEB_DIR,
    wsInstrument: 'stubbed (records attempts, never dials) — arm C is the control',
    arms: results,
    verdicts: (() => {
      const by = Object.fromEntries(results.map((r) => [r.arm, r]));
      const A = by.A_expired_persisted_invite;
      const B = by.B_expired_then_tap_only_button;
      const C = by.C_control_live_invite_then_connect;
      return {
        instrumentValid: !!(C && C.after && C.after.wsAttempts >= 1),
        expiredGateShown: !!(A && A.before.gate === 'visible' && A.before.cgExpired === 'visible' && A.before.cgActive === 'hidden'),
        expiredPathNeverConnects: !!(A && A.before.wsAttempts === 0),
        onlyButtonIsDead: !!(B && B.before.wsAttempts === 0 && (!B.after || B.after.wsAttempts === 0)),
        reloadLoopOnExpiredButton: !!(B && B.navs > 1),
        // The whole point of W220: an expired persisted invite must reach the
        // desktop and actually ask for a new QR, instead of dead-ending.
        expiredPathRecovers: !!(A && A.after ? A.after.repairSent || A.before.repairSent
                                               : A.before.wsAttempts >= 1 && A.before.repairSent),
      };
    })(),
  };

  const json = JSON.stringify(report, null, 2);
  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, json + '\n');
  }
  console.log(json);
  const v = report.verdicts;
  console.log('\n=== VERDICTS ===');
  for (const [k, val] of Object.entries(v)) console.log(`${val ? 'TRUE ' : 'false'}  ${k}`);
  process.exit(v.instrumentValid ? 0 : 2);
})();
