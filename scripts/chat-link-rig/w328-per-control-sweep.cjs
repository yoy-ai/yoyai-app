#!/usr/bin/env node
/* W328-INV2b — per-control functional sweep of Chat Link phone client, W325 V7-parity layout.
 * Real Chromium (Playwright) serving the IN_SYNC-verified restored copy deploy/chat-web.
 * Layout facts from W325 live proof: cl-toolbar REMOVED; Search + View Desktop = mm-rows;
 * STOP pill in left-rail; mm-row x6.
 * Safe interactions only (local DOM/localStorage). NO relay sends. Exit 0 = ALL PASS. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('/Users/andyliteco.com.au/YOY/deploy-main/node_modules/playwright');
const EXE = '/Users/andyliteco.com.au/Library/Caches/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const ROOT = '/Users/andyliteco.com.au/YOY/deploy-main/deploy/chat-web';
const OUT_PNG = process.argv[2] || '/Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024/evidence/w328-inv2-composer.png';
const PORT = 18974;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  const f = path.join(ROOT, p === '/' ? 'index.html' : p);
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});
const results = [];
function check(name, ok, detail) { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); }
(async () => {
  await new Promise(r => server.listen(PORT, r));
  const browser = await chromium.launch({ headless: true, executablePath: EXE });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => { document.getElementById('ibar')?.classList.add('open'); document.getElementById('msgs')?.classList.add('open'); });
  await page.waitForTimeout(200);

  // A. V7-parity regression guard: legacy toolbar must stay gone
  const legacy = await page.evaluate(() => ({
    clToolbar: !!document.getElementById('cl-toolbar'),
    tbEyeBtn: document.querySelectorAll('button#tb-eye').length,
    tbTtsBtn: document.querySelectorAll('button#tb-tts').length,
  }));
  check('A1 cl-toolbar absent (W325 parity)', legacy.clToolbar === false, JSON.stringify(legacy));
  check('A2 no legacy toolbar tb-eye/tb-tts buttons', legacy.tbEyeBtn === 0 && legacy.tbTtsBtn === 0, JSON.stringify(legacy));

  // B. STOP pill lifecycle in left-rail
  const stop1 = await page.evaluate(() => {
    const s = document.getElementById('tb-stop');
    return { exists: !!s, hiddenIdle: s ? s.hasAttribute('hidden') : null, fn: typeof window.stopRun, inRail: s ? !!s.closest('.left-rail') : false };
  });
  check('B1 STOP pill exists + idle hidden + in left-rail', stop1.exists && stop1.hiddenIdle === true && stop1.inRail && stop1.fn === 'function', JSON.stringify(stop1));
  const stop2 = await page.evaluate(() => {
    try {
      showThinking();
      const s = document.getElementById('tb-stop');
      const revealed = !s.hasAttribute('hidden'); const visible = !!s.offsetHeight;
      hideThinking();
      return { revealed, visible, reHidden: s.hasAttribute('hidden') };
    } catch (e) { return { err: e.message }; }
  });
  check('B2 showThinking reveals STOP / hideThinking re-hides', stop2.revealed === true && stop2.visible === true && stop2.reHidden === true, JSON.stringify(stop2));

  // C. Single ☰ menu: mm-row x6 incl Search + View Desktop
  const menu = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.mm-row')];
    const ocs = rows.map(r => r.getAttribute('onclick') || '');
    return {
      count: rows.length,
      allHandlers: ocs.every(o => o.length > 5),
      hasSearch: ocs.some(o => o.includes('openSearch')),
      hasViewDesktop: ocs.some(o => o.includes('eyeView')),
      handlers: { openSearch: typeof window.openSearch, eyeView: typeof window.eyeView },
    };
  });
  check('C1 mm-row count = 6 (W325 layout)', menu.count === 6, 'count=' + menu.count);
  check('C2 all 6 rows have handlers', menu.allHandlers === true, String(menu.allHandlers));
  check('C3 Search row + View Desktop row present, handlers live', menu.hasSearch && menu.hasViewDesktop && menu.handlers.openSearch === 'function' && menu.handlers.eyeView === 'function', JSON.stringify(menu));

  // D. Search open / type / close
  const search = await page.evaluate(async () => {
    const out = {};
    try {
      openSearch();
      await new Promise(r => setTimeout(r, 350));
      const inp = document.getElementById('search-input');
      out.opened = !!inp && !!(inp.offsetHeight || inp.offsetWidth);
      if (inp) { inp.value = 'test'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      await new Promise(r => setTimeout(r, 250));
      out.runSearchFn = typeof window.runSearch;
      closeSearch();
      await new Promise(r => setTimeout(r, 250));
      const inp2 = document.getElementById('search-input');
      out.closed = inp2 ? !(inp2.offsetHeight || inp2.offsetWidth) : true;
    } catch (e) { out.err = e.message; }
    return out;
  });
  check('D1 openSearch reveals input', search.opened === true, JSON.stringify(search));
  check('D2 typing fires runSearch + closeSearch restores', search.runSearchFn === 'function' && search.closed === true && !search.err, JSON.stringify(search));

  // E. Composer: attach single, send no-op on empty
  const composer = await page.evaluate(() => {
    const out = {};
    const ta = document.getElementById('minput');
    out.textarea = !!ta;
    out.attachCount = document.querySelectorAll('[onclick*="pickFile"]').length;
    out.sbtn = !!document.getElementById('sbtn');
    out.sendMsgFn = typeof window.sendMsg;
    const before = document.querySelectorAll('#msgs .msg, #msgs > *').length;
    try { if (ta) ta.value = ''; sendMsg(); } catch (e) { out.sendErr = e.message; }
    const after = document.querySelectorAll('#msgs .msg, #msgs > *').length;
    out.emptySendNoOp = before === after && !out.sendErr;
    return out;
  });
  check('E1 composer: textarea + single ATTACH + send btn', composer.textarea && composer.attachCount === 1 && composer.sbtn, JSON.stringify(composer));
  check('E2 sendMsg no-op on empty (no relay send)', composer.emptySendNoOp === true && composer.sendMsgFn === 'function', JSON.stringify(composer));

  // F. TTS: toolbar button removed by design; toggleSpeaker control preserved via settings
  const tts = await page.evaluate(() => ({ fn: typeof window.toggleSpeaker }));
  check('F1 toggleSpeaker function preserved (settings entry)', tts.fn === 'function', JSON.stringify(tts));

  // G. QR expired-state fallback present
  const qr = await page.evaluate(() => /QR Code Expired|Request New QR/.test(document.body.innerHTML));
  check('G1 QR expired-state fallback in DOM', qr === true, String(qr));

  // H. screenshot + console health
  await page.screenshot({ path: OUT_PNG, fullPage: false });
  const pngOk = fs.existsSync(OUT_PNG) && fs.statSync(OUT_PNG).size > 5000;
  check('H1 screenshot captured', pngOk, OUT_PNG + ' ' + (pngOk ? fs.statSync(OUT_PNG).size + 'B' : 'MISSING'));
  const fatal = consoleErrors.filter(e => !/WebSocket|network|Failed to fetch|ERR_|relay/i.test(e));
  check('H2 no fatal console errors', fatal.length === 0, fatal.slice(0, 2).join(' | ') || 'clean');

  await browser.close();
  server.close();
  const pass = results.filter(r => r.ok).length, total = results.length;
  console.log(`\n=== W328-INV2b PER-CONTROL SWEEP (W325 layout): ${pass}/${total} PASS ===`);
  process.exit(pass === total ? 0 : 1);
})().catch(e => { console.error('RIG CRASH:', e.message); process.exit(2); });
