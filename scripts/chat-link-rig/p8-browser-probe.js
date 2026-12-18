#!/usr/bin/env node
'use strict';
/**
 * [W218 / P8 2026-10-27] REAL-BROWSER probe of the Chat Link phone shell.
 *
 * WHY THIS EXISTS
 * ---------------
 * W217 recorded two claims about production that were DERIVED FROM CODE PATHS,
 * not measured:
 *   F4a  "SW_WHOAMI.build != buildid.txt  =>  the stale badge lights forever"
 *   F4b  "VERSIONED_SHELL is aliased under ?v=<SW build>, the page asks
 *         ?v=<page build>  =>  the sets are disjoint  =>  offline reload of
 *         /chat.js?v=... fails with net::ERR_FAILED and no app code runs"
 * Both are falsifiable in one Chromium session, and both were falsifiable by
 * reading the code more carefully:
 *   - chat.js `_swCheckStaleness()` uses `serverBuild || swBuild` as the target
 *     and calls `_markStale(null)` when target === pageBuild. The server is
 *     declared the authority, so a diverged SW id is MASKED, not surfaced.
 *   - sw.js `networkFirst()` has the [W55] bare-URL fallback: on a cache miss
 *     for the versioned key it retries `cache.match(<url with no search>)`,
 *     and '/chat.js' IS in the precached SHELL. So a disjoint `?v=` set may
 *     still boot offline.
 * This probe measures which of those readings production actually exhibits.
 * A derived claim that turns out to be false is still worth the wave: it means
 * C9's acceptance criteria were partly aimed at the wrong defect.
 *
 * WHAT IT MEASURES (all from a real Chromium, no mocking)
 *   1. SW registration / controller / scriptURL, and whether a SW really
 *      controls this page (without that, everything below is meaningless).
 *   2. The page's OWN boot verdict: window.__yoyBuildProbe {page, target,
 *      server, serverWhy, sw} — written by chat.js, so it is the same data the
 *      diagnostics panel reads.
 *   3. The rendered stale badge: #hdr-stale hidden / textContent / title.
 *   4. Cache inventory: every cache name, and which keys carry a `?v=` alias.
 *   5. Offline behaviour, three requests, with a deliberate negative control:
 *        POS  /chat.js?v=<SW build>   -> alias must exist   -> expect OK
 *        KEY  /chat.js?v=<page build>  -> the real-world ask -> the question
 *        NEG  /chat.js?v=deadbeefdead  -> must FAIL          -> proves offline
 *             is really offline and that a genuine miss is reported as a miss
 *   6. A real offline navigation: page.reload() and then ask whether the app
 *      code actually ran (`typeof window.toggleSpeaker`). requestfailed events
 *      are captured so an ERR_FAILED is quoted, not inferred.
 *
 * HONESTY RULES BAKED IN
 *   - `offline:true` is asserted by Chromium's own context flag AND verified by
 *     the NEG control failing. If NEG does not fail, the run is INVALID and the
 *     script exits 1 rather than reporting a green.
 *   - Anything unreadable is recorded as null + `why`, never as a pass.
 *   - The probe writes raw JSON next to a human log; nothing is summarised in
 *     place of the evidence.
 *
 * USAGE
 *   node scripts/chat-link-rig/p8-browser-probe.js
 *   P8_ORIGIN=http://localhost:8080 node ...   # against a local deploy copy
 * Output: <cwd>/evidence/W218/p8-browser.json + p8-browser.log
 */

const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ORIGIN = (process.env.P8_ORIGIN || 'https://chat.yoyai.io').replace(/\/$/, '');
const OUT_DIR = process.env.P8_OUT || path.join(process.cwd(), 'evidence', 'W218');
const SW_READY_TIMEOUT = 25000;
const DIAG_TIMEOUT = 20000;

const logLines = [];
function log(...args) {
  const line = args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ');
  logLines.push(line);
  console.log(line); // eslint-disable-line no-console
}

const record = {
  probe: 'p8-browser',
  wave: 'W218',
  origin: ORIGIN,
  startedAt: new Date().toISOString(),
  chromium: null,
  sw: null,
  bootProbe: null,
  badge: null,
  caches: null,
  offline: null,
  offlineReload: null,
  controls: {},
  errors: [],
  verdict: null,
};

function sha(text) {
  // short stable fingerprint of a JS value, for evidence only
  return require('crypto').createHash('sha256').update(String(text)).digest('hex').slice(0, 12);
}

async function waitForBootProbe(page) {
  const deadline = Date.now() + DIAG_TIMEOUT;
  // eslint-disable-next-line no-await-in-loop
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    const p = await page.evaluate(() => window.__yoyBuildProbe || null).catch(() => null);
    if (p) return p;
    // eslint-disable-next-line no-await-in-loop
    await page.waitForTimeout(500);
  }
  return null;
}

async function readCaches(page) {
  return page.evaluate(async () => {
    if (!('caches' in window)) return { why: 'no-cache-storage' };
    const names = await caches.keys();
    const out = { names, perCache: {}, versionedKeys: [], bareKeys: [] };
    for (const n of names) {
      const c = await caches.open(n);
      const keys = (await c.keys()).map((r) => r.url);
      out.perCache[n] = { count: keys.length, keys };
      for (const u of keys) {
        let p;
        try {
          p = new URL(u);
        } catch (_) {
          continue;
        }
        if (p.searchParams.get('v')) out.versionedKeys.push(u);
        else out.bareKeys.push(u);
      }
    }
    return out;
  });
}

/** Offline request matrix, run IN the page so the service worker is in the path. */
async function offlineMatrix(page, keys) {
  return page.evaluate(async (k) => {
    async function probe(url) {
      const t0 = Date.now();
      try {
        const res = await fetch(url, { cache: 'no-store' });
        const body = await res.text();
        return {
          url,
          ok: true,
          status: res.status,
          bytes: body.length,
          ms: Date.now() - t0,
          head: body.slice(0, 40),
          fromServiceWorker: !!res.headers.get('x-yoy-offline-history'),
        };
      } catch (e) {
        return {
          url,
          ok: false,
          error: String((e && e.message) || e),
          name: (e && e.name) || null,
          ms: Date.now() - t0,
        };
      }
    }
    // ── NEGATIVE CONTROL, corrected after the first run ──────────────────────
    // First run used /chat.js?v=deadbeefdead and it SUCCEEDED offline, which
    // proved nothing about either claim: sw.js networkFirst() ends with the
    // [W55] bare-URL fallback `cache.match(<url with no search>)`, and
    // '/chat.js' is in the precached SHELL — so ANY ?v= value on a precached
    // asset resolves offline. A control has to be a resource that is in NO
    // cache, or it cannot distinguish "offline" from "online".
    // A random, never-precached path is the only honest control.
    const never = '/p8-never-cached-' + Math.random().toString(36).slice(2, 10) + '.js';
    return {
      positiveAlias: await probe('/chat.js?v=' + k.sw),
      pageAsks: await probe('/chat.js?v=' + k.page),
      mismatchVersion: await probe('/chat.js?v=deadbeefdead'),
      bareControl: await probe('/chat.js'),
      negativeControl: await probe(never),
      stringsPageAsks: await probe('/strings.js?v=' + k.page),
    };
  }, keys);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'p8-profile-'));
  const consoleLines = [];
  const failedRequests = [];

  // A persistent profile is required, not cosmetic: a fresh ephemeral context
  // would still register a SW, but it would prove nothing about a device that
  // has been carrying caches for weeks. This profile survives the whole run and
  // is thrown away afterwards, so runs stay independent.
  // Real Google Chrome when present, bundled Chromium otherwise.
  // Rationale: Playwright's bundled build is pinned to a download the machine
  // may not have (measured today: it asks for chromium_headless_shell-1243 while
  // the cache holds 1217). Using the installed browser is both available and
  // stronger evidence — it is the same engine a desktop user actually has.
  const CHROME_PATHS = [
    process.env.P8_CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean);
  const executablePath = CHROME_PATHS.find((p) => {
    try {
      return fs.existsSync(p);
    } catch (_) {
      return false;
    }
  });
  record.browserEngine = executablePath ? 'chrome-installed' : 'playwright-bundled-chromium';
  record.executablePath = executablePath || '<bundled>';
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-first-run', '--disable-features=Translate,MediaRouter'],
    viewport: { width: 390, height: 844 }, // iPhone 14 logical width — the field case
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const browser = context.browser();
  record.chromium = {
    version: browser ? browser.version() : 'unknown',
    userDataDir: '<tmp persistent>',
  };
  const page = context.pages()[0] || (await context.newPage());
  page.on('console', (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => consoleLines.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) =>
    failedRequests.push({ url: r.url(), reason: (r.failure() && r.failure().errorText) || 'unknown' })
  );

  try {
    // ── 1. load the shell ────────────────────────────────────────────────────
    log(`\n=== [1] navigate ${ORIGIN}/ ===`);
    const resp = await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    log(`navigation status=${resp && resp.status()} url=${page.url()}`);

    // ── 2. service worker must actually control the page ─────────────────────
    log('\n=== [2] service worker registration ===');
    const sw = await page.evaluate(async (t) => {
      if (!('serviceWorker' in navigator)) return { why: 'no-sw-api' };
      const withTimeout = (p, ms, tag) =>
        Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(tag)), ms))]);
      let reg = null;
      try {
        reg = await withTimeout(navigator.serviceWorker.ready, t, 'sw-ready-timeout');
      } catch (e) {
        const regs = await navigator.serviceWorker.getRegistrations();
        return {
          why: String(e.message),
          registrations: regs.map((r) => ({
            scope: r.scope,
            active: r.active && r.active.state,
            scriptURL: (r.active && r.active.scriptURL) || null,
            installing: !!r.installing,
            waiting: !!r.waiting,
          })),
          controller: !!navigator.serviceWorker.controller,
        };
      }
      return {
        scope: reg.scope,
        activeState: reg.active && reg.active.state,
        scriptURL: (reg.active && reg.active.scriptURL) || null,
        controller: !!navigator.serviceWorker.controller,
        controllerScriptURL:
          (navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL) || null,
      };
    }, SW_READY_TIMEOUT);
    record.sw = sw;
    log(sw);

    // ── 2b. the FIRST run of this probe measured nothing useful here ─────────
    // Measured 2026-10-27 16:41 local: `ready` resolves while the worker is
    // still 'activating' and `navigator.serviceWorker.controller` is false, so
    // `_swActiveBuild()` returned null and the "alias" test asked for
    // /chat.js?v=null. A null key is not a weak measurement, it is a different
    // question. So: wait for the controller, then ask the controller directly.
    log('\n=== [2b] wait for controller, then SW_WHOAMI ===');
    const ctrlWait = await page.evaluate(async () => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (navigator.serviceWorker.controller) {
          return {
            controlled: true,
            waitedMs: 15000 - (deadline - Date.now()),
            scriptURL: navigator.serviceWorker.controller.scriptURL,
            state: navigator.serviceWorker.controller.state,
          };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      return { controlled: false, waitedMs: 15000 };
    });
    log(ctrlWait);
    record.controllerWait = ctrlWait;

    const whoami = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const ctrl = navigator.serviceWorker && navigator.serviceWorker.controller;
          if (!ctrl) return resolve({ build: null, why: 'no-controller' });
          const ch = new MessageChannel();
          const t = setTimeout(() => resolve({ build: null, why: 'timeout' }), 3000);
          ch.port1.onmessage = (ev) => {
            clearTimeout(t);
            const d = ev.data || {};
            resolve({ build: d.build || null, cache: d.cache || null, type: d.type, why: 'ok' });
          };
          try {
            ctrl.postMessage({ type: 'SW_WHOAMI' }, [ch.port2]);
          } catch (e) {
            clearTimeout(t);
            resolve({ build: null, why: 'post-failed: ' + e.message });
          }
        })
    );
    record.swWhoami = whoami;
    log(whoami);

    // ── 3. the page's own boot verdict ───────────────────────────────────────
    log('\n=== [3] window.__yoyBuildProbe (written by chat.js on boot) ===');
    const bootProbe = await waitForBootProbe(page);
    record.bootProbe = bootProbe;
    if (bootProbe) {
      record.bootProbe.fingerprint = sha(JSON.stringify(bootProbe));
      log(bootProbe);
    } else {
      log('NOT WRITTEN within ' + DIAG_TIMEOUT + 'ms — recorded as null (not as "not stale")');
    }

    // ── 4. rendered stale badge ──────────────────────────────────────────────
    log('\n=== [4] rendered #hdr-stale badge ===');
    const badge = await page.evaluate(() => {
      const stale = document.getElementById('hdr-stale');
      const build = document.getElementById('hdr-build');
      const ver = document.getElementById('hdr-ver');
      return {
        buildText: build ? build.textContent.trim() : null,
        staleExists: !!stale,
        staleHidden: stale ? stale.hidden : null,
        staleText: stale ? stale.textContent : null,
        staleTitle: stale ? stale.getAttribute('title') : null,
        headerVisible: ver ? !!(ver.offsetParent || (ver.getClientRects() || []).length) : null,
      };
    });
    record.badge = badge;
    log(badge);

    // ── 5. cache inventory: does the ?v= alias set intersect the page's asks? ─
    log('\n=== [5] cache inventory ===');
    const caches = await readCaches(page);
    record.caches = caches;
    log(`caches: ${JSON.stringify(caches.names)}`);
    for (const n of caches.names || []) {
      log(`  ${n}: ${caches.perCache[n].count} entries`);
    }
    log(`versioned keys (${(caches.versionedKeys || []).length}):`);
    for (const u of caches.versionedKeys || []) log('  ' + u);

    // ── 6. offline matrix ────────────────────────────────────────────────────
    // The SW build comes from SW_WHOAMI (authoritative, asked of the live
    // controller), NOT from the boot probe: the boot probe ran before the
    // controller existed and recorded sw:null. Using the null would have made
    // the "positive alias" case a request for ?v=null — a different question.
    const keys = {
      page: (badge.buildText || '').trim(),
      sw: (record.swWhoami && record.swWhoami.build) || null,
    };
    log(`\n=== [6] offline matrix — page build=${keys.page} sw build=${keys.sw} ===`);
    await context.setOffline(true);
    const matrix = await offlineMatrix(page, keys);
    record.offline = matrix;
    for (const [name, r] of Object.entries(matrix)) {
      log(
        `${name}: ${r.ok ? `OK ${r.status} ${r.bytes}B ${r.ms}ms` : `FAIL ${r.name} ${r.error} ${r.ms}ms`}  (${r.url})`
      );
    }

    // Validating the instrument itself: if the negative control SUCCEEDS while
    // offline, we were never offline and every other line is noise.
    record.controls.negativeControlFailed = matrix.negativeControl.ok === false;
    record.controls.positiveAliasOk = matrix.positiveAlias.ok === true;
    if (!record.controls.negativeControlFailed) {
      record.errors.push(
        'INVALID RUN: negative control /chat.js?v=deadbeefdead succeeded while offline — offline was not actually enforced'
      );
    }

    // ── 7. real offline navigation (what a phone in a lift actually does) ────
    log('\n=== [7] real offline reload ===');
    const failsBefore = failedRequests.length;
    let reloadError = null;
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 });
    } catch (e) {
      reloadError = String(e.message);
    }
    const afterReload = await page
      .evaluate(() => ({
        hasToggleSpeaker: typeof window.toggleSpeaker,
        hasYoyBuildProbe: !!window.__yoyBuildProbe,
        hdrBuild: (document.getElementById('hdr-build') || {}).textContent || null,
        msgsExists: !!document.getElementById('msgs'),
        bodyLen: document.body ? document.body.innerHTML.length : 0,
        title: document.title,
      }))
      .catch((e) => ({ why: String(e.message) }));
    record.offlineReload = {
      reloadError,
      after: afterReload,
      failedRequests: failedRequests.slice(failsBefore),
      failedTotal: failedRequests.length - failsBefore,
    };
    log(`reload error: ${reloadError || 'none'}`);
    log(afterReload);
    log(`requestfailed during reload (${record.offlineReload.failedTotal}):`);
    for (const f of record.offlineReload.failedRequests) log(`  ${f.reason}  ${f.url}`);

    await context.setOffline(false);

    // ── 8. verdict ───────────────────────────────────────────────────────────
    const swBuild = keys.sw;
    const pageBuild = keys.page;
    const divergent = !!(swBuild && pageBuild && swBuild !== pageBuild);
    const aliasOk = matrix.positiveAlias.ok === true;
    const pageAskOk = matrix.pageAsks.ok === true;
    const appBootedOffline = afterReload && afterReload.hasToggleSpeaker === 'function';
    const badgeLit = badge.staleExists && badge.staleHidden === false;

    record.verdict = {
      buildIds: { page: pageBuild, sw: swBuild, server: bootProbe && bootProbe.server, serverWhy: bootProbe && bootProbe.serverWhy },
      swPageDivergent: divergent,
      badgeLit,
      badgeTargetWasServer:
        !!(bootProbe && bootProbe.server && bootProbe.server === pageBuild && divergent),
      // F4a as PLAN stated it: "SW_WHOAMI.build != buildid.txt => badge lights forever"
      f4a_badgeLightsForever: badgeLit === true && divergent === true,
      // F4b as PLAN stated it: "disjoint ?v= sets => offline reload of chat.js ERR_FAILED"
      f4b_offlineAppCodeFails: pageAskOk === false || appBootedOffline === false,
      offlineAppCodeAnswered: pageAskOk,
      offlineAppBooted: appBootedOffline,
      negativeControlFailed: record.controls.negativeControlFailed,
      note:
        'f4a_* / f4b_* are named after the PLAN claims they test; false means production does NOT exhibit the derived defect.',
    };
    log('\n=== [8] verdict ===');
    log(record.verdict);

    record.consoleTail = consoleLines.slice(-40);
    record.finishedAt = new Date().toISOString();

    const bad = record.errors.length > 0;
    fs.writeFileSync(path.join(OUT_DIR, 'p8-browser.json'), JSON.stringify(record, null, 2));
    fs.writeFileSync(path.join(OUT_DIR, 'p8-browser.log'), logLines.join('\n') + '\n');
    log(`\nwrote ${path.join(OUT_DIR, 'p8-browser.json')}`);
    log(`EXIT=${bad ? 1 : 0}`);
    await browser.close();
    process.exit(bad ? 1 : 0);
  } catch (err) {
    record.errors.push(String((err && err.stack) || err));
    record.finishedAt = new Date().toISOString();
    record.consoleTail = consoleLines.slice(-40);
    fs.writeFileSync(path.join(OUT_DIR, 'p8-browser.json'), JSON.stringify(record, null, 2));
    fs.writeFileSync(path.join(OUT_DIR, 'p8-browser.log'), logLines.join('\n') + '\n');
    log('FATAL: ' + String((err && err.message) || err));
    await browser.close().catch(() => {});
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { main };
