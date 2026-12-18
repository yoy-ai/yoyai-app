#!/usr/bin/env node
/**
 * W12 E2E GAUNTLET — real-Chromium verification of W8-W11 speed capabilities.
 * [W12 2026-10-17 E2E-GAUNTLET]
 *
 * VERIFIED API contracts (probe-confirmed 2026-10-17):
 *   - executeJS() -> { ok, result, frame, method } (result may be JSON string)
 *   - type()      -> { ok, value, typedValueVerified, isCombobox } (object or JSON string)
 *   - screenshot()-> { ok, screenshot(data), mimeType }
 *   - quickCapture() -> { ok, screenshot(data), format? }
 *   - cdpPipe()   -> { ok, results[] } | { ok:false, failedAt, results } (object or JSON string)
 *
 * Run: YOY_BROWSER_MODE=isolated node scripts/e2e/w12-gauntlet.js
 * (isolated mode is MANDATORY for tests — never touch the user's real Chrome)
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

const REPO = path.resolve(__dirname, '..', '..');
const cdp = require(path.join(REPO, 'src/tools/cdp-browser.js'));

const results = [];
const t0 = Date.now();

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
function parseMaybeJson(x) {
  if (typeof x !== 'string') return x;
  try { return JSON.parse(x); } catch (_) { return x; }
}
// executeJS wrapper -> raw result value (recursively unwrapped)
function exVal(x) {
  x = parseMaybeJson(x);
  if (x && typeof x === 'object' && 'result' in x) return parseMaybeJson(x.result);
  return x;
}
// cdpPipe / type envelope (object OR json-string)
function env(x) { return parseMaybeJson(x); }

(async () => {
  const htmlPath = path.join(os.tmpdir(), 'w12-gauntlet.html');
  fs.writeFileSync(htmlPath, `<!DOCTYPE html><html><body>
    <input id="plain" value="" />
    <input id="combo" role="combobox" list="opts" value="" />
    <datalist id="opts"><option value="apple"><option value="banana"></datalist>
    <button id="b1" onclick="document.getElementById('out').textContent='clicked'">Go</button>
    <button id="b2" onclick="document.getElementById('out').textContent='two'">Two</button>
    <div id="out" style="width:120px;height:40px;background:#eee">init</div>
    <div id="big" style="width:300px;height:200px;background:linear-gradient(#123,#abc)">BIG</div>
  </body></html>`);
  const url = 'file://' + htmlPath;

  try {
    // ---------- S1: insertText fast-path ----------
    await cdp.navigate(url);
    const r1 = env(await cdp.type('#plain', 'hello fast path world'));
    const v1 = exVal(await cdp.executeJS("document.getElementById('plain').value"));
    record('S1 insertText fast-path', v1 === 'hello fast path world',
      `value="${v1}" verified=${r1 && r1.typedValueVerified}`);

    // ---------- S2: combobox per-char fallback ----------
    const r2 = env(await cdp.type('#combo', 'app'));
    const v2 = exVal(await cdp.executeJS("document.getElementById('combo').value"));
    record('S2 combobox typing', v2 === 'app', `value="${v2}" isCombobox=${r2 && r2.isCombobox}`);

    // ---------- S3: quickCapture region ----------
    const full = await cdp.screenshot();
    const quick = await cdp.quickCapture({ selector: '#big' });
    const fullB = ((full && (full.screenshot || full.data)) || '').length;
    const quickB = ((quick && (quick.screenshot || quick.data)) || '').length;
    record('S3 quickCapture smaller', quickB > 0 && quickB < fullB,
      `quick=${(quickB/1024).toFixed(1)}KB vs full=${(fullB/1024).toFixed(1)}KB`);

    // ---------- S4: cdpPipe batch ----------
    const r4 = env(await cdp.cdpPipe([
      { click: '#b1' },
      { type: { sel: '#plain', text: 'piped' } },
      { read: '#out' }
    ]));
    const r4ok = !!(r4 && r4.ok && Array.isArray(r4.results) && r4.results.length === 3);
    const outTxt = exVal(await cdp.executeJS("document.getElementById('out').textContent"));
    const v4 = exVal(await cdp.executeJS("document.getElementById('plain').value"));
    record('S4 cdpPipe batch', r4ok && outTxt === 'clicked' && v4 === 'piped',
      `steps=${r4 && r4.results ? r4.results.length : 0} ok=${r4 && r4.ok} out="${outTxt}" val="${v4}"`);

    // ---------- S5: cdpPipe fail-fast ----------
    const r5 = env(await cdp.cdpPipe([
      { click: '#b1' },
      { click: '#does-not-exist' },
      { click: '#b2' }
    ]));
    record('S5 cdpPipe fail-fast', !!(r5 && r5.ok === false && r5.failedAt === 1),
      `ok=${r5 && r5.ok} failedAt=${r5 && r5.failedAt}`);
    // step 3 must NOT have run: out stays 'clicked' (not 'two')
    const out5 = exVal(await cdp.executeJS("document.getElementById('out').textContent"));
    record('S5b fail-fast no side-effects', out5 === 'clicked', `out="${out5}" (b2 must not fire)`);

    // ---------- S6: dHash pre-gate marker ----------
    const avSrc = fs.readFileSync(path.join(REPO, 'src/tools/action-verifier.js'), 'utf8');
    record('S6 dHash pre-gate wired', avSrc.includes('[W11-DHASH'), 'marker in action-verifier.js');

  } catch (e) {
    record('FATAL', false, String((e && e.message) || e));
  } finally {
    try { await cdp.disconnect(); } catch (_) {}
  }

  const pass = results.filter(r => r.pass).length;
  console.log(`\nW12 GAUNTLET: ${pass}/${results.length} passed in ${((Date.now()-t0)/1000).toFixed(1)}s`);
  process.exit(pass === results.length ? 0 : 1);
})();
