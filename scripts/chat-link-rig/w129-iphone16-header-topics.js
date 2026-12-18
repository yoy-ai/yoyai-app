#!/usr/bin/env node
/**
 * W129 — iPhone 16 header / topic-bar hit-test rig (READ-ONLY)
 *
 * Boss report (2026-10-26): "iPhone 16 上邊冇 setting 撳唔到 setting，淨係見到
 * topic 又撳唔到個 topic"
 *
 * What this measures (真 Chrome, byte-faithful copy of LIVE artifact):
 *   1. Does the ⚙️ settings button EXIST in the DOM?
 *   2. Where is its box relative to the real viewport (off-screen? zero-size? clipped?)
 *   3. If you tap its centre, WHAT element actually receives the tap (elementFromPoint)?
 *   4. Same three questions for the remote topic chips (#topic-bar).
 *   5. Does the header row overflow its own container (scrollWidth > clientWidth)?
 *
 * Why elementFromPoint: a button can be perfectly visible yet un-tappable because
 * something transparent sits on top of it. Reporting "exists: true" alone would be
 * a false green — that is exactly the class of bug this mission keeps getting burned by.
 *
 * NOTHING is written to the live site. The artifact is served from a local copy of the
 * bytes we downloaded from https://chat.yoyai.io (sha256 recorded) so the geometry we
 * measure is the geometry the phone actually renders.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright');

const ROOT = process.argv.includes('--root')
  ? process.argv[process.argv.indexOf('--root') + 1]
  : '/tmp/w129/live';

const DEVICES = [
  { name: 'iPhone 16',        w: 393, h: 852, dpr: 3, ua: 'iPhone' },
  { name: 'iPhone 16 Pro',    w: 402, h: 874, dpr: 3, ua: 'iPhone' },
  { name: 'iPhone SE (ctrl)', w: 375, h: 667, dpr: 2, ua: 'iPhone' },
  { name: 'Galaxy S9+ (ctrl)',w: 320, h: 658, dpr: 2, ua: 'Android' },
];

const UA_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function serve(root) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = req.url.split('?')[0];
      let rel = url === '/' ? '/index.html' : url;
      // Pages clean-URL behaviour: extensionless -> try .html
      let fp = path.join(root, rel);
      if (!fs.existsSync(fp) && fs.existsSync(fp + '.html')) fp = fp + '.html';
      if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('not found');
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(fp)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function rectOf(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: +r.x.toFixed(1), y: +r.y.toFixed(1),
    w: +r.width.toFixed(1), h: +r.height.toFixed(1),
    right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1),
  };
}

async function probe(page, label) {
  return page.evaluate((lbl) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const out = { label: lbl, viewport: { vw, vh } };

    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height),
        right: Math.round(r.right), bottom: Math.round(r.bottom),
      };
    };

    const describe = (el) => {
      if (!el) return 'null';
      const id = el.id ? '#' + el.id : '';
      const cls = el.className && typeof el.className === 'string'
        ? '.' + el.className.trim().split(/\s+/).join('.') : '';
      return el.tagName.toLowerCase() + id + cls;
    };

    const hit = (el) => {
      if (!el) return { tapped: 'element-missing' };
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return { tapped: 'zero-size' };
      const cx = Math.round(r.x + r.width / 2);
      const cy = Math.round(r.y + r.height / 2);
      if (cx < 0 || cy < 0 || cx > vw || cy > vh) {
        return { tapped: 'centre-off-screen', centre: { cx, cy }, offscreenBy: {
          left: cx < 0 ? -cx : 0, right: cx > vw ? cx - vw : 0,
          top: cy < 0 ? -cy : 0, bottom: cy > vh ? cy - vh : 0,
        } };
      }
      const top = document.elementFromPoint(cx, cy);
      const isSelf = top === el || (top && el.contains(top)) || (top && top.contains(el));
      return {
        tapped: isSelf ? 'self' : describe(top),
        hitTestOk: !!isSelf,
        centre: { cx, cy },
        coveringElement: isSelf ? null : describe(top),
      };
    };

    const cs = (el) => {
      if (!el) return null;
      const s = getComputedStyle(el);
      return {
        display: s.display, visibility: s.visibility, pointerEvents: s.pointerEvents,
        zIndex: s.zIndex, position: s.position, opacity: s.opacity,
        overflow: s.overflow, minWidth: s.minWidth, flexShrink: s.flexShrink,
      };
    };

    // ---- header ----
    const hdr = document.querySelector('.hdr');
    out.header = {
      exists: !!hdr,
      rect: rectOf(hdr),
      style: cs(hdr),
      scrollWidth: hdr ? hdr.scrollWidth : null,
      clientWidth: hdr ? hdr.clientWidth : null,
      overflowsContainer: hdr ? hdr.scrollWidth > hdr.clientWidth + 1 : null,
      childCount: hdr ? hdr.children.length : 0,
      children: hdr ? Array.from(hdr.children).map((c) => ({
        tag: describe(c), rect: rectOf(c), style: cs(c),
      })) : [],
    };

    // ---- every .hbtn in header (speaker, search, settings) ----
    out.headerButtons = Array.from(document.querySelectorAll('.hdr .hbtn')).map((b, i) => ({
      index: i,
      label: b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent.trim(),
      onclick: b.getAttribute('onclick'),
      rect: rectOf(b),
      style: cs(b),
      ...hit(b),
    }));

    // settings button specifically (onclick=openChatSettings)
    const settingsBtn = Array.from(document.querySelectorAll('.hbtn'))
      .find((b) => (b.getAttribute('onclick') || '').includes('openChatSettings'));
    out.settingsButton = {
      exists: !!settingsBtn,
      rect: rectOf(settingsBtn),
      style: cs(settingsBtn),
      ...(settingsBtn ? hit(settingsBtn) : { tapped: 'element-missing' }),
      indexAmongHbtns: settingsBtn
        ? Array.from(document.querySelectorAll('.hdr .hbtn')).indexOf(settingsBtn) : -1,
    };

    // ---- topic bar ----
    const bar = document.getElementById('topic-bar');
    out.topicBar = {
      exists: !!bar,
      hidden: bar ? bar.hidden : null,
      rect: rectOf(bar),
      style: cs(bar),
      scrollWidth: bar ? bar.scrollWidth : null,
      clientWidth: bar ? bar.clientWidth : null,
      chipCount: bar ? bar.querySelectorAll('.topic-chip').length : 0,
    };

    const chips = bar ? Array.from(bar.querySelectorAll('.topic-chip')) : [];
    out.topicChips = chips.map((c, i) => ({
      index: i,
      text: c.textContent.trim().slice(0, 24),
      topicId: c.dataset.topicId || null,
      rect: rectOf(c),
      style: cs(c),
      ...hit(c),
    }));

    // ---- what actually owns the tap at each header button's centre ----
    out.tapOwners = out.headerButtons.map((b) => ({
      label: b.label, owner: b.tapped, ok: b.hitTestOk === true,
    }));

    return out;
  }, label);
}

(async () => {
  const srv = await serve(ROOT);
  const base = `http://127.0.0.1:${srv.address().port}`;

  const artifact = {};
  for (const f of ['index.html', 'chat.js', 'strings.js', 'manifest.json']) {
    const p = path.join(ROOT, f);
    artifact[f] = fs.existsSync(p) ? { bytes: fs.statSync(p).size, sha256: sha256(p) } : null;
  }

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const results = [];

  for (const d of DEVICES) {
    const ctx = await browser.newContext({
      viewport: { width: d.w, height: d.h },
      deviceScaleFactor: d.dpr,
      isMobile: true,
      hasTouch: true,
      userAgent: d.ua === 'iPhone' ? UA_IOS : UA_ANDROID,
    });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e)));

    // Reach the CHAT screen (Boss is past the gate — he can see topics).
    // Seed paired state so we are not measuring the install gate by accident.
    await page.addInitScript(() => {
      try {
        localStorage.setItem('yoy-dev-token', 'w129roomtoken000000');
        localStorage.setItem('yoy-device-id', 'w129device');
        localStorage.setItem('yoy-registered', '1');
        localStorage.setItem('yoy-last-room', 'w129roomtoken000000');
        localStorage.setItem('yoy-confirmed-W129INV', '1');
        document.cookie = 'yoy_room=w129roomtoken000000; path=/';
        document.cookie = 'yoy_registered=1; path=/';
      } catch (_) {}
    });

    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);

    // Reproduce a POPULATED topic bar the way the paired desktop would (topics_snapshot).
    await page.evaluate(() => {
      window.__yoyTopics = [
        { id: 'home', title: 'HOME' },
        { id: 'liteco-seo', title: 'LITECO SEO' },
        { id: 'chatlink', title: 'Chat Link R&D' },
      ];
      window.__yoyTopicsActive = 'home';
      if (typeof window.renderTopicBar === 'function') window.renderTopicBar();
    });
    await page.waitForTimeout(300);

    const r = await probe(page, d.name);
    r.pageErrors = pageErrors;
    results.push(r);
    await ctx.close();
  }

  await browser.close();
  srv.close();

  const report = {
    unit: 'W129',
    ranAt: new Date().toISOString(),
    liveArtifact: artifact,
    servedFrom: ROOT,
    deviceCount: DEVICES.length,
    results,
  };

  const outDir = path.resolve(__dirname, '../../..', 'workspace/missions/m-chatlink-rnd-20261024/evidence/W129');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'iphone16-header-topics.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));

  // ---- console summary ----
  console.log('=== W129 iPhone 16 header / topic hit-test ===');
  for (const r of results) {
    const s = r.settingsButton;
    const badChips = r.topicChips.filter((c) => !c.hitTestOk);
    console.log(`\n[${r.label}] viewport=${r.viewport.vw}x${r.viewport.vh}`);
    console.log(`  header overflows container : ${r.header.overflowsContainer} (scroll=${r.header.scrollWidth} client=${r.header.clientWidth})`);
    console.log(`  .hbtn count                : ${r.headerButtons.length}`);
    r.headerButtons.forEach((b) => {
      console.log(`    - ${b.label.padEnd(34)} rect=${JSON.stringify(b.rect)} tap=${b.tapped}`);
    });
    console.log(`  SETTINGS exists=${s.exists} rect=${JSON.stringify(s.rect)} tap=${s.tapped} idx=${s.indexAmongHbtns}`);
    console.log(`  topicBar hidden=${r.topicBar.hidden} chips=${r.topicBar.chipCount} rect=${JSON.stringify(r.topicBar.rect)}`);
    console.log(`  chips not tappable: ${badChips.length}/${r.topicChips.length}`);
    badChips.forEach((c) => console.log(`    ! "${c.text}" rect=${JSON.stringify(c.rect)} coveredBy=${c.coveringElement || c.tapped}`));
    if (r.pageErrors.length) console.log(`  pageErrors: ${r.pageErrors.length} -> ${r.pageErrors[0]}`);
  }
  console.log(`\nJSON -> ${outFile}`);
})().catch((e) => {
  console.error('RIG CRASH:', e && e.stack || e);
  process.exit(1);
});
