#!/usr/bin/env node
/**
 * W222 / P9-3 arm 2 probe — "is #cg-connect-btn reachable on the FIRST SCREEN, and
 * does one tap actually end in registered_ok?" (D3)
 *
 * WHY THIS EXISTS
 * ---------------
 * Boss's symptom #2/#3: "掃完 QR 冇跟進" and "connect 經常失敗". W220 fixed the
 * EXPIRED-invite dead end and, while doing it, used a valid invite + a tap on
 * #cg-connect-btn as its own instrument control (arm C: ws=1). That control only
 * ever proved "a tap dials" — it never asked the two questions that decide whether
 * a real phone can get through:
 *
 *   Q1  Can the user SEE and HIT the connect button without scrolling?
 *       #connect-gate is `position:fixed; inset:0; display:flex; flex-direction:
 *       column; justify-content:center; overflow-y:auto` (index.html:610). A
 *       centred flex container that overflows clips the TOP, and the button sits
 *       at the bottom of a tall stack (88px logo + label + h1 + 2-line copy +
 *       badges + location line). If the button lands below the fold on a small
 *       phone, the user scans a QR, sees a pretty screen, and never finds the one
 *       control that registers the device.
 *
 *   Q2  Does the tap reach registered_ok, and how long does it take?
 *       chat.js:4765 is the ONLY valid registration path (the file says so). If the
 *       tap silently dies — an unguarded throw before the button's own state change,
 *       a socket that never opens, a registered_ok that never arrives — the user
 *       experiences exactly Boss's report: tapped, nothing happened, no chat.
 *
 * WHAT IS MEASURED (no guesses; every field is read out of a real browser)
 *   Q1  btn.getBoundingClientRect() vs viewport (390x844 and 320x568),
 *       fullyInViewport, elementFromPoint hit-test at the button's centre,
 *       gate.scrollHeight vs clientHeight, computed opacity/pointer-events.
 *   Q2  timeline from the tap: gate hidden / conn-screen shown / socket dialled /
 *       hello sent / registered_ok applied (yoy-registered flag, install gate or
 *       chat visible), plus the button's own text+disabled flip ("⏳ Connecting…")
 *       which is the in-page proof that the handler got past its first lines.
 *
 * ARMS
 *   A  iPhone 390x844, WORKING storage, live invite   -> control + Q1/Q2
 *   B  iPhone SE 320x568, WORKING storage, live invite -> Q1 fold stress
 *   C  iPhone 390x844, BLOCKED storage, live invite    -> Q2 on a blocked store
 *      (W221 taught that a guarded/unguarded storage call is the difference
 *       between "works" and "structurally unreachable"; the tap path still has
 *       an unguarded read at chat.js:4766, and registered_ok's handler has 7
 *       unguarded writes at chat.js:2359-2371. This arm measures, not assumes.)
 *
 * HONESTY RULES
 *   - Real installed Chrome, iPhone UA. Blink is NOT WebKit: UA branches are
 *     exercised, engine storage/SW behaviour is not.
 *   - WebSocket is STUBBED. The stub records the dial + the hello payload and
 *     replies with a synthetic registered_ok after a known delay, so "time to
 *     registration" is measured from the app's own handler, NOT from the relay.
 *     A real dial would leak a bogus invite onto prod.
 *   - The invite is clearly synthetic (P9D…). Nothing can pair for real.
 *   - Unreadable/missing is recorded as null + why, never as a pass.
 *   - Arm A failing makes the whole run VOID (instrument invalid), not a finding.
 *
 * USAGE
 *   node scripts/chat-link-rig/p9d-connect-cta-probe.js [--out <path>]
 *   P9D_WEB_DIR=… P9D_KEEP_OPEN=1 node …
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const WEB_DIR = process.env.P9D_WEB_DIR
  ? path.resolve(process.env.P9D_WEB_DIR)
  : path.resolve(__dirname, '../../deploy/chat-web');

const OUT = (() => {
  const i = process.argv.indexOf('--out');
  return i > -1 ? process.argv[i + 1] : null;
})();

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];
const CHROME = CHROME_CANDIDATES.find((p) => {
  try {
    return fs.existsSync(p);
  } catch (_) {
    return false;
  }
});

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

const line = (s = '') => console.log(s);

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      const file = path.join(WEB_DIR, rel);
      if (!file.startsWith(WEB_DIR)) return res.writeHead(403).end('forbidden');
      fs.readFile(file, (err, buf) => {
        if (err) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        res.writeHead(200, {
          'content-type': MIME[path.extname(file)] || 'application/octet-stream',
          'cache-control': 'no-store, no-cache, must-revalidate',
          'service-worker-allowed': '/',
        });
        res.end(buf);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/**
 * WebSocket stub: records the dial and every payload the app sends, and answers a
 * `hello` with a synthetic registered_ok after REG_DELAY ms. This is what makes
 * "tap -> registered_ok" a measurable duration instead of an assumption.
 */
const WS_STUB = `
(() => {
  window.__p9dDialect = [];
  window.__p9dSent = [];
  window.__p9dHandlerErr = null;
  const REG_DELAY = 200;
  function FakeWS(url) {
    const self = this;
    window.__p9dDialect.push(String(url));
    this.url = url;
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this.addEventListener = () => {};
    this.removeEventListener = () => {};
    this.send = (payload) => {
      const s = String(payload);
      window.__p9dSent.push(s);
      // [W222 self-correction 1] The app's first-connection message is 'device_hello',
      // NOT 'hello': chat.js:5145 records that the relay intercepts {type:'hello'} and
      // never forwards it, so the app deliberately sends 'device_hello'. Run 1 matched
      // only "hello" => the stub never answered => the app never received registered_ok
      // => "tapReachesRegistered:false" was an INSTRUMENT ARTEFACT, not an app defect.
      // Plain substring matching keeps this immune to template-literal escaping.
      const isHello = s.indexOf('device_hello') > -1;
      if (isHello) { window.__p9dHello = s; }
      if (isHello) {
        setTimeout(() => {
          if (typeof self.onmessage === 'function') {
            try {
              self.onmessage({ data: JSON.stringify({ type: 'registered_ok' }) });
            } catch (e) {
              window.__p9dHandlerErr = String((e && e.message) || e).slice(0, 300);
            }
          }
        }, REG_DELAY);
      }
    };
    this.close = () => { self.readyState = 3; };
    setTimeout(() => {
      self.readyState = 1;
      if (typeof self.onopen === 'function') { try { self.onopen({}); } catch (_) {} }
      // [W222 self-correction 2] MEASURED, not assumed: after the tap the app sends only
      // 'presence' and then WAITS. _sendDeviceHello() is invoked from exactly two places,
      // both inside handleIncoming's status branch (chat.js:2265 'connected',
      // chat.js:2278 'desktop_connected'). With no status push the invite is never
      // transmitted, so run 2 could not reach registered_ok either — an instrument gap,
      // and simultaneously the mechanism behind Boss's "tap, then nothing happens":
      // the phone is passive until the relay tells it a desktop is in the room.
      setTimeout(() => {
        if (typeof self.onmessage === 'function') {
          try {
            self.onmessage({ data: JSON.stringify({ type: 'status', event: 'connected', desktop_online: true }) });
          } catch (e) {
            window.__p9dHandlerErr = String((e && e.message) || e).slice(0, 300);
          }
        }
      }, 100);
    }, 120);
  }
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
  FakeWS.prototype.CONNECTING = 0; FakeWS.prototype.OPEN = 1;
  FakeWS.prototype.CLOSING = 2; FakeWS.prototype.CLOSED = 3;
  window.WebSocket = FakeWS;
})();
`;

/**
 * iOS "block all cookies" model, borrowed verbatim in spirit from W221:
 * setItem throws, getItem returns null, cookie writes are swallowed.
 * The FIRST throw site is captured with new Error().stack (the throw site, not the
 * DOMException whose .stack V8 leaves empty — W221 run 1's instrument defect).
 */
const BLOCKED_STORAGE = `
(() => {
  window.__p9dStorageErrors = [];
  try {
    const proto = Object.getPrototypeOf(window.localStorage);
    const capture = (op) => {
      const caller = new Error('p9d-storage-' + op).stack || '';
      if (window.__p9dStorageErrors.length < 20) {
        window.__p9dStorageErrors.push({ op, caller: String(caller).slice(0, 900), t: Date.now() });
      }
    };
    const mkErr = () => new DOMException('QuotaExceededError: storage blocked (P9D simulation)', 'QuotaExceededError');
    proto.setItem = function () { capture('setItem'); throw mkErr(); };
    proto.removeItem = function () { capture('removeItem'); return null; };
    const realGet = proto.getItem;
    proto.getItem = function (k) { capture('getItem:' + String(k).slice(0, 40)); return realGet.call(this, k); };
    const d = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    if (d && d.set) {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get() { return d.get.call(document); },
        set(_v) { capture('cookie-set'); },
      });
    }
  } catch (e) {
    window.__p9dStorageErrors.push({ op: 'install-failed', caller: String(e && e.message) });
  }
})();
`;

const ERROR_TAP = `
(() => {
  window.__p9dErrors = [];
  window.addEventListener('error', (e) => {
    const st = (e && e.error && e.error.stack) || '';
    window.__p9dErrors.push({ kind: 'error', msg: String((e && e.message) || '').slice(0, 300), stack: String(st).slice(0, 900) });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e && e.reason;
    const st = (r && r.stack) || '';
    window.__p9dErrors.push({ kind: 'unhandledrejection', msg: String((r && (r.message || r)) || '').slice(0, 300), stack: String(st).slice(0, 900) });
  });
})();
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Q1 + baseline snapshot, read entirely inside the page. */
async function snapshot(page) {
  return page.evaluate(() => {
    const el = (id) => document.getElementById(id);
    const vis = (id) => {
      const e = el(id);
      if (!e) return 'MISSING';
      const cs = getComputedStyle(e);
      if (cs.display === 'none') return 'hidden';
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) return 'invisible';
      return 'visible';
    };
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const btn = el('cg-connect-btn');
    const gate = el('connect-gate');
    let rect = null;
    let fullyInViewport = null;
    let aboveFold = null;
    let hitTest = null;
    let tappable = null;
    let cs = null;
    if (btn) {
      const r = btn.getBoundingClientRect();
      rect = {
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        left: Math.round(r.left), right: Math.round(r.right),
        width: Math.round(r.width), height: Math.round(r.height),
      };
      cs = getComputedStyle(btn);
      // "First screen" = the user can hit it without scrolling at all.
      fullyInViewport = r.top >= 0 && r.bottom <= vh && r.width > 0 && r.height > 0;
      aboveFold = r.top >= 0 && r.top < vh;
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      if (cx >= 0 && cy >= 0 && cx < vw && cy < vh) {
        const hit = document.elementFromPoint(cx, cy);
        hitTest = hit ? (hit.id || hit.tagName + (hit.className ? '.' + String(hit.className).split(' ')[0] : '')) : null;
        tappable = !!hit && (hit === btn || btn.contains(hit));
      }
    }
    let gateScroll = null;
    if (gate) {
      const gs = getComputedStyle(gate);
      gateScroll = {
        display: gs.display,
        justify: gs.justifyContent,
        overflowY: gs.overflowY,
        scrollHeight: gate.scrollHeight,
        clientHeight: gate.clientHeight,
        overflows: gate.scrollHeight > gate.clientHeight + 1,
        scrollTop: gate.scrollTop,
      };
    }
    let registeredFlag = null;
    try { registeredFlag = localStorage.getItem('yoy-registered'); } catch (_) { registeredFlag = 'THREW'; }
    return {
      viewport: { vw, vh, dpr: window.devicePixelRatio },
      gate: vis('connect-gate'),
      cgActive: vis('cg-active'),
      cgExpired: vis('cg-expired'),
      cgExpiryText: ((el('cg-expiry') || {}).textContent || '').trim().slice(0, 80),
      installGate: vis('install-gate'),
      connScreen: vis('conn-screen'),
      chatScreen: vis('chat-screen'),
      btnExists: !!btn,
      btnText: btn ? String(btn.textContent || '').trim().slice(0, 60) : null,
      btnDisabled: btn ? !!btn.disabled : null,
      btnRect: rect,
      btnOpacity: cs ? cs.opacity : null,
      btnPointerEvents: cs ? cs.pointerEvents : null,
      fullyInViewport,
      aboveFold,
      hitTest,
      tappable,
      gateScroll,
      dials: (window.__p9dDialect || []).length,
      sent: (window.__p9dSent || []).slice(0, 6),
      hello: window.__p9dHello || null,
      registeredFlag,
      handlerErr: window.__p9dHandlerErr || null,
      storageErrors: (window.__p9dStorageErrors || []).slice(0, 12),
      errors: (window.__p9dErrors || []).slice(0, 8),
      bodyLen: (document.body && document.body.innerHTML || '').length,
    };
  });
}

/**
 * Installs a 20ms poller that timestamps, relative to the tap, the three states a
 * successful registration must pass through. Without this, "did anything happen"
 * collapses back into a guess.
 */
const INSTALL_TIMELINE = `
(() => {
  window.__p9dT0 = null;
  window.__p9dMarks = {};
  window.__p9dRegistered = false;
  const vis = (el) => !!el && getComputedStyle(el).display !== 'none';
  const mark = (k, v) => { if (window.__p9dMarks[k] === undefined) window.__p9dMarks[k] = v; };
  window.__p9dTick = setInterval(() => {
    if (!window.__p9dT0) return;
    const ms = () => Math.round(performance.now() - window.__p9dT0);
    const gate = document.getElementById('connect-gate');
    const conn = document.getElementById('conn-screen');
    const inst = document.getElementById('install-gate');
    const chat = document.getElementById('chat-screen');
    const btn = document.getElementById('cg-connect-btn');
    if (gate && getComputedStyle(gate).display === 'none') mark('gateHiddenMs', ms());
    if (vis(conn)) mark('connScreenMs', ms());
    if (btn && btn.disabled) mark('btnDisabledMs', ms());
    if (btn && /Connecting/.test(btn.textContent || '')) mark('btnConnectingTextMs', ms());
    if (vis(inst)) { mark('installGateMs', ms()); window.__p9dRegistered = true; }
    if (vis(chat)) { mark('chatScreenMs', ms()); }
    try { if (localStorage.getItem('yoy-registered') === '1') { mark('registeredFlagMs', ms()); window.__p9dRegistered = true; } } catch (_) {}
  }, 20);
})();
`;

async function runArm(browser, { name, port, vw, vh, blockedStorage, seed, tap }) {
  const STALE = 'P9D-INVITE-D3';
  const ctx = await browser.newContext({
    userAgent: IPHONE_UA,
    viewport: { width: vw, height: vh },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e && e.message).slice(0, 300)));

  await ctx.addInitScript(WS_STUB);
  await ctx.addInitScript(ERROR_TAP);
  if (blockedStorage) await ctx.addInitScript(BLOCKED_STORAGE);

  // Seed the persisted invite the way a real QR hand-off leaves it: _inviteCode is
  // read from localStorage at chat.js:519 (or the invite cookie).
  await ctx.addInitScript(`(() => {
    const seed = ${JSON.stringify(Object.assign({ 'yoy-invite-code': STALE }, seed || {}))};
    try { Object.keys(seed).forEach((k) => { if (seed[k] === null) localStorage.removeItem(k); else localStorage.setItem(k, String(seed[k])); }); } catch (_) {}
  })();`);

  const url = `http://127.0.0.1:${port}/?room=${encodeURIComponent('P9D-ROOM')}&invite=${encodeURIComponent(STALE)}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // Gate render + location probe + countdown all settle well inside 4s.
  await page.waitForTimeout(4000);

  const before = await snapshot(page);

  let tapError = null;
  let after = null;
  let marks = {};
  if (tap) {
    await page.evaluate(INSTALL_TIMELINE);
    await page.evaluate(() => { window.__p9dT0 = performance.now(); });
    try {
      await page.click('#cg-connect-btn', { timeout: 3000 });
    } catch (e) {
      tapError = String((e && e.message) || e).slice(0, 300);
    }
    // 4s covers: dial (120ms) -> hello -> synthetic registered_ok (200ms) -> UI.
    await page.waitForTimeout(4000);
    after = await snapshot(page);
    marks = await page.evaluate(() => {
      if (window.__p9dTick) clearInterval(window.__p9dTick);
      return { marks: window.__p9dMarks || {}, registered: !!window.__p9dRegistered, t0Set: !!window.__p9dT0 };
    });
  }

  line(`\n── ARM ${name} (${vw}x${vh}, blockedStorage=${!!blockedStorage}, tap=${!!tap})`);
  line(`  gate / cg-active / cg-expired : ${before.gate} / ${before.cgActive} / ${before.cgExpired}`);
  line(`  btn text / disabled          : ${JSON.stringify(before.btnText)} / ${before.btnDisabled}`);
  line(`  btn rect (top..bottom)       : ${before.btnRect ? before.btnRect.top + '..' + before.btnRect.bottom : 'null'} (vh ${before.viewport.vh})`);
  line(`  fullyInViewport / aboveFold  : ${before.fullyInViewport} / ${before.aboveFold}`);
  line(`  hitTest / tappable           : ${before.hitTest} / ${before.tappable}`);
  line(`  gate overflow (scroll/client): ${before.gateScroll ? before.gateScroll.scrollHeight + '/' + before.gateScroll.clientHeight + ' overflows=' + before.gateScroll.overflows : 'null'}`);
  line(`  dials before tap             : ${before.dials}`);
  if (tap) {
    line(`  tapError                     : ${tapError || 'none'}`);
    line(`  marks (ms from tap)          : ${JSON.stringify(marks.marks || {})}`);
    line(`  registered (A/E or flag)     : ${marks.registered}`);
    line(`  after: gate/conn/inst/chat   : ${after.gate} / ${after.connScreen} / ${after.installGate} / ${after.chatScreen}`);
    line(`  after: dials / sent          : ${after.dials} / ${JSON.stringify(after.sent).slice(0, 180)}`);
    line(`  after: btn text/disabled     : ${JSON.stringify(after.btnText)} / ${after.btnDisabled}`);
    line(`  handlerErr                   : ${after.handlerErr || 'none'}`);
    if (after.storageErrors && after.storageErrors.length) {
      line(`  storageErrors                : ${after.storageErrors.length} (first op ${after.storageErrors[0].op})`);
    }
    if (after.errors && after.errors.length) {
      after.errors.slice(0, 3).forEach((e) => line(`    - [${e.kind}] ${e.msg}`));
    }
  }

  const snap = { arm: name, blockedStorage, tap, vw, vh, url, before, tapError, after, marks, consoleErrors: consoleErrors.slice(0, 8) };
  if (!process.env.P9D_KEEP_OPEN) await ctx.close();
  return snap;
}

(async () => {
  line('p9d / D3 — connect CTA first-screen reachability + tap→registered_ok');
  line('web dir: ' + WEB_DIR);
  line('chrome : ' + (CHROME || 'MISSING'));
  if (!CHROME) {
    console.error('FATAL: no real Chrome found; refusing to fall back to a bundled shell (mission standard: real browser).');
    process.exit(2);
  }
  const { srv, port } = await startServer();
  line('serving: http://127.0.0.1:' + port);

  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const now = Date.now();
  const liveSeed = { 'yoy-invite-code': 'P9D-INVITE-D3', 'yoy-invite-exp': String(now + 15 * 60 * 1000) };

  const results = [];
  try {
    results.push(await runArm(browser, { name: 'A_iphone_390_working_tap', port, vw: 390, vh: 844, blockedStorage: false, seed: liveSeed, tap: true }));
    results.push(await runArm(browser, { name: 'B_iphoneSE_320_working_novtap', port, vw: 320, vh: 568, blockedStorage: false, seed: liveSeed, tap: false }));
    results.push(await runArm(browser, { name: 'C_iphone_390_blocked_tap', port, vw: 390, vh: 844, blockedStorage: true, seed: liveSeed, tap: true }));
  } finally {
    await browser.close().catch(() => {});
    srv.close();
  }

  const by = {};
  results.forEach((r) => { by[r.arm] = r; });
  const A = by.A_iphone_390_working_tap;
  const B = by.B_iphoneSE_320_working_novtap;
  const C = by.C_iphone_390_blocked_tap;

  const verdict = {
    // The instrument is only valid if arm A behaved like a healthy phone.
    instrumentValid: !!(A && A.before.gate === 'visible' && A.before.btnExists && A.before.btnText && A.before.tappable),
    // Q1: can the user hit Connect without scrolling, on each phone size?
    firstScreenConnectable390: !!(A && A.before.fullyInViewport && A.before.tappable),
    firstScreenConnectable320: !!(B && B.before.fullyInViewport && B.before.tappable),
    gateOverflows390: !!(A && A.before.gateScroll && A.before.gateScroll.overflows),
    gateOverflows320: !!(B && B.before.gateScroll && B.before.gateScroll.overflows),
    // Q2: does the tap reach registered_ok?
    tapDials: !!(A && A.after && A.after.dials >= 1),
    helloHasInvite: !!(A && A.after && A.after.hello && A.after.hello.indexOf('P9D-INVITE-D3') > -1),
    tapReachesRegistered: !!(A && A.marks && A.marks.registered),
    tapGetsPastFirstLines: !!(A && A.after && A.after.btnText && /Connecting/.test(A.after.btnText)),
    // Blocked storage: does the tap path survive?
    tapSurvivesBlockedStorage: !!(C && C.after && C.after.dials >= 1),
    blockedStorageThrowSites: (C && C.after && C.after.storageErrors || []).length,
  };

  line('\n── VERDICT');
  line(JSON.stringify(verdict, null, 2));

  const out = { probe: 'p9d-connect-cta-probe', ranAt: new Date().toISOString(), webDir: WEB_DIR, chrome: CHROME, verdict, arms: results, scopeDoesNotProve: [
    'Blink + iPhone UA is not WebKit: UA-conditional branches are exercised, engine storage/SW behaviour is not.',
    'WebSocket is stubbed and registered_ok is synthesized after 200ms: this measures the app -> handler path, NOT relay/desktop latency or reliability.',
    'No real pairing: the invite is synthetic (P9D-INVITE-D3) so nothing can consume it.',
    'serviceWorkers:block, so SW-controlled caching/push is out of scope here.',
    'Location permission is never granted; the #cg-loc-status line stays empty, so a real device with a long location string renders a taller gate than measured.',
  ] };

  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT), JSON.stringify(out, null, 2));
    line('\nwrote ' + path.resolve(OUT));
  }
  process.exit(verdict.instrumentValid ? 0 : 3);
})().catch((e) => {
  console.error('PROBE CRASH:', e && e.stack || e);
  process.exit(1);
});
