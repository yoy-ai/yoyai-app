#!/usr/bin/env node
/**
 * W223 / P9-3 D3-fix-1 probe — "does the install banner cover the connect button,
 * and does it stop covering it after the fix?"
 *
 * WHY THIS EXISTS
 * ---------------
 * W222 measured the defect (evidence/W222/, arm B, 320x568):
 *   #cg-connect-btn rect 428..511 (viewport 568), fullyInViewport=true,
 *   elementFromPoint(centre) = "install-banner", tappable=FALSE.
 * i.e. the button the QR flow exists for was visible but a tap landed on the
 * install banner. That is Boss's "掃完 QR 冇跟進 / 撳完冇反應" reproduced in Chrome.
 *
 * W223 changes chat.js (banner flips to the top / defers when it would cover the
 * CTA). This probe is the BEFORE/AFTER instrument: the same script, the same
 * browser, the same synthetic invite, only the served chat.js bytes differ.
 *
 * WHAT IT MEASURES (all read out of a real browser, nothing inferred)
 *   - banner presence + placement actually applied (`data-w223-placement`) +
 *     computed display / pointer-events
 *   - #cg-connect-btn rect, fullyInViewport (without scrolling)
 *   - elementFromPoint at the CTA centre => hitTest + tappable
 *   - geometric overlap of banner rect and CTA rect
 *   - gate scrollHeight/clientHeight (overflow = a taller gate on a real phone)
 *   - AFTER a real tap on the CTA: gate hidden, conn-screen shown, banner restored
 *     if it had been deferred, socket dials recorded by the stub
 *
 * HONESTY RULES
 *   - Real installed Chrome (Blink), iPhone 17.5 UA. Blink != WebKit; UA branches
 *     are exercised, engine behaviour is not.
 *   - WebSocket is STUBBED (records the dial, never reaches the relay). The invite
 *     is synthetic. Nothing can pair with the desktop for real.
 *   - Unreadable => null with a reason, never a pass.
 *   - 390x844 arm is the CONTROL: if it also fails, the instrument is suspect.
 *
 * USAGE
 *   P9D2_WEB_DIR=<dir> node scripts/chat-link-rig/p9d2-banner-avoid-probe.js \
 *     [--label BEFORE|AFTER] [--out <path>]
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const WEB_DIR = process.env.P9D2_WEB_DIR
  ? path.resolve(process.env.P9D2_WEB_DIR)
  : path.resolve(__dirname, '../../deploy/chat-web');

const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const LABEL = argOf('--label') || 'AFTER';
const OUT = argOf('--out');

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];
const CHROME = CHROME_CANDIDATES.find((p) => {
  try { return fs.existsSync(p); } catch (_) { return false; }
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

const log = (s = '') => console.log(s);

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

/** WebSocket stub: records the dial, answers nothing. Keeps us off the relay. */
const WS_STUB = `
(() => {
  window.__w223Dials = [];
  function FakeWS(url) {
    window.__w223Dials.push(String(url));
    this.url = String(url);
    this.readyState = 0;
    this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null;
    this.addEventListener = () => {}; this.removeEventListener = () => {};
    this.send = () => {}; this.close = () => {};
  }
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
  window.WebSocket = FakeWS;
})();
`;

const MEASURE = () => {
  const el = (id) => document.getElementById(id);
  const statusOf = (e) => {
    if (!e) return 'missing';
    const cs = getComputedStyle(e);
    if (cs.display === 'none') return 'hidden';
    if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) return 'invisible';
    return 'visible';
  };
  const rectOf = (e) => {
    if (!e || typeof e.getBoundingClientRect !== 'function') return null;
    const r = e.getBoundingClientRect();
    return {
      top: Math.round(r.top), bottom: Math.round(r.bottom),
      left: Math.round(r.left), right: Math.round(r.right),
      width: Math.round(r.width), height: Math.round(r.height),
    };
  };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const banner = el('install-banner');
  const btn = el('cg-connect-btn');
  const gate = el('connect-gate');
  const bannerRect = rectOf(banner);
  const ctaRect = rectOf(btn);
  let hitTest = null;
  let tappable = null;
  let fullyInViewport = null;
  if (ctaRect && ctaRect.width > 0 && ctaRect.height > 0) {
    fullyInViewport = ctaRect.top >= 0 && ctaRect.bottom <= vh;
    const cx = Math.round(ctaRect.left + ctaRect.width / 2);
    const cy = Math.round(ctaRect.top + ctaRect.height / 2);
    if (cx >= 0 && cy >= 0 && cx < vw && cy < vh) {
      const hit = document.elementFromPoint(cx, cy);
      hitTest = hit ? (hit.id || hit.tagName + (hit.className ? '.' + String(hit.className).split(' ')[0] : '')) : null;
      tappable = !!hit && (hit === btn || btn.contains(hit));
    }
  }
  let overlap = null;
  if (bannerRect && ctaRect && bannerRect.width > 0 && ctaRect.width > 0) {
    overlap = !(
      bannerRect.right <= ctaRect.left ||
      ctaRect.right <= bannerRect.left ||
      bannerRect.bottom <= ctaRect.top ||
      ctaRect.bottom <= bannerRect.top
    );
  }
  let gateInfo = null;
  if (gate) {
    const cs = getComputedStyle(gate);
    gateInfo = {
      status: statusOf(gate),
      scrollHeight: gate.scrollHeight,
      clientHeight: gate.clientHeight,
      overflows: gate.scrollHeight > gate.clientHeight + 1,
      position: cs.position,
    };
  }
  return {
    label: 'snapshot',
    viewport: { vw, vh, dpr: window.devicePixelRatio },
    bannerPresent: !!banner,
    bannerStatus: statusOf(banner),
    bannerRect,
    bannerPlacement: banner && banner.dataset ? (banner.dataset.w223Placement || null) : null,
    bannerDeferred: banner && banner.dataset ? banner.dataset.w223Deferred || null : null,
    bannerPointerEvents: banner ? getComputedStyle(banner).pointerEvents : null,
    ctaStatus: statusOf(btn),
    ctaRect,
    fullyInViewport,
    hitTest,
    tappable,
    bannerCoversCta: overlap,
    gate: gateInfo,
    connScreenStatus: statusOf(el('conn-screen')),
    dials: (window.__w223Dials || []).length,
    w223HooksPresent: typeof window.__yoyBannerRecheck === 'function',
  };
};

async function runArm(browser, port, { name, vw, vh, waitForBanner }) {
  const ctx = await browser.newContext({
    userAgent: IPHONE_UA,
    viewport: { width: vw, height: vh },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'en-US',
    timezoneId: 'Australia/Sydney',
    serviceWorkers: 'block',
  });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  await page.addInitScript(WS_STUB);

  const invite = 'P9D2-INVITE-W223';
  const url = `http://127.0.0.1:${port}/?room=${encodeURIComponent('P9D2-ROOM')}&invite=${encodeURIComponent(invite)}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

  let bannerAppeared = null;
  if (waitForBanner) {
    bannerAppeared = await page
      .waitForSelector('#install-banner', { timeout: 12000, state: 'attached' })
      .then(() => true)
      .catch(() => false);
    // entry animation uses translateY => let it finish so rects are final
    await page.waitForTimeout(600);
  } else {
    await page.waitForTimeout(600);
  }

  const before = await page.evaluate(MEASURE);

  // Real tap on the CTA (what a phone user does). force:true so Playwright's own
  // actionability check does not mask the fact we are measuring.
  let tapped = false;
  let tapError = null;
  try {
    await page.click('#cg-connect-btn', { timeout: 3000, force: true });
    tapped = true;
  } catch (e) {
    tapError = String(e.message || e).split('\n')[0];
  }
  await page.waitForTimeout(900);
  const after = await page.evaluate(MEASURE);

  await ctx.close();
  return {
    arm: name,
    viewport: { vw, vh },
    url,
    bannerAppeared,
    tapped,
    tapError,
    before,
    after,
    consoleErrors,
  };
}

(async () => {
  const { srv, port } = await startServer();
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-features=Translate'],
  });

  const arms = [];
  try {
    arms.push(await runArm(browser, port, { name: 'SE-320x568', vw: 320, vh: 568, waitForBanner: true }));
    arms.push(await runArm(browser, port, { name: 'iPhone14-390x844', vw: 390, vh: 844, waitForBanner: true }));
  } finally {
    await browser.close();
    srv.close();
  }

  const verdicts = arms.map((a) => {
    const b = a.before;
    const af = a.after;
    return {
      arm: a.arm,
      beforeHitTest: b.hitTest,
      beforeTappable: b.tappable,
      beforeBannerCoversCta: b.bannerCoversCta,
      beforePlacement: b.bannerPlacement,
      afterTapHitTest_bannerVisible: af.bannerPresent ? af.hitTest : null,
      afterTapBannerPresent: af.bannerPresent,
      afterTapBannerStatus: af.bannerStatus,
      afterTapDials: af.dials,
      afterTapConnScreen: af.connScreenStatus,
      w223HooksPresent: b.w223HooksPresent,
      consoleErrors: a.consoleErrors,
    };
  });

  const report = {
    label: LABEL,
    generatedAt: new Date().toISOString(),
    webDir: WEB_DIR,
    chrome: CHROME,
    ua: IPHONE_UA,
    arms,
    verdicts,
  };

  log('');
  log(`=== W223 D3-fix-1 probe [${LABEL}] ===`);
  log(`web dir : ${WEB_DIR}`);
  log(`chrome  : ${CHROME}`);
  for (const a of arms) {
    const b = a.before;
    log('');
    log(`--- ${a.arm} (${a.viewport.vw}x${a.viewport.vh}) ---`);
    log(`  w223 hooks present           : ${b.w223HooksPresent}`);
    log(`  banner appeared              : ${a.bannerAppeared}`);
    log(`  banner status/placement      : ${b.bannerStatus} / ${b.bannerPlacement || 'n/a'}`);
    log(`  banner rect                  : ${b.bannerRect ? b.bannerRect.top + '..' + b.bannerRect.bottom : 'null'}`);
    log(`  CTA rect                     : ${b.ctaRect ? b.ctaRect.top + '..' + b.ctaRect.bottom : 'null'} (vh ${b.viewport.vh})`);
    log(`  CTA fully in viewport        : ${b.fullyInViewport}`);
    log(`  hitTest at CTA centre        : ${b.hitTest}`);
    log(`  tappable                     : ${b.tappable}`);
    log(`  banner covers CTA            : ${b.bannerCoversCta}`);
    log(`  gate overflow                : ${b.gate ? b.gate.scrollHeight + '/' + b.gate.clientHeight + ' overflows=' + b.gate.overflows : 'n/a'}`);
    log(`  tap                          : tapped=${a.tapped} err=${a.tapError || '-'}`);
    log(`  after tap: banner=${a.after.bannerStatus} dials=${a.after.dials} conn=${a.after.connScreenStatus}`);
    log(`  console errors               : ${a.consoleErrors.length ? a.consoleErrors.join(' | ') : 'none'}`);
  }

  if (OUT) {
    fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
    fs.writeFileSync(path.resolve(OUT), JSON.stringify(report, null, 2));
    log('');
    log(`written: ${path.resolve(OUT)}`);
  }
})().catch((e) => {
  console.error('PROBE FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
