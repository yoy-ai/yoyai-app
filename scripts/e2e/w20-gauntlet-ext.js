#!/usr/bin/env node
/**
 * W20 E2E GAUNTLET EXTENSION — real-Chromium verification of W13-W19 capabilities.
 * [W20 2026-10-17 E2E-GAUNTLET-EXT]
 *
 * Covers (W12 gauntlet already covers W8-W11):
 *   - W17 listTabs enrich: favicon + authHint derived per-tab
 *   - W18 handleModal: chain dismiss (cookie->login->survey), safe-only buttons
 *   - W13/W16 AME dispatch smoke: mission tools registered & invocable at SDK tier
 *   - W19 timeoutMs: schema exposure (source-contract, desktop layer verified in unit)
 *
 * Run: YOY_BROWSER_MODE=isolated node scripts/e2e/w20-gauntlet-ext.js
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');

const REPO = path.resolve(__dirname, '..', '..');
const cdp = require(path.join(REPO, 'src/tools/cdp-browser.js'));

const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
function parseMaybeJson(x) {
  if (typeof x !== 'string') return x;
  try { return JSON.parse(x); } catch (_) { return x; }
}

(async () => {
  // ---------- S1: W17 listTabs enrich (favicon + authHint) ----------
  try {
    const htmlPath = path.join(os.tmpdir(), 'w20-enrich.html');
    fs.writeFileSync(htmlPath, `<!DOCTYPE html><html><body><h1>tab enrich test</h1></body></html>`);
    await cdp.navigate('file://' + htmlPath);
    const r = await cdp.listTabs();
    const tabs = parseMaybeJson(r);
    const arr = Array.isArray(tabs) ? tabs : (tabs && tabs.tabs) || [];
    const cur = arr.find(t => String(t.url || '').includes('w20-enrich')) || arr[0];
    const hasFav = cur && typeof cur.favicon === 'string' && cur.favicon.length >= 0;
    const hasAuth = cur && typeof cur.authHint === 'string' && cur.authHint.length > 0;
    record('W17 tab-enrich fields (favicon+authHint)', hasFav && hasAuth, `favicon="${cur.favicon}" authHint="${cur.authHint}" (${arr.length} tabs)`);
    // auth-page URL heuristic
    record('W17 authHint heuristics sane', cur.authHint === 'unknown' || cur.authHint === 'likely-auth-page' || cur.authHint === 'likely-authed', `value=${cur.authHint}`);
  } catch (e) { record('W17 tab-enrich fields', false, e.message); }

  // ---------- S2: W18 handleModal chain (cookie -> login -> survey) ----------
  try {
    const htmlPath = path.join(os.tmpdir(), 'w20-chain.html');
    fs.writeFileSync(htmlPath, `<!DOCTYPE html><html><body>
      <div id="marker" style="width:100px;height:30px;background:#cfc">blocked</div>
      <div id="m1" role="dialog" aria-modal="true" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:9999">
        <div style="background:#fff;padding:20px"><p>We use cookies</p><button id="m1b" onclick="document.getElementById('m1').style.display='none';document.getElementById('m2').style.display='flex'">Got it</button></div>
      </div>
      <div id="m2" role="dialog" aria-modal="true" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.5);display:none;align-items:center;justify-content:center;z-index:9998">
        <div style="background:#fff;padding:20px"><p>Please log in</p><button id="m2b" onclick="document.getElementById('m2').style.display='none';document.getElementById('m3').style.display='flex'">Close</button></div>
      </div>
      <div id="m3" role="dialog" aria-modal="true" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.5);display:none;align-items:center;justify-content:center;z-index:9997">
        <div style="background:#fff;padding:20px"><p>Quick survey?</p><button id="m3b" onclick="document.getElementById('m3').style.display='none';document.getElementById('marker').textContent='clear'">Dismiss</button></div>
      </div>
    </body></html>`);
    await cdp.navigate('file://' + htmlPath);
    // chain-dismiss all three via safe buttons
    const out = parseMaybeJson(await cdp.handleModal('click', 'Got it'));
    const out2 = parseMaybeJson(await cdp.handleModal('click', 'Close'));
    const out3 = parseMaybeJson(await cdp.handleModal('click', 'Dismiss'));
    // final: read should say no modal. NOTE: handleModal contract = modalPresent field (not present)
    const fin = parseMaybeJson(await cdp.handleModal('read'));
    console.log('W18-DBG out1=' + JSON.stringify(out).slice(0,160) + ' out2.ok=' + (out2&&out2.ok) + ' modalPresent=' + (out2&&out2.modalPresent) + ' chained=' + (out&&out.chained) + ' out3.ok=' + (out3&&out3.ok));
    const cleared = await cdp.executeJS("document.getElementById('marker').textContent");
    const cv = parseMaybeJson(cleared);
    const marker = (cv && (cv.result !== undefined ? parseMaybeJson(cv.result) : cv)) || '';
    const okFin = fin && fin.modalPresent === false;
    record('W18 modal chain dismissed 3-deep', okFin && String(marker).includes('clear'), `final present=${fin && fin.present} marker="${marker}"`);
  } catch (e) { record('W18 modal chain dismissed 3-deep', false, e.message); }

  // ---------- S3: W13/W16 AME dispatch smoke (tools reachable at tier-1) ----------
  try {
    const sdkTools = require(path.join(REPO, 'src/runtime/sdk/tools.js'));
    const fns = sdkTools.toolsForTier ? sdkTools.toolsForTier(1) : null;
    const names = fns ? Object.keys(fns) : [];
    const hasPlan = names.includes('mission_plan');
    const hasList = names.includes('mission_list');
    const hasStatus = names.includes('mission_status');
    record('W13/W16 AME tools dispatched at TIER1', hasPlan && hasList && hasStatus, `${names.length} tools; mission_plan=${hasPlan} list=${hasList} status=${hasStatus}`);
    // invoke mission_list (safe read-only) — must return a string, not throw
    const invoked = hasList ? await fns.mission_list.execute({}) : null;
    const invOk = typeof invoked === 'string' && invoked.length >= 0;
    record('W13 mission_list invocable end-to-end', invOk, `ret type=${typeof invoked}, ${invoked ? String(invoked).slice(0, 80) : ''}`);
  } catch (e) { record('W13/W16 AME tools dispatched at TIER1', false, e.message); }

  // ---------- S4: W19 timeoutMs schema exposure (source contract) ----------
  try {
    const src = fs.readFileSync(path.join(REPO, 'src/runtime/sdk/tools.js'), 'utf8');
    const hasSchema = /timeoutMs:\s*\{\s*type:\s*"number"/.test(src);
    const hasCap = /max 10000/.test(src);
    const bottom = fs.readFileSync(path.join(REPO, 'src/tool-handlers/a11y-tools.js'), 'utf8');
    const hasBottom = /Math\.min\(parseInt\(args\.timeoutMs/.test(bottom);
    record('W19 timeoutMs exposed at LLM layer + bottom polls', hasSchema && hasCap && hasBottom, `schema=${hasSchema} cap=${hasCap} bottom=${hasBottom}`);
  } catch (e) { record('W19 timeoutMs exposed at LLM layer + bottom polls', false, e.message); }

  // ---------- summary ----------
  const pass = results.filter(r => r.pass).length;
  console.log(`\nW20-GAUNTLET-EXT: ${pass}/${results.length} PASS`);
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
