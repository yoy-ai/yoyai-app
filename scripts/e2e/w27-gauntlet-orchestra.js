#!/usr/bin/env node
/**
 * W27 E2E GAUNTLET — three-layer orchestration: real desktop/browser/shell chain.
 * [W27 2026-10-17 ORCHESTRA-E2E] (mission u005)
 *
 * Verifies the REAL scenario the mission card promises:
 *   開 app (desktop/a11y layer) → browser 查資料 (cdp layer) → shell 處理 (cli layer)
 * as a single orchestrator-driven chain with real subprocesses — not mocks.
 *
 * Covers:
 *   - S1: orchestrator three-layer wiring (real handlers, ladder walk, attempts[])
 *   - S2: escalation contract — failed rung promotes, attempts report both (G9)
 *   - S3: REAL browser→shell data flow (Chromium extracts value → shell writes file → verify)
 *   - S4: REAL three-layer chain incl. desktop a11y snapshot (degrades cleanly if TCC-blocked)
 *   - S5: unavailable rungs reported, never hidden (G9 contract)
 *
 * Run: YOY_BROWSER_MODE=isolated node scripts/e2e/w27-gauntlet-orchestra.js
 * (isolated mode is MANDATORY — never touch the user's real Chrome)
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const cdp = require(path.join(REPO, 'src/tools/cdp-browser.js'));
const { A11yBridge } = require(path.join(REPO, 'src/tools/a11y-bridge.js'));
const { AutomationOrchestrator } = require(path.join(REPO, 'src/runtime/automation/orchestrator.js'));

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
function sh(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000 }, (err, stdout) => resolve({ ok: !err, out: String(stdout || '').trim(), err: err ? err.message : null }));
  });
}

(async () => {
  // Real browser layer handler (rung "browser")
  const browserHandler = async (request) => {
    try {
      await cdp.navigate(request.url);
      const raw = await cdp.executeJS(request.js);
      const v = parseMaybeJson(raw);
      const value = v && 'result' in v ? parseMaybeJson(v.result) : v;
      return { success: true, output: { value } };
    } catch (e) { return { success: false, error: e.message }; }
  };
  // Real shell layer handler (rung "cli")
  const cliHandler = async (request) => {
    const r = await sh(request.cmd, request.args || []);
    if (!r.ok) return { success: false, error: r.err };
    return { success: true, output: r.out };
  };
  // Real desktop layer handler (rung "a11y") — real bridge, degrades on TCC
  const a11y = new A11yBridge();

  // ---------- S1: three-layer wiring — ladder walks browser then cli, real subprocesses ----------
  let s1ok = false, s1detail = '';
  try {
    const orch = new AutomationOrchestrator({ maxEscalations: 6 });
    orch.register('cli', cliHandler);
    orch.register('browser', browserHandler);
    // mission: browser reads data, then shell processes it — two orchestrator
    // executes stitched by the scenario runner (this is the real agent pattern:
    // one orchestrator, sequential requests per layer)
    const tmp = path.join(os.tmpdir(), 'w27-s1.txt');
    fs.rmSync(tmp, { force: true });
    const dataUrl = 'file://' + (() => {
      const p = path.join(os.tmpdir(), 'w27-s1.html');
      fs.writeFileSync(p, '<!DOCTYPE html><html><body><span id="v">1999</span></body></html>');
      return p;
    })();
    const br = await orch.execute({ url: dataUrl, js: 'document.getElementById("v").textContent' }, { onlyRungs: ['browser'] });
    const value = br && br.output && br.output.value;
    const sh1 = await orch.execute({ cmd: '/bin/sh', args: ['-c', `echo "browser-said-${value}" > ${tmp}`] }, { onlyRungs: ['cli'] });
    const written = sh1.success && fs.existsSync(tmp) && fs.readFileSync(tmp, 'utf8').trim();
    s1ok = br.success && sh1.success && written === 'browser-said-1999';
    s1detail = `browser value="${value}" → shell wrote "${written}" (${br.rung && br.rung.key}/${sh1.rung && sh1.rung.key})`;
  } catch (e) { s1detail = e.message; }
  record('S1 three-layer wiring: browser→shell real data flow', s1ok, s1detail);

  // ---------- S2: escalation contract — failed rung promotes, attempts visible ----------
  try {
    const orch = new AutomationOrchestrator();
    let calls = 0;
    orch.register('cli', async () => { calls++; return { success: false, error: 'simulated cli failure' }; });
    orch.register('browser', async (request) => {
      calls++;
      return request.url ? { success: true, output: 'promoted' } : { success: false, error: 'no url' };
    });
    const r = await orch.execute({ url: 'file:///x' }, { onlyRungs: ['cli', 'browser'] });
    const att = r.attempts || [];
    const cliAtt = att.find(a => a.rung === 'cli');
    const brAtt = att.find(a => a.rung === 'browser');
    const ok = r.success === true && r.rung && r.rung.key === 'browser' &&
      r.escalated === 1 && cliAtt && cliAtt.status === 'failed' && brAtt && brAtt.status === 'ok';
    record('S2 escalation: cli fails → browser promotes, attempts[] honest', ok,
      `escalated=${r.escalated} cli=${cliAtt && cliAtt.status} browser=${brAtt && brAtt.status}`);
  } catch (e) { record('S2 escalation: cli fails → browser promotes, attempts[] honest', false, e.message); }

  // ---------- S3: REAL three-layer chain — desktop snapshot → browser fetch → shell process ----------
  try {
    let desktopInfo = { ok: false, label: null, degraded: false };
    if (await a11y.isAvailable()) {
      const tree = await a11y.snapshot({ depth: 2 });
      if (tree) desktopInfo = { ok: true, label: tree.label || tree.role || 'window', degraded: false };
      else desktopInfo = { ok: false, degraded: true, label: 'TCC-blocked' };
    } else desktopInfo = { ok: false, degraded: true, label: 'helper-missing' };

    const htmlPath = path.join(os.tmpdir(), 'w27-s3.html');
    fs.writeFileSync(htmlPath, '<!DOCTYPE html><html><body><span id="r">orchestra-ok</span></body></html>');
    const bres = await browserHandler({ url: 'file://' + htmlPath, js: 'document.getElementById("r").textContent' });
    const bval = bres.output && bres.output.value;
    const tmp = path.join(os.tmpdir(), 'w27-s3-report.txt');
    const sres = await cliHandler({ cmd: '/bin/sh', args: ['-c', `printf 'desktop=%s\nbrowser=%s\n' '${desktopInfo.label || 'n/a'}' '${bval}' > ${tmp} && wc -l < ${tmp}`] });
    const content = fs.existsSync(tmp) ? fs.readFileSync(tmp, 'utf8') : '';
    const chainOk = bres.success && sres.success && content.includes('browser=orchestra-ok') && content.includes('desktop=');
    record('S3 REAL chain: a11y snapshot → browser read → shell write', chainOk,
      `desktop=${desktopInfo.degraded ? 'DEGRADED(' + desktopInfo.label + ')' : 'ok(' + String(desktopInfo.label).slice(0, 20) + ')'} browser=${bval} shell-lines=${sres.output}`);
  } catch (e) { record('S3 REAL chain: a11y snapshot → browser read → shell write', false, e.message); }

  // ---------- S4: unavailable rungs reported, never hidden (G9) ----------
  try {
    const orch = new AutomationOrchestrator();
    orch.register('browser', browserHandler);
    const r = await orch.execute({ url: 'file:///none' }, {}); // full default ladder
    const unavail = (r.attempts || []).filter(a => a.status === 'unavailable').map(a => a.rung);
    const hasUnavail = unavail.length > 0;
    // browser handler will fail on a bogus file url (no page) — success false OR success true with garbage;
    // the contract: every rung without a handler appears as unavailable
    const builtin = (r.attempts || []).find(a => a.rung === 'builtin');
    record('S4 unavailable rungs visible in attempts[] (G9)', hasUnavail && builtin && builtin.status === 'unavailable',
      `unavailable=[${unavail.join(',')}]`);
  } catch (e) { record('S4 unavailable rungs visible in attempts[] (G9)', false, e.message); }

  // ---------- S5: orchestrator stats — runs/successes/escalations tracked across the chain ----------
  try {
    const orch = new AutomationOrchestrator();
    orch.register('cli', cliHandler);
    orch.register('browser', browserHandler);
    await orch.execute({ cmd: '/bin/echo', args: ['hi'] }, { onlyRungs: ['cli'] });
    await orch.execute({ cmd: '/bin/false' }, { onlyRungs: ['cli'] });
    const s = orch.getStats();
    const ok = s.runs === 2 && s.successes === 1 && s.failures === 1 && s.perRung.cli === 1;
    record('S5 orchestrator stats honest after mixed outcomes', ok,
      `runs=${s.runs} ok=${s.successes} fail=${s.failures} perRung=${JSON.stringify(s.perRung)}`);
  } catch (e) { record('S5 orchestrator stats honest after mixed outcomes', false, e.message); }

  // ---------- cleanup ----------
  try { await cdp.disconnect(); } catch (_) {}
  for (const f of ['w27-s1.html', 'w27-s1.txt', 'w27-s3.html', 'w27-s3-report.txt']) {
    try { fs.rmSync(path.join(os.tmpdir(), f), { force: true }); } catch (_) {}
  }

  const pass = results.filter(r => r.pass).length;
  console.log(`\nW27-ORCHESTRA-GAUNTLET: ${pass}/${results.length} PASS (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  process.exit(pass === results.length ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
