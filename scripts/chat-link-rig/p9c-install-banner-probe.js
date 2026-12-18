#!/usr/bin/env node
/**
 * W221 / P9-3 arm 1 probe — "blocked storage => install banner is structurally
 * unreachable" (D1). Hermetic: serves the REAL deploy/chat-web/ bytes from
 * 127.0.0.1 with real Chromium + iPhone UA.
 *
 * WHY THIS EXISTS
 * ---------------
 * W219 fixed the BOOT-BLOCKING half of blocked storage (bare module-level
 * localStorage.setItem killed the whole script). It recorded, in passing, that
 * with blocked storage the install banner never appeared (banner=false) — but it
 * never asked WHY, and "banner never appears" is Boss's symptom #3
 * ("PWA never auto-installs"). W220 finished the expired-invite dead end and
 * queued D1 as the next unit.
 *
 * STATIC READING (the thing this probe is built to falsify or confirm)
 * -------------------------------------------------------------------
 * deploy/chat-web/chat.js:1085-1098, inside the async DOMContentLoaded handler:
 *
 *   1085  if (!_alreadyPaired && (location.search.includes('invite=') || _inviteCode)) {
 *   1088      try { localStorage.setItem('yoy-pending-install-banner', '1'); } catch (_) {}
 *   1089  }
 *   1093  if (!_isStandalone && !_alreadyPaired && localStorage.getItem('yoy-pending-install-banner')) {
 *   1094      try { localStorage.removeItem('yoy-pending-install-banner'); } catch (_) {}
 *   1095      setTimeout(() => { ... _showInstallBanner(); }, 3500);
 *   1096  }
 *
 * TWO INDEPENDENT DEFECTS, both only visible when storage writes throw:
 *   D1-a  line 1088 is guarded, so the flag is NEVER SET when setItem throws —
 *         meaning even a perfectly-guarded read at 1093 would read null.
 *   D1-b  line 1093 has a BARE localStorage.getItem — it THROWS. The handler is
 *         `async`, so the throw becomes an unhandled promise REJECTION: chat
 *         still reaches the user (W219's fix), but the banner branch, and
 *         everything scheduled after it in that handler, is dead.
 *
 * D1-a alone would be a silent miss. D1-b means we can PROVE the mechanism from
 * the outside: the rejection's stack names the throwing line. That is the
 * evidence this probe collects. If no rejection is recorded and the banner still
 * fails to appear, D1-b is falsified and only D1-a remains — the report must say
 * which of the two it actually measured.
 *
 * ARMS
 *   A  fresh invite, WORKING storage        -> banner must appear (CONTROL)
 *   B  fresh invite, BLOCKED storage        -> banner?  (the measurement)
 *   C  B + injected assertion that the app booted at all (W219 regression guard)
 *
 * HONESTY RULES
 *   - Blink + iPhone UA is NOT WebKit. UA-conditional code is exercised; the
 *     engine's storage/SW behaviour is not.
 *   - The synthetic invite is clearly bogus (P9C…). No valid token, nothing can
 *     pair. WebSocket is stubbed so nothing is dialled — this probe measures the
 *     banner decision, not the relay.
 *   - Unreadable/missing is recorded as null + why, never as a pass.
 *   - Arm A failing makes the whole run VOID (instrument invalid), not "a
 *     finding".
 *
 * USAGE
 *   node scripts/chat-link-rig/p9c-install-banner-probe.js [--out <path>]
 *   P9C_WEB_DIR=… P9C_KEEP_OPEN=1 node …
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const WEB_DIR = process.env.P9C_WEB_DIR
  ? path.resolve(process.env.P9C_WEB_DIR)
  : path.resolve(__dirname, '../../deploy/chat-web');

const OUT = (() => {
  const i = process.argv.indexOf('--out');
  return i > -1 ? process.argv[i + 1] : null;
})();

// Real installed Chrome, not Playwright's bundled build: the bundled headless
// shell is not always present on this machine (measured: chromium_headless_shell
// -1243 missing), and a real browser is the mission's standing requirement.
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

const log = (...a) => console.log(...a);
const line = (s = '') => log(s);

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
          // Neuter the SW for the probe: a stale cached build would make this
          // measure the wrong bytes. no-store + a per-run cache buster.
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

// Records dials and never reaches the network. The banner question does not
// depend on the relay, and a real dial would leak a bogus invite onto prod.
const WS_STUB = `
(() => {
  window.__p9cDialect = [];
  const Real = window.WebSocket;
  function FakeWS(url) {
    const self = this;
    window.__p9cDialect.push(String(url));
    this.url = url;
    this.readyState = 0;
    this.send = () => {};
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
  window.__p9cRealWS = Real;
})();
`;

/** Records the FIRST storage throw with a stack, so the throwing line is named. */
const BLOCKED_STORAGE = `
(() => {
  window.__p9cStorageErrors = [];
  try {
    const proto = Object.getPrototypeOf(window.localStorage);
    // INSTRUMENT DEFECT FIXED (run 1 -> run 2): run 1 pushed the DOMException's
    // own .stack, which V8 leaves EMPTY for native DOMExceptions, so every
    // recorded stack was '' and the throwing line could not be named. The caller
    // stack has to be captured here, at the throw site, with new Error().
    const capture = (op) => {
      const caller = new Error('p9c-storage-' + op).stack || '';
      if (window.__p9cStorageErrors.length < 12) {
        window.__p9cStorageErrors.push({ op, caller: String(caller).slice(0, 900), t: Date.now() });
      }
    };
    const mkErr = () => new DOMException('QuotaExceededError: storage blocked (P9C simulation)', 'QuotaExceededError');
    proto.setItem = function () { capture('setItem'); throw mkErr(); };
    proto.removeItem = function () { capture('removeItem'); return null; };
    // A read on a blocked store returns null rather than throwing (iOS model).
    // Instrumented (not asserted) so the report can say whether getItem was even
    // reached on the banner path.
    const realGet = proto.getItem;
    proto.getItem = function (k) { capture('getItem:' + String(k).slice(0, 40)); return realGet.call(this, k); };
    // Cookie writes are swallowed in "block all cookies" mode.
    const d = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get() { return d && d.get ? d.get.call(document) : ''; },
      set() { /* swallowed */ },
    });
  } catch (_) {}
})();
`;

/** Catches what a user never sees: the async-handler rejection naming the line. */
const ERROR_TAP = `
(() => {
  window.__p9cErrors = [];
  const push = (kind, msg, stack) => {
    if (window.__p9cErrors.length < 20) {
      window.__p9cErrors.push({ kind, msg: String(msg).slice(0, 300), stack: String(stack || '').slice(0, 900), t: Date.now() });
    }
  };
  window.addEventListener('error', (ev) => {
    push('error', ev.message || (ev.error && ev.error.message), ev.error && ev.error.stack);
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    push('unhandledrejection', (r && r.message) || r, r && r.stack);
  });
})();
`;

async function snapshot(page) {
  return page
    .evaluate(() => {
      const el = (id) => document.getElementById(id);
      // Rect-based visibility: a child of a hidden ancestor reports its own
      // display value, which is how an earlier probe wrongly reported the
      // connect button as visible. Rects plus an ancestor walk cannot be fooled.
      const vis = (id) => {
        const n = el(id);
        if (!n) return 'MISSING';
        const r = n.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) return 'hidden';
        let p = n;
        while (p && p !== document.body) {
          const cs = getComputedStyle(p);
          if (cs.display === 'none' || cs.visibility === 'hidden') return 'hidden';
          p = p.parentElement;
        }
        return 'visible';
      };
      const bannerText = el('install-banner') ? (el('install-banner').textContent || '').trim() : null;
      return {
        installBanner: vis('install-banner'),
        bannerTextLen: bannerText ? bannerText.length : 0,
        bannerMentionsShare: !!(bannerText && /share/i.test(bannerText)),
        bannerMentionsAddToHome: !!(bannerText && /add to home/i.test(bannerText)),
        installBannerInDom: !!el('install-banner'),
        gate: vis('connect-gate'),
        cgActive: vis('cg-active'),
        chatVisible: vis('msgs'),
        bodyLen: document.body ? document.body.innerHTML.length : 0,
        search: window.location.search,
        appBooted: {
          toggleSpeaker: typeof window.toggleSpeaker,
          requestNewInvite: typeof window.__yoyRequestNewInvite,
          showInstallBanner: typeof window._showInstallBanner,
        },
        swController: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
        dials: Array.isArray(window.__p9cDialect) ? window.__p9cDialect.length : null,
        storageErrors: Array.isArray(window.__p9cStorageErrors) ? window.__p9cStorageErrors : null,
        errors: Array.isArray(window.__p9cErrors) ? window.__p9cErrors : null,
        // Canary: proves the storage arm is really blocked, from inside the page.
        storageProbe: (() => {
          try {
            localStorage.setItem('__p9c_canary', '1');
            const ok = localStorage.getItem('__p9c_canary') === '1';
            localStorage.removeItem('__p9c_canary');
            return { setItemThrows: false, canary: ok };
          } catch (e) {
            return { setItemThrows: true, error: String(e && e.message) };
          }
        })(),
      };
    })
    .catch((e) => ({ error: String(e && e.message) }));
}

async function runArm(name, url, opts) {
  const { blockedStorage = false, tmpRoot } = opts;
  line('');
  line('=== ARM ' + name + '  blockedStorage=' + blockedStorage + ' ===');
  line('url ' + url);

  const profileDir = path.join(tmpRoot, name.replace(/[^a-z0-9]/gi, '-'));
  const ctx = await chromium.launchPersistentContext(profileDir, {
    executablePath: CHROME || undefined,
    headless: true,
    userAgent: IPHONE_UA,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    serviceWorkers: 'block', // measure chat.js, not SW lifecycle
  });

  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + String(e && e.message).slice(0, 300)));

  await ctx.addInitScript(WS_STUB);
  await ctx.addInitScript(ERROR_TAP);
  if (blockedStorage) await ctx.addInitScript(BLOCKED_STORAGE);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

  // The banner is scheduled with a 3500 ms delay AFTER chat is visible, so a
  // short wait would manufacture a false negative. 9 s covers boot + 3.5 s.
  await page.waitForTimeout(9000);

  const snap = await snapshot(page);
  snap.consoleErrors = consoleErrors.slice(0, 10);
  snap.arm = name;
  snap.blockedStorage = blockedStorage;

  line('  installBanner     : ' + snap.installBanner + (snap.installBannerInDom ? ' (in DOM)' : ''));
  line('  gate / cg-active  : ' + snap.gate + ' / ' + snap.cgActive);
  line('  bodyLen           : ' + snap.bodyLen);
  line('  appBooted         : ' + JSON.stringify(snap.appBooted));
  line('  storageProbe      : ' + JSON.stringify(snap.storageProbe));
  line('  dials             : ' + snap.dials);
  if (snap.errors && snap.errors.length) {
    line('  errors            : ' + snap.errors.length);
    snap.errors.slice(0, 3).forEach((e) => line('    - [' + e.kind + '] ' + e.msg));
  }
  if (snap.storageErrors && snap.storageErrors.length) {
    line('  storageErrors     : ' + snap.storageErrors.length + ' (first op ' + snap.storageErrors[0].op + ')');
  }

  if (!process.env.P9C_KEEP_OPEN) await ctx.close();
  return snap;
}

function pickStackLine(err) {
  if (!err || !err.stack) return null;
  const m = String(err.stack).match(/(?:chat\.js|index\.html):(\d+):(\d+)/);
  return m ? m[0] : null;
}

/** chat.js:<line> from a captured caller stack (new Error().stack at throw site). */
// INSTRUMENT DEFECT FIXED (run 2 -> run 3): the served URL is cache-busted, so a
// caller frame reads `chat.js?v=07d9ecec19:415:50`, not `chat.js:415:50`. The
// run-2 regex demanded `chat.js:` and therefore reported line=null for every
// entry — which is exactly the "no data" a careless report would have read as
// "storage was never touched". The `?v=…` is now optional in the match.
const CHAT_LINE_RE = /chat\.js(?:\?[^:]*)?:(\d+):(\d+)/;

function callerLines(storageErrors) {
  const out = [];
  (storageErrors || []).forEach((s) => {
    const m = String(s.caller || '').match(CHAT_LINE_RE);
    out.push({ op: s.op, line: m ? Number(m[1]) : null });
  });
  return out;
}

(async () => {
  const tmpRoot = fs.mkdtempSync(path.join(require('os').tmpdir(), 'p9c-banner-'));
  const { srv, port } = await startServer();
  const origin = 'http://127.0.0.1:' + port;
  const invite = 'P9C' + Date.now().toString(36).toUpperCase();
  const room = 'P9CROOM' + Date.now().toString(36).toUpperCase();
  const exp = Date.now() + 15 * 60 * 1000;
  const url = origin + '/?room=' + room + '&invite=' + invite + '&exp=' + exp;

  line('WEB_DIR ' + WEB_DIR);
  line('origin  ' + origin);

  const A = await runArm('A_control_working_storage', url, { tmpRoot });
  const B = await runArm('B_blocked_storage', url, { tmpRoot, blockedStorage: true });
  const C = await runArm('C_blocked_storage_2nd', url, { tmpRoot, blockedStorage: true });

  // ── verdicts (each one falsifiable from the data above) ────────────────────
  const instrumentValid = A.installBanner === 'visible';
  const blockedIsReallyBlocked =
    !!(B.storageProbe && B.storageProbe.setItemThrows) && !!(C.storageProbe && C.storageProbe.setItemThrows);
  const bootSurvivedBlockedStorage =
    B.appBooted.toggleSpeaker === 'function' && B.appBooted.requestNewInvite === 'function';

  const bannerLostUnderBlocked = instrumentValid && B.installBanner !== 'visible';

  // Which of the two defects did we actually observe?
  const rejection = (B.errors || []).find((e) => e.kind === 'unhandledrejection');
  const rejectionLine = pickStackLine(rejection);
  const bCalls = callerLines(B.storageErrors);
  const cCalls = callerLines(C.storageErrors);
  // Every chat.js line that touched the store in the blocked arms, with op name.
  const touchedLines = bCalls.filter((x) => x.line != null);
  const throwingLines = touchedLines.filter((x) => x.op === 'setItem').map((x) => x.line);
  const getItemTouched = touchedLines.some((x) => String(x.op).startsWith('getItem'));
  // Did the banner path's own guard (getItem 'yoy-pending-install-banner') get reached?
  const bannerFlagRead = touchedLines.some((x) => x.op === 'getItem:yoy-pending-install-banner');
  const bareGetItemThrew = !!(rejection && /getItem/.test(String(rejection.msg) + String(rejection.stack)));

  const verdicts = {
    instrumentValid,
    blockedIsReallyBlocked,
    bootSurvivedBlockedStorage, // W219 regression guard
    bannerShownWithWorkingStorage: A.installBanner === 'visible',
    bannerLostUnderBlocked,
    observedUnhandledRejection: !!rejection,
    rejectionNamesThrowingLine: rejectionLine,
    bareGetItemThrew,
    // D1-b (unguarded getItem throw) is only "confirmed" if a getItem actually
    // threw. Measured: blocked stores RETURN null on read, they do not throw, so
    // this stays false unless the run says otherwise.
    d1bConfirmed: !!(bannerLostUnderBlocked && bareGetItemThrew),
    // D1-a: the flag is seeded through a guarded setItem that throws -> flag
    // never lands -> the banner is unreachable no matter how it is read.
    d1aConfirmed: !!(bannerLostUnderBlocked && throwingLines.length > 0),
    d1aOnlySilentMiss: !!(bannerLostUnderBlocked && !bareGetItemThrew),
    bannerFlagReadUnderBlocked: bannerFlagRead,
    getItemTouchedUnderBlocked: getItemTouched,
    storageTouchLinesB: touchedLines,
    storageTouchLinesC: cCalls,
    repeatable: B.installBanner === C.installBanner,
    controlIOScopy: A.bannerMentionsShare && A.bannerMentionsAddToHome,
  };

  line('');
  line('─── VERDICTS ───');
  Object.entries(verdicts).forEach(([k, v]) => line('  ' + k.padEnd(30) + ': ' + v));

  const record = {
    probe: 'p9c-install-banner-probe',
    wave: 'W221',
    missionUnit: 'P9-3 / D1',
    at: new Date().toISOString(),
    head: (() => {
      try {
        return require('child_process')
          .execSync('git rev-parse --short HEAD', { cwd: path.resolve(__dirname, '../..') })
          .toString()
          .trim();
      } catch (_) {
        return null;
      }
    })(),
    engine: 'Blink (real Chrome) + iPhone UA — NOT WebKit',
    webDirSource: WEB_DIR,
    serviceWorkers: 'blocked (measuring chat.js, not SW lifecycle)',
    websocket: 'stubbed — no dial, no relay, no pairing',
    invite: { invite, room, exp },
    arms: { A, B, C },
    verdicts,
    scope: {
      doesNotProve: [
        'Blink is not WebKit; iOS private mode storage semantics differ in detail',
        'WebSocket is stubbed -> relay/desktop side entirely uncovered',
        'single machine, 3 arms, one run each',
        'local bytes, not the deployed build (live is still 326590cb41)',
      ],
    },
  };

  if (OUT) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(record, null, 2));
    line('');
    line('wrote ' + OUT);
  }

  srv.close();
  process.exit(instrumentValid ? 0 : 2);
})().catch((e) => {
  console.error('PROBE CRASHED: ' + (e && e.stack));
  process.exit(1);
});
