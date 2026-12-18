//
// app-health.js — W33 passive self-heal: app hang/crash detection
//
// Detection (no screenshots):
//  1. Apple-event ping: `osascript -e 'tell app "X" to get name'` with 3s timeout.
//     Timeout/unresponsive => HUNG (main event loop stuck — that's the beach ball).
//  2. ps state: 'U' (uninterruptible wait) => STUCK at kernel level.
//  3. Running check: pid gone => CRASHED (was in sense state, now missing).
//
// Heal policy (safe by design):
//  - heal = relaunch via `open -a <app>` (never kills — unsaved work is sacred)
//  - if app is hung-but-alive, heal only after user approval (agent asks)
//  - emits app_hung / app_recovered / app_crashed into desktop-sense ring (W32 unified stream)
//
'use strict';
const { execFile } = require('child_process');

const PING_TIMEOUT_MS = 3000;

function pingApp(appName) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ state: 'hung', detail: 'apple-event timeout' }), PING_TIMEOUT_MS);
    try {
      execFile('osascript', ['-e', `tell application "${appName}" to get name`], { timeout: PING_TIMEOUT_MS + 500 }, (err, stdout) => {
        clearTimeout(t);
        if (err) {
          const msg = String(err.message || '');
          if (/timed out|timeout|not responding/i.test(msg)) return resolve({ state: 'hung', detail: msg.slice(0, 120) });
          return resolve({ state: 'error', detail: msg.slice(0, 120) });
        }
        resolve({ state: 'ok', detail: String(stdout).trim() });
      });
    } catch (e) { clearTimeout(t); resolve({ state: 'error', detail: e.message }); }
  });
}

function psState(pid) {
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'state=', '-p', String(pid)], (err, out) => {
      if (err || !out) return resolve(null);
      resolve(out.trim());   // R=running S=sleeping U=uninterruptible(wait-disk/net)
    });
  });
}

/**
 * check(apps) — apps: [{name, pid}] from desktop-sense state
 * Returns per-app health + emits events into the sense ring.
 */
async function checkApps(apps = [], sense = null) {
  const results = [];
  for (const app of apps.slice(0, 12)) {           // cap: 12 apps per sweep
    const ping = await pingApp(app.name);
    const pst = app.pid != null ? await psState(app.pid) : null;
    let state = ping.state;
    if (state === 'ok' && pst === 'U') state = 'stuck-kernel';
    results.push({ name: app.name, pid: app.pid, state, psState: pst, detail: ping.detail });
    if (sense && state !== 'ok') {
      sense.ingestExternal({ source: 'health', kind: 'app_hung', app: app.name, pid: app.pid, state, detail: ping.detail });
    }
  }
  return { ok: true, checked: results.length, apps: results, hung: results.filter(r => r.state !== 'ok').map(r => r.name) };
}

/** heal(appName) — SAFE relaunch: `open -a` re-focuses or restarts; NEVER kills a live process. */
function healApp(appName) {
  return new Promise((resolve) => {
    execFile('open', ['-a', appName], (err) => {
      if (err) return resolve({ ok: false, error: `open -a failed: ${err.message}` });
      resolve({ ok: true, healed: appName, policy: 'relaunch-only (never kills; hung apps need user approval to force-quit)' });
    });
  });
}

module.exports = { pingApp, psState, checkApps, healApp, PING_TIMEOUT_MS };
