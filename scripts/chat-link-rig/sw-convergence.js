#!/usr/bin/env node
/**
 * sw-convergence.js — W197
 *
 * QUESTION THIS ANSWERS (and nothing else):
 *   Does the running phone converge on ONE build id, or is it doomed to
 *   disagree with itself forever?
 *
 * WHY IT EXISTS
 *   deploy-gate C7 already compares the six stamp SITES for equality. That tells
 *   you the artifacts disagree. It does NOT tell you the consequence: chat.js's
 *   staleness protocol compares the service worker's own `_BUILD_ID` (channel A)
 *   against the id stamped into the page's `#hdr-build` chip (channel B), and W57
 *   guards the reload to ONCE PER TARGET BUILD (`yoy-sw-reloaded-for`). If A and B
 *   are two different builds, the phone either shows a permanent stale badge or
 *   burns its single reload and then goes quiet. Either way it never reports
 *   "current" — no matter how many times you deploy.
 *
 *   So this probe measures the CONSEQUENCE in a real browser, on the real origin,
 *   using the real protocol (postMessage SW_WHOAMI -> SW_BUILD, which is what
 *   sw.js L135-142 implements), rather than string-matching artifacts.
 *
 * FOUR CHANNELS, ALL MUST AGREE:
 *   1. pageBuild    `#hdr-build` textContent          (what the shell claims)
 *   2. swBuild      SW reply to SW_WHOAMI             (what the SW claims)
 *   3. stateBuild   `yoy-sw-state` -> `/build-id`     (what activate recorded)
 *   4. regQuery     `?v=` on the registered script URL (what the shell asked for)
 *
 * VERDICT / EXIT (three-valued, W194 discipline):
 *   CONVERGED    exit 0  — every measured channel present AND identical
 *   DIVERGENT    exit 1  — every channel measured, at least two disagree
 *   UNMEASURABLE exit 2  — a channel could not be measured. Never a pass.
 *
 * `--allow-divergence` changes the exit code only. It never changes the verdict.
 *
 * Usage:
 *   node scripts/chat-link-rig/sw-convergence.js
 *   node scripts/chat-link-rig/sw-convergence.js --json
 *   node scripts/chat-link-rig/sw-convergence.js --url=https://chat.yoyai.io/
 *   node scripts/chat-link-rig/sw-convergence.js --allow-divergence
 */
'use strict';

const HEX_ID = /^[0-9a-f]{6,40}$/;

/** Normalise one channel value. Anything that is not a bare hex build id is null. */
function norm(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return HEX_ID.test(s) ? s : null;
}

/**
 * Pure decision function — no network, no browser. Unit-tested in
 * src/tests/unit/w197-sw-convergence.test.js.
 *
 * @param {{pageBuild?:string, swBuild?:string, stateBuild?:string, regQuery?:string}} raw
 * @param {{registered?:boolean}} meta
 * @returns {{verdict:'CONVERGED'|'DIVERGENT'|'UNMEASURABLE', exitCode:number,
 *            id:string|null, sites:Object<string,string|null>,
 *            missing:string[], mismatches:string[], note:string|null}}
 */
function evaluateConvergence(raw, meta) {
  raw = raw || {};
  meta = meta || {};
  const ORDER = ['pageBuild', 'swBuild', 'stateBuild', 'regQuery'];
  const sites = {};
  for (const k of ORDER) sites[k] = norm(raw[k]);

  const missing = ORDER.filter((k) => sites[k] === null);
  const measured = ORDER.filter((k) => sites[k] !== null);

  // No service worker at all is NOT the same as "all channels blank".
  if (meta.registered === false) {
    return {
      verdict: 'UNMEASURABLE',
      exitCode: 2,
      id: null,
      sites,
      missing,
      mismatches: [],
      note: 'no service worker registered on this origin — nothing to converge',
    };
  }

  if (missing.length > 0) {
    return {
      verdict: 'UNMEASURABLE',
      exitCode: 2,
      id: measured.length ? sites[measured[0]] : null,
      sites,
      missing,
      mismatches: [],
      note: 'channel(s) not measurable: ' + missing.join(', ') + ' — blank is never a pass',
    };
  }

  const distinct = Array.from(new Set(ORDER.map((k) => sites[k])));
  if (distinct.length === 1) {
    return {
      verdict: 'CONVERGED',
      exitCode: 0,
      id: distinct[0],
      sites,
      missing: [],
      mismatches: [],
      note: null,
    };
  }

  // Majority id is reported as `id` for readability only; it carries no authority.
  const tally = {};
  for (const k of ORDER) tally[sites[k]] = (tally[sites[k]] || 0) + 1;
  const majority = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0];

  const mismatches = ORDER.filter((k) => sites[k] !== majority).map(
    (k) => k + '=' + sites[k] + ' (expected ' + majority + ')'
  );

  return {
    verdict: 'DIVERGENT',
    exitCode: 1,
    id: majority,
    sites,
    missing: [],
    mismatches,
    note: 'build id disagrees across channels — the staleness protocol can never settle',
  };
}

/** Human table. Kept dumb on purpose so evidence files read the same forever. */
function renderReport(result, extra) {
  const lines = [];
  lines.push('SW CONVERGENCE (W197)');
  lines.push('origin            : ' + ((extra && extra.url) || 'n/a'));
  lines.push('measured at       : ' + ((extra && extra.at) || new Date().toISOString()));
  lines.push('');
  lines.push('channel           value');
  lines.push('----------------  ----------------------------------------');
  for (const [k, v] of Object.entries(result.sites)) {
    lines.push(k.padEnd(16) + '  ' + (v === null ? '(not measurable)' : v));
  }
  if (extra && extra.staleBadge !== undefined) {
    lines.push('staleBadgeShown   ' + String(extra.staleBadge));
  }
  if (extra && extra.controllerBuild !== undefined) {
    lines.push('controllerBuild   ' + String(extra.controllerBuild));
  }
  lines.push('');
  lines.push('VERDICT: ' + result.verdict + '   exit=' + result.exitCode + '   id=' + (result.id || 'none'));
  if (result.note) lines.push('NOTE   : ' + result.note);
  for (const m of result.mismatches) lines.push('MISMATCH: ' + m);
  return lines.join('\n');
}

/* ─────────────────────────── browser half ─────────────────────────── */

async function launchBrowser() {
  const { chromium } = require('playwright');
  const attempts = [
    () => chromium.launch({ headless: true, channel: 'chrome' }),
    () => chromium.launch({ headless: true }),
  ];
  let lastErr = null;
  for (const a of attempts) {
    try {
      return await a();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('no chromium available');
}

async function probe(url) {
  const browser = await launchBrowser();
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  const facts = { registered: null, raw: {}, staleBadge: null, controllerBuild: null };
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });

    // 1. pageBuild — the chip the shell renders
    facts.raw.pageBuild = await page.evaluate(() => {
      const el = document.getElementById('hdr-build');
      return el ? (el.textContent || '').trim() : null;
    });

    // Is the stale badge lit? `hidden` is how chat.js toggles it.
    facts.staleBadge = await page.evaluate(() => {
      const el = document.getElementById('hdr-stale');
      if (!el) return null;
      return el.hasAttribute('hidden') ? false : true;
    });

    // Wait for a controller (first install needs claim/activate).
    facts.registered = await page
      .evaluate(async () => {
        if (!('serviceWorker' in navigator)) return false;
        const reg = await navigator.serviceWorker.getRegistration();
        if (!reg) return false;
        try {
          await navigator.serviceWorker.ready;
        } catch (e) {
          /* ready can hang with no controller; registration still counts */
        }
        return true;
      })
      .catch(() => null);

    if (facts.registered) {
      // 4. regQuery — what the shell asked for
      facts.raw.regQuery = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        const u = reg && (reg.active || reg.installing || reg.waiting);
        if (!u) return null;
        const url = u.scriptURL || '';
        const m = /[?&]v=([0-9a-zA-Z]+)/.exec(url);
        return m ? m[1] : null;
      });

      // 2. swBuild — ask the SW who it is, via the real SW_WHOAMI protocol
      facts.raw.swBuild = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration();
        const worker = navigator.serviceWorker.controller || (reg && reg.active);
        if (!worker) return null;
        return await new Promise((resolve) => {
          const ch = new MessageChannel();
          const timer = setTimeout(() => resolve(null), 5000);
          ch.port1.onmessage = (e) => {
            clearTimeout(timer);
            resolve(e.data && e.data.type === 'SW_BUILD' ? e.data.build : null);
          };
          try {
            worker.postMessage({ type: 'SW_WHOAMI' }, [ch.port2]);
          } catch (e) {
            clearTimeout(timer);
            resolve(null);
          }
        });
      });

      // 3. stateBuild — what activate() recorded in the persistent cache
      facts.raw.stateBuild = await page.evaluate(async () => {
        try {
          const c = await caches.open('yoy-sw-state');
          const r = await c.match('/build-id');
          return r ? (await r.text()).trim() : null;
        } catch (e) {
          return null;
        }
      });

      facts.controllerBuild = await page.evaluate(async () => {
        const c = navigator.serviceWorker.controller;
        if (!c) return null;
        return await new Promise((resolve) => {
          const ch = new MessageChannel();
          const timer = setTimeout(() => resolve(null), 5000);
          ch.port1.onmessage = (e) => {
            clearTimeout(timer);
            resolve(e.data && e.data.type === 'SW_BUILD' ? e.data.build : null);
          };
          try {
            c.postMessage({ type: 'SW_WHOAMI' }, [ch.port2]);
          } catch (e) {
            clearTimeout(timer);
            resolve(null);
          }
        });
      });
    }
    return facts;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

/* ─────────────────────────────── CLI ─────────────────────────────── */

async function main(argv) {
  const args = argv.slice(2);
  const json = args.includes('--json');
  const allow = args.includes('--allow-divergence');
  const urlArg = args.find((a) => a.startsWith('--url='));
  const url = urlArg ? urlArg.slice('--url='.length) : 'https://chat.yoyai.io/';

  let result;
  let facts = null;
  try {
    facts = await probe(url);
    result = evaluateConvergence(facts.raw, { registered: facts.registered });
  } catch (e) {
    result = evaluateConvergence(
      {},
      { registered: null }
    );
    result.note = 'probe failed: ' + String((e && e.message) || e);
  }

  const exitCode = allow && result.verdict === 'DIVERGENT' ? 0 : result.exitCode;

  if (json) {
    process.stdout.write(
      JSON.stringify(
        {
          url,
          at: new Date().toISOString(),
          verdict: result.verdict,
          exit: exitCode,
          id: result.id,
          sites: result.sites,
          missing: result.missing,
          mismatches: result.mismatches,
          note: result.note,
          staleBadge: facts ? facts.staleBadge : undefined,
          controllerBuild: facts ? facts.controllerBuild : undefined,
        },
        null,
        2
      ) + '\n'
    );
  } else {
    process.stdout.write(
      renderReport(result, {
        url,
        at: new Date().toISOString(),
        staleBadge: facts ? facts.staleBadge : undefined,
        controllerBuild: facts ? facts.controllerBuild : undefined,
      }) + '\n'
    );
  }
  process.exit(exitCode);
}

module.exports = { evaluateConvergence, norm, renderReport, probe };

if (require.main === module) {
  main(process.argv);
}
