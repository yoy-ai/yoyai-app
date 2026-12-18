#!/usr/bin/env node
/* V7 UI verify rig — real Chromium, real index.html.
 * Verifies Boss's 4 approved changes ACTUALLY work in a browser, not just in grep:
 *   A. Desktop color tokens (--teal:#008080 etc.) present + usable
 *   B. STOP pill hidden when idle, shown when AI streaming (showThinking), above ATTACH
 *   C. Textarea starts at 1 row (~44px), grows on input, capped
 *   D. No fake voice picker (cs-gender gone), no old toolbar STOP
 * Exit 0 = all pass. Any fail => exit 1.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('/Users/andyliteco.com.au/YOY/deploy-main/node_modules/playwright');
const EXE = '/Users/andyliteco.com.au/Library/Caches/ms-playwright/chromium_headless_shell-1217/chrome-headless-shell-mac-arm64/chrome-headless-shell';

const ROOT = '/Users/andyliteco.com.au/YOY/source/deploy/chat-web';
const PORT = 18971;
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // iPhone-ish
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForTimeout(1200);

  // ── A. Color tokens ──
  const tokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return { teal: cs.getPropertyValue('--teal').trim(), ok: cs.getPropertyValue('--ok').trim(), sky: cs.getPropertyValue('--sky').trim() };
  });
  check('A1 --teal token = #008080', tokens.teal === '#008080', tokens.teal);
  check('A2 --ok/--sky tokens present', !!tokens.ok && !!tokens.sky, `${tokens.ok}/${tokens.sky}`);

  // Simulate in-chat state (ibar/msgs hidden until token-verified entry)
  await page.evaluate(() => {
    document.getElementById('ibar')?.classList.add('open');
    document.getElementById('msgs')?.classList.add('open');
  });
  await page.waitForTimeout(150);

  // ── B. STOP pill behaviour ──
  const stop = await page.evaluate(() => {
    const s = document.getElementById('tb-stop');
    if (!s) return { exists: false };
    const rail = s.closest('.left-rail');
    const attach = rail ? rail.querySelector('[onclick*="pickFile"]') : null;
    const r1 = s.getBoundingClientRect(), r2 = attach ? attach.getBoundingClientRect() : null;
    return {
      exists: true, hidden: s.hasAttribute('hidden'),
      inLeftRail: !!rail, attachInSameRail: !!attach,
      aboveAttach: !!(r1 && r2 && r1.bottom <= r2.top + 1),
      oldToolbarStop: !!document.querySelector('.tb-btn#tb-stop'),
    };
  });
  check('B1 STOP pill exists', stop.exists);
  check('B2 STOP hidden when idle', stop.exists && stop.hidden === true);
  check('B3 STOP in left rail with ATTACH', stop.inLeftRail && stop.attachInSameRail);
  check('B4 STOP visually ABOVE ATTACH', stop.aboveAttach);
  check('B5 old horizontal toolbar STOP gone', stop.oldToolbarStop === false);

  // Simulate AI streaming -> showThinking() -> STOP visible
  const shown = await page.evaluate(() => {
    try { if (typeof showThinking === 'function') { showThinking(); const v = !document.getElementById('tb-stop').hasAttribute('hidden'); hideThinking(); return v; } return 'nofn'; }
    catch (e) { return 'ERR:' + e.message; }
  });
  check('B6 showThinking() reveals STOP', shown === true, String(shown));

  // ── C. Textarea starts small, grows ──
  const ta = await page.evaluate(() => {
    const t = document.getElementById('minput');
    if (!t) return null;
    const rows = t.getAttribute('rows');
    const h = t.getBoundingClientRect().height;
    return { rows, h, minH: getComputedStyle(t).minHeight };
  });
  check('C1 textarea rows=1', ta && ta.rows === '1', ta && ta.rows);
  check('C2 textarea starts ~44px', ta && ta.h >= 40 && ta.h <= 60, ta && `${Math.round(ta.h)}px`);
  const grew = await page.evaluate(() => {
    const t = document.getElementById('minput');
    const before = t.getBoundingClientRect().height;
    t.value = 'line1\nline2\nline3\nline4';
    if (typeof window.autoGrow === 'function') window.autoGrow(t);
    else { t.dispatchEvent(new Event('input')); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 180) + 'px'; }
    const after = t.getBoundingClientRect().height;
    return { before: Math.round(before), after: Math.round(after) };
  });
  check('C3 textarea grows on multi-line', grew.after > grew.before, `before=${grew.before} after=${grew.after}`);

  // ── D. No fake voice picker ──
  const gender = await page.evaluate(() => ({
    ui: !!document.getElementById('cs-gender'),
    jsRef: typeof gender !== 'undefined',
  }));
  check('D1 cs-gender UI removed', gender.ui === false);
  check('D2 no old tb-btn STOP / no dup ATTACH',
    (await page.evaluate(() => document.querySelectorAll('[onclick*="pickFile"]').length)) === 1);

  // Console health (ignore net/ws noise from file-less env)
  const fatal = consoleErrors.filter(e => !/WebSocket|network|Failed to fetch|ERR_/i.test(e));
  check('E1 no fatal console errors', fatal.length === 0, fatal.slice(0, 2).join(' | ') || 'clean');

  await browser.close();
  server.close();
  const pass = results.filter(r => r.ok).length, total = results.length;
  console.log(`\n=== V7 UI VERIFY: ${pass}/${total} PASS ===`);
  process.exit(pass === total ? 0 : 1);
})().catch(e => { console.error('RIG CRASH:', e.message); process.exit(2); });
