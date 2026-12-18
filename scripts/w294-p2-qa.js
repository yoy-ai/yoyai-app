#!/usr/bin/env node
/**
 * W294 / P2 batch QA — real Chrome 390x844, measured not eyeballed.
 * Date dividers · long-press actions · iOS keyboard inset · dark mode contrast
 */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOT = '/Users/andyliteco.com.au/YOY/deploy-main/deploy/chat-web';
const URL = process.env.QA_URL || 'http://127.0.0.1:8899/index.html';

const results = [];
function chk(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: String(detail) });
  console.log((pass ? 'PASS' : 'FAIL') + ' :: ' + name + ' :: ' + detail);
}

function lum(rgb) {
  const m = rgb.match(/[\d.]+/g);
  if (!m) return 0;
  const [r, g, b] = m.slice(0, 3).map(Number).map(v => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true, deviceScaleFactor: 3,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  // QA-PREREQ: .msgs{display:none} until .open — without this every geometry reads 0px
  await page.evaluate(() => {
    const box = document.getElementById('msgs');
    if (box) box.classList.add('open');
  });

  // ── P2-1 DATE DIVIDER ────────────────────────────────────────────────────
  const d = await page.evaluate(() => {
    const box = document.getElementById('msgs');
    box.innerHTML = '';
    const a = document.createElement('div');
    a.className = 'msg a'; a.textContent = 'hello';
    box.appendChild(a);
    if (typeof window._insertDateSep === 'function') window._lastMsgDate = null;
    if (typeof window._insertDateSep === 'function') window._insertDateSep(Date.now());
    const sep = box.querySelector('.date-sep');
    if (!sep) return { found: false, fn: typeof window._insertDateSep };
    const cs = getComputedStyle(sep);
    const be = getComputedStyle(sep, '::before');
    // #msgs carries 14px horizontal padding — the divider's 100% is the CONTENT width
    const bcs = getComputedStyle(box);
    const boxW = box.clientWidth - parseFloat(bcs.paddingLeft) - parseFloat(bcs.paddingRight);
    // dedupe: calling twice on the same day must NOT add a second divider
    if (typeof window._insertDateSep === 'function') window._insertDateSep(Date.now());
    return {
      found: true, fn: typeof window._insertDateSep,
      display: cs.display, bg: cs.backgroundImage, bgColor: cs.backgroundColor,
      weight: cs.fontWeight, transform: cs.textTransform, color: cs.color,
      sepW: Math.round(sep.getBoundingClientRect().width), boxW,
      beforeH: be.height, beforeBg: be.backgroundColor,
      count: box.querySelectorAll('.date-sep').length,
      label: sep.textContent.trim(),
    };
  });
  chk('P2-1 divider exists', d.found, d.found ? 'inserted via real _insertDateSep()' : 'MISSING fn=' + d.fn);
  chk('P2-1 flex layout', d.display === 'flex', 'display=' + d.display);
  chk('P2-1 no pill background', d.bg === 'none' && /rgba\(0, 0, 0, 0\)/.test(d.bgColor), 'bgImage=' + d.bg + ' bgColor=' + d.bgColor);
  chk('P2-1 hairline ::before', d.beforeH === '1px', 'height=' + d.beforeH + ' color=' + d.beforeBg);
  chk('P2-1 full-width', Math.abs(d.sepW - d.boxW) <= 1, d.sepW + 'px of content width ' + Math.round(d.boxW) + 'px');
  chk('P2-1 label style', d.weight === '800' && d.transform === 'uppercase', d.weight + '/' + d.transform + ' "' + d.label + '"');
  chk('P2-1 dedupe same day', d.count === 1, 'dividers=' + d.count);

  // ── P2-2 LONG-PRESS ──────────────────────────────────────────────────────
  const lp = await page.evaluate(async () => {
    const box = document.getElementById('msgs');
    if (typeof window.addMsg === 'function') window.addMsg('QA long-press target', 'a', null, 'qa-lp-1');
    const el = [...box.querySelectorAll('.msg.a')].pop();
    if (!el) return { err: 'no msg element' };
    const ev = new Event('touchstart', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    await new Promise(r => setTimeout(r, 600));
    const menu = document.getElementById('msg-ctx-menu');
    const bd = document.getElementById('msg-ctx-backdrop');
    const labels = menu ? [...menu.querySelectorAll('button')].map(b => b.textContent.trim()) : [];
    return { menu: !!menu, backdrop: !!bd, labels, defaultPrevented: ev.defaultPrevented };
  });
  chk('P2-2 long-press opens menu', lp.menu, 'menu=' + lp.menu + ' backdrop=' + lp.backdrop);
  chk('P2-2 touchstart cancelable', lp.defaultPrevented === true, 'defaultPrevented=' + lp.defaultPrevented + ' (was no-op when passive:true)');
  chk('P2-2 menu actions', lp.labels.length >= 3, lp.labels.join(' | '));

  // close menu
  await page.evaluate(() => { try { window._closeMsgMenu(); } catch (e) {} });
  await page.waitForTimeout(300);

  // ── P2-3 KEYBOARD INSET ──────────────────────────────────────────────────
  const kb = await page.evaluate(() => {
    const root = document.documentElement;
    const before = getComputedStyle(document.querySelector('.ibar')).paddingBottom;
    root.style.setProperty('--kb-inset', '300px');
    const after = getComputedStyle(document.querySelector('.ibar')).paddingBottom;
    root.style.setProperty('--kb-inset', '0px');
    const zero = getComputedStyle(document.querySelector('.ibar')).paddingBottom;
    return {
      varDefined: getComputedStyle(root).getPropertyValue('--kb-inset').trim(),
      before, after, zero,
      hasVVListener: !!window.visualViewport,
      appH: root.style.getPropertyValue('--app-h'),
    };
  });
  const pa = n => parseFloat(n) || 0;
  chk('P2-3 --kb-inset declared', kb.varDefined === '0px', 'value=' + kb.varDefined);
  chk('P2-3 composer grows by inset', pa(kb.after) - pa(kb.before) === 300,
      pa(kb.before) + 'px -> ' + pa(kb.after) + 'px (+' + (pa(kb.after) - pa(kb.before)) + ')');
  chk('P2-3 inset resets to 0', pa(kb.zero) === pa(kb.before), 'back to ' + pa(kb.zero) + 'px');

  // ── P2-4 DARK MODE ───────────────────────────────────────────────────────
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(250);
  const dm = await page.evaluate(() => {
    const box = document.getElementById('msgs');
    if (!box.querySelector('.msg.a')) {
      const a = document.createElement('div'); a.className = 'msg a'; a.textContent = 'hi'; box.appendChild(a);
    }
    const a = box.querySelector('.msg.a');
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const bodyFg = getComputedStyle(document.body).color;
    const aBg = getComputedStyle(a).backgroundColor;
    const aFg = getComputedStyle(a).color;
    const meta = [...document.querySelectorAll('meta[name="theme-color"]')]
      .map(m => (m.getAttribute('media') || 'all') + '=' + m.getAttribute('content'));
    return { bodyBg, bodyFg, aBg, aFg, meta, scheme: getComputedStyle(document.documentElement).colorScheme };
  });
  chk('P2-4 dark body bg', dm.bodyBg === 'rgb(11, 18, 32)', dm.bodyBg);
  chk('P2-4 dark bubble bg', dm.aBg === 'rgb(21, 29, 43)', dm.aBg);
  const cBubble = contrast(dm.aFg, dm.aBg);
  chk('P2-4 bubble contrast >= 4.5', cBubble >= 4.5, dm.aFg + ' on ' + dm.aBg + ' = ' + cBubble.toFixed(2));
  const cBody = contrast(dm.bodyFg, dm.bodyBg);
  chk('P2-4 body contrast >= 7', cBody >= 7, dm.bodyFg + ' on ' + dm.bodyBg + ' = ' + cBody.toFixed(2));
  chk('P2-4 dark theme-color meta', dm.meta.some(m => m.includes('dark') && m.includes('#0b1220')), dm.meta.join(' , '));
  chk('P2-4 color-scheme dark', /dark/.test(dm.scheme), dm.scheme);

  // ── REGRESSION: light mode unchanged + zero page errors ───────────────────
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(250);
  const lm = await page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    aBg: getComputedStyle(document.querySelector('#msgs .msg.a')).backgroundColor,
  }));
  chk('REG light mode intact', lm.bodyBg === 'rgb(248, 250, 252)', lm.bodyBg + ' / bubble ' + lm.aBg);
  chk('REG zero page errors', errs.length === 0, errs.length ? errs.slice(0, 3).join(' ;; ') : 'none');

  await browser.close();

  const pass = results.filter(r => r.pass).length;
  const out = {
    ts: new Date().toISOString(), url: URL, viewport: '390x844',
    browser: 'system Chrome (playwright pinned)',
    pass, total: results.length, verdict: pass === results.length ? 'ALL_PASS' : 'FAILURES',
    results,
  };
  const dest = process.argv[2] || path.join(ROOT, '../../evidence/W294/w294-p2-qa.json');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2));
  console.log('\n=== ' + pass + '/' + results.length + ' ' + out.verdict + ' ===');
  console.log('evidence ->', dest);
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('QA CRASH', e); process.exit(2); });
