#!/usr/bin/env node
'use strict';
/**
 * [W219 / P9 2026-10-27] REAL-BROWSER probe of the QR -> invite -> banner -> connect
 * path on production, with an iPhone user agent.
 *
 * WHY THIS EXISTS
 * ---------------
 * PLAN W218 §④ queued P9 with a starting point of "(a) QR ?t= token -> _evaluateInvite()
 * returning-device branch". That symbol DOES NOT EXIST anywhere in the repo
 * (`grep -rn _evaluateInvite .` => 0 hits). The real entry points are:
 *   chat.js:408-476  _bootParams()-era module-level URL parse (room / invite / exp)
 *   chat.js:482-483  _inviteCode / _inviteExp  (localStorage -> cookie fallback)
 *   chat.js:985-999  clean-URL rewrite (history.replaceState strips invite= & exp=)
 *   chat.js:1005-1079 install-gate decision matrix
 *   chat.js:1067     the ONLY line that seeds the install-banner flag:
 *                    `window.location.search.includes('invite=') || _inviteCode`
 * So P9 is re-anchored to what the code actually is, and the first thing measured
 * is the one branch where those two witnesses can BOTH fail at once.
 *
 * THE HYPOTHESIS UNDER TEST (H1)
 * ------------------------------
 * By the time chat.js:1067 runs, chat.js:991 has already stripped `invite=` from
 * window.location.search. That means the FIRST disjunct is always false on the
 * DOMContentLoaded path, leaving `_inviteCode` as the sole witness. `_inviteCode`
 * is `localStorage.getItem('yoy-invite-code') || _readInviteCookie() || null`
 * (chat.js:482). On iOS private mode / "block all cookies" / Safari ITP both of
 * those silently fail -> _inviteCode === null -> `yoy-pending-install-banner`
 * is never set -> _showInstallBanner() is never called -> the user gets a chat
 * screen with NO install instruction at all, i.e. exactly Boss's report
 * "QR scan -> no follow-up, PWA never auto-installs".
 *
 * H1 is falsifiable in one Chromium session by running the SAME URL twice: once
 * with working storage (S1) and once with storage writes throwing (S3). If the
 * banner appears in S1 and not in S3, H1 is confirmed at UI level on the live
 * build. If it appears in both, H1 is false and the plan must look elsewhere.
 *
 * SCENARIOS (all against live production, real Chrome, real service worker)
 *   S1  fresh QR scan        /?room=<t>&invite=<c>&exp=<now+15m>   working storage
 *   S2  returning device     /?room=<t>                            same profile as S1
 *   S3  blocked storage      S1's exact URL, but localStorage.setItem throws
 *                            and document.cookie assignment is swallowed
 *
 * HONESTY RULES
 *   - UA emulation is NOT engine emulation: this is Blink (Chrome) with an iPhone
 *     UA string. It exercises UA-conditional code (chat.js:1011 `_isMobileDevice`),
 *     not WebKit's service-worker lifecycle. Stated in every report.
 *   - `null`/unreadable is recorded as null + why, never as a pass.
 *   - The synthetic invite is clearly bogus (P9PROBE...). A WebSocket is allowed to
 *     reach the relay so the connect verdict is real, but no valid token is used,
 *     so nothing can pair with Boss's desktop.
 *   - No deployment, no push, no credentials.
 *
 * USAGE
 *   node scripts/chat-link-rig/p9-live-invite-probe.js
 *   P9_ORIGIN=http://localhost:8080 P9_OUT=/tmp/p9 node ...
 */

const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ORIGIN = (process.env.P9_ORIGIN || 'https://chat.yoyai.io').replace(/\/$/, '');
const OUT_DIR = process.env.P9_OUT || path.join(process.cwd(), 'evidence', 'W219');
const CHROME =
  process.env.P9_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SETTLE_MS = Number(process.env.P9_SETTLE_MS || 9000);

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const STAMP = Date.now().toString(36).toUpperCase();
const ROOM = 'P9PROBEROOM' + STAMP;
const INVITE = 'P9PROBEINV' + STAMP;
const EXP = Date.now() + 15 * 60 * 1000;

const logLines = [];
function log(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  logLines.push(line);
  console.log(line); // eslint-disable-line no-console
}

const record = {
  probe: 'p9-live-invite',
  wave: 'W219',
  origin: ORIGIN,
  ua: IPHONE_UA,
  engine: 'Blink (Chrome) + iPhone UA string — UA emulation only, NOT WebKit',
  synthetic: { room: ROOM, invite: INVITE, exp: EXP },
  startedAt: new Date().toISOString(),
  scenarios: {},
  hypothesisH1: null,
  errors: [],
};

/** Everything read from inside the page, in one round-trip. */
async function snapshot(page) {
  return page
    .evaluate(() => {
      const q = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          hidden: el.hidden === true || cs.display === 'none' || cs.visibility === 'hidden',
          text: (el.innerText || el.textContent || '').trim().slice(0, 220),
        };
      };
      const ls = {};
      try {
        for (let i = 0; i < localStorage.length; i += 1) {
          const k = localStorage.key(i);
          const v = localStorage.getItem(k);
          ls[k] = v && v.length > 120 ? v.slice(0, 120) + '…' : v;
        }
      } catch (e) {
        ls.__error = String(e && e.message);
      }
      let bodyText = '';
      try {
        bodyText = (document.body && document.body.innerText ? document.body.innerText : '')
          .replace(/\s+/g, ' ')
          .trim();
      } catch (_) {}
      const ids = Array.from(document.querySelectorAll('[id]'))
        .map((e) => e.id)
        .filter((id) => /gate|install|banner|msgs|hdr|invite|pair|connect|qr/i.test(id));
      return {
        url: location.href,
        search: location.search,
        title: document.title,
        readyState: document.readyState,
        bodyLen: bodyText.length,
        bodyText: bodyText.slice(0, 600),
        ids,
        el: {
          msgs: q('#msgs'),
          installBanner: q('#install-banner'),
          ibDismiss: q('#ib-dismiss'),
          hdrBuild: q('#hdr-build'),
          hdrStale: q('#hdr-stale'),
        },
        localStorage: ls,
        bootProbe: window.__yoyBuildProbe || null,
        appBooted: {
          toggleSpeaker: typeof window.toggleSpeaker,
          requestNewInvite: typeof window.__yoyRequestNewInvite,
          swController: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
        },
        storageProbe: (() => {
          try {
            localStorage.setItem('__p9_canary', '1');
            const ok = localStorage.getItem('__p9_canary') === '1';
            localStorage.removeItem('__p9_canary');
            return { setItemThrows: false, canary: ok };
          } catch (e) {
            return { setItemThrows: true, error: String(e && e.message) };
          }
        })(),
      };
    })
    .catch((e) => ({ error: String(e && e.message) }));
}

async function runScenario(name, url, opts) {
  const { storageBlocked = false, profileDir } = opts;
  log('');
  log('=== SCENARIO ' + name + ' storageBlocked=' + storageBlocked + ' ===');
  log('url ' + url);

  const ctx = await chromium.launchPersistentContext(profileDir, {
    executablePath: fs.existsSync(CHROME) ? CHROME : undefined,
    headless: true,
    userAgent: IPHONE_UA,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
  });

  if (storageBlocked) {
    // Simulate iOS "block all cookies" / private mode: writes silently fail.
    await ctx.addInitScript(() => {
      try {
        const proto = Object.getPrototypeOf(localStorage);
        proto.setItem = function () {
          throw new DOMException('QuotaExceededError: storage blocked (P9 simulation)');
        };
        const d = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
        Object.defineProperty(document, 'cookie', {
          configurable: true,
          get() {
            return d && d.get ? d.get.call(document) : '';
          },
          set() {
            /* swallowed */
          },
        });
      } catch (e) {
        /* recorded by the canary probe instead */
      }
    });
  }

  const consoleErrors = [];
  const consoleAll = [];
  const failed = [];
  const sockets = [];
  const page = await ctx.newPage();

  page.on('console', (m) => {
    const t = m.type();
    const text = m.text();
    consoleAll.push({ type: t, text: text.slice(0, 300) });
    if (t === 'error' || t === 'warning') consoleErrors.push({ type: t, text: text.slice(0, 300) });
  });
  page.on('pageerror', (e) => consoleErrors.push({ type: 'pageerror', text: String(e).slice(0, 300) }));
  page.on('requestfailed', (r) =>
    failed.push({
      url: r.url().replace(/[?&](invite|exp|room)=[^&]*/g, '&$1=«redacted»'),
      err: (r.failure() && r.failure().errorText) || 'unknown',
    })
  );
  page.on('websocket', (ws) => {
    const entry = { url: ws.url(), framesSent: 0, framesRecv: 0, closed: false };
    sockets.push(entry);
    ws.on('framesent', (f) => {
      entry.framesSent += 1;
      if (entry.framesSent <= 2) entry.firstSent = String(f.payload).slice(0, 200);
    });
    ws.on('framereceived', (f) => {
      entry.framesRecv += 1;
      if (entry.framesRecv <= 2) entry.firstRecv = String(f.payload).slice(0, 300);
    });
    ws.on('close', () => {
      entry.closed = true;
    });
  });

  let navErr = null;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch (e) {
    navErr = String(e && e.message).slice(0, 300);
    log('goto error: ' + navErr);
  }

  // T+2s and T+settle snapshots: the install banner is deliberately delayed
  // by chat.js:1075 setTimeout(..., 3500), so a single early read would miss it.
  await page.waitForTimeout(2000);
  const early = await snapshot(page);
  await page.waitForTimeout(Math.max(0, SETTLE_MS - 2000));
  const late = await snapshot(page);

  const result = {
    name,
    url,
    storageBlocked,
    navErr,
    at2s: early,
    atSettle: late,
    consoleErrors,
    consoleAll: consoleAll.slice(0, 40),
    failedRequests: failed.slice(0, 25),
    websockets: sockets,
  };

  log('early url           : ' + early.url);
  log('early search        : ' + JSON.stringify(early.search));
  log('early ids           : ' + JSON.stringify(early.ids));
  log('early bodyLen       : ' + early.bodyLen);
  log('early #msgs present : ' + !!early.el.msgs);
  log('late  installBanner : ' + JSON.stringify(late.el.installBanner));
  log('late  botText       : ' + (late.bodyText || '').slice(0, 220));
  log('late  ls keys       : ' + JSON.stringify(Object.keys(late.localStorage || {})));
  log('late  storageProbe  : ' + JSON.stringify(late.storageProbe));
  log('late  appBooted     : ' + JSON.stringify(late.appBooted));
  log('ws                  : ' + JSON.stringify(sockets.map((s) => ({ url: s.url, sent: s.framesSent, recv: s.framesRecv, closed: s.closed, firstRecv: s.firstRecv }))));
  log('consoleErrors(' + consoleErrors.length + '): ' + JSON.stringify(consoleErrors.slice(0, 6)));
  log('failedRequests(' + failed.length + '): ' + JSON.stringify(failed.slice(0, 6)));

  await ctx.close();
  return result;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-'));
  log('origin   : ' + ORIGIN);
  log('out      : ' + OUT_DIR);
  log('profiles : ' + tmpRoot);
  log('synthetic: room=' + ROOM + ' invite=' + INVITE + ' exp=' + EXP);

  // S1 and S2 share one profile: S2 is the returning-device leg of S1's pairing.
  const shared = path.join(tmpRoot, 'shared');
  const s1url = ORIGIN + '/?room=' + ROOM + '&invite=' + INVITE + '&exp=' + EXP;
  const s1 = await runScenario('S1_fresh_qr_scan', s1url, { profileDir: shared });
  record.scenarios.S1 = s1;

  const s2url = ORIGIN + '/?room=' + ROOM;
  const s2 = await runScenario('S2_returning_device', s2url, { profileDir: shared });
  record.scenarios.S2 = s2;

  const blocked = path.join(tmpRoot, 'blocked');
  const s3 = await runScenario('S3_blocked_storage', s1url, {
    profileDir: blocked,
    storageBlocked: true,
  });
  record.scenarios.S3 = s3;

  // ── H1 verdict: banner present with working storage, absent with blocked storage?
  const banner = (s) => !!(s && s.atSettle && s.atSettle.el && s.atSettle.el.installBanner);
  const b1 = banner(s1);
  const b3 = banner(s3);
  const s3Blocked = !!(s3.atSettle && s3.atSettle.storageProbe && s3.atSettle.storageProbe.setItemThrows);
  record.hypothesisH1 = {
    claim:
      'install banner needs _inviteCode as its only witness (chat.js:1067 after the clean-URL rewrite), ' +
      'so blocked storage => no banner => no install instruction on an iOS private-mode scan',
    bannerWithWorkingStorage: b1,
    bannerWithBlockedStorage: b3,
    storageBlockingVerified: s3Blocked,
    supported: b1 && !b3 && s3Blocked,
    verdict: !s3Blocked
      ? 'INVALID — the storage-block simulation did not take effect; no conclusion drawn'
      : b1 && !b3
        ? 'H1 SUPPORTED — banner appears with storage, disappears without it'
        : b1 && b3
          ? 'H1 FALSIFIED — banner survives blocked storage (a second witness must exist)'
          : 'H1 INCONCLUSIVE — banner absent in the working-storage leg too, so storage is not the discriminator',
  };
  log('');
  log('=== H1 ===');
  log(JSON.stringify(record.hypothesisH1, null, 2));

  record.finishedAt = new Date().toISOString();
  const jsonPath = path.join(OUT_DIR, 'p9-live-invite.json');
  fs.writeFileSync(jsonPath, JSON.stringify(record, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'p9-live-invite.log'), logLines.join('\n') + '\n');
  log('');
  log('wrote ' + jsonPath);
  process.exit(0);
}

main().catch((e) => {
  record.errors.push(String(e && e.stack ? e.stack : e).slice(0, 1200));
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'p9-live-invite.json'), JSON.stringify(record, null, 2));
    fs.writeFileSync(path.join(OUT_DIR, 'p9-live-invite.log'), logLines.join('\n') + '\n');
  } catch (_) {}
  console.error('PROBE FAILED: ' + (e && e.stack ? e.stack : e)); // eslint-disable-line no-console
  process.exit(1);
});
