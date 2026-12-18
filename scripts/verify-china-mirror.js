#!/usr/bin/env node
/**
 * verify-china-mirror.js — prove EVERY platform's update manifest on the China
 * mirror is actually usable by a client, not just the mac one.
 *
 * WHY THIS EXISTS
 * ---------------
 * The post-release verifier in .github/workflows/release.yml only ever fetched
 * https://nindeai.cn/updates/latest-mac.yml. That is an incomplete contract:
 *
 *   - Browsers/updaters on Windows read `latest.yml`, Linux reads
 *     `latest-linux.yml`. A defect on those manifests was invisible.
 *   - On 2026-12-13 the live mirror was serving
 *       latest.yml -> path: PENDING-RELEASE.yaml, sha512: PENDING-RELEASE
 *     i.e. a 200 response whose payload points at a file that does not exist.
 *     The old mac-only check could never see it, because latest-mac.yml was a
 *     plain 404 and the job treats a 404 as a (tolerable) "mirror not live yet".
 *     Result: a Chinese Windows client fetched a dead manifest and its updater
 *     failed to download anything.
 *
 * So: a mirror manifest only counts as healthy when a client can USE it —
 * HTTP 200, real sha512, and no PENDING placeholder.
 *
 * EXIT SEMANTICS (deliberately conservative, launch-safe)
 * -------------------------------------------------------
 *   CHINA_MIRROR_TARGET unset  -> the deploy is not wired, so a missing/stale
 *                                 manifest is a loud WARNING, never a red build.
 *   CHINA_MIRROR_TARGET set    -> the deploy claims to run, so anything broken
 *                                 is an ERROR and exits non-zero.
 * A PENDING placeholder is always surfaced; when the deploy is configured it is
 * fatal, because clients are being handed a manifest that cannot resolve.
 *
 * USAGE
 *   node scripts/verify-china-mirror.js --url https://nindeai.cn/updates
 *   node scripts/verify-china-mirror.js --url ... --json
 *   CHINA_MIRROR_TARGET=user@host:/path node scripts/verify-china-mirror.js
 */
'use strict';

const http = require('http');
const https = require('https');

/** The manifests electron-builder clients actually read, per platform. */
const PLATFORM_MANIFESTS = ['latest-mac.yml', 'latest.yml', 'latest-linux.yml'];

const STATUS = {
  OK: 'ok', // 200 + usable payload
  ABSENT: 'absent', // 404/410 — nothing published for this platform
  PENDING: 'pending', // 200 but carries a PENDING placeholder — dead manifest
  INVALID: 'invalid', // 200 but unusable / transport failure
};

const PLATFORM_LABEL = {
  'latest-mac.yml': 'macOS',
  'latest.yml': 'Windows',
  'latest-linux.yml': 'Linux',
};

function fetchText(url, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const u = new URL(url);
      const lib = u.protocol === 'http:' ? http : https;
      const req = lib.get(u, { headers: { 'user-agent': 'yoy-cn-mirror-verify' } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 200000) body += chunk;
        });
        res.on('end', () => finish({ code: res.statusCode || 0, body }));
        res.on('error', (e) => finish({ code: 0, body: '', error: e.message }));
      });
      req.on('error', (e) => finish({ code: 0, body: '', error: e.message }));
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        finish({ code: 0, body: '', error: 'timeout' });
      });
    } catch (e) {
      finish({ code: 0, body: '', error: e.message });
    }
  });
}

/**
 * Decide whether one manifest payload is usable by a client.
 * Pure function — no I/O — so it is trivially testable.
 */
function classifyManifest(code, body) {
  const text = typeof body === 'string' ? body : '';
  if (code === 404 || code === 410) {
    return { status: STATUS.ABSENT, reason: `HTTP ${code} — not published for this platform` };
  }
  if (code === 0) {
    return { status: STATUS.INVALID, reason: 'transport failure (no response)' };
  }
  if (code !== 200) {
    return { status: STATUS.INVALID, reason: `HTTP ${code} — unexpected status` };
  }
  if (/PENDING/i.test(text)) {
    return {
      status: STATUS.PENDING,
      reason: 'HTTP 200 but carries a PENDING placeholder — clients fetch a file that does not exist',
    };
  }
  const hasSha512 = /^\s*sha512:\s*\S+/m.test(text) || /^\s+sha512:\s*\S+/m.test(text);
  if (!hasSha512) {
    return { status: STATUS.INVALID, reason: 'no sha512 — the updater will reject this manifest' };
  }
  const hasFiles = /^files:/m.test(text) || /^path:\s*\S+/m.test(text);
  if (!hasFiles) {
    return { status: STATUS.INVALID, reason: "no 'files:'/'path:' section — manifest names no artifact" };
  }
  return { status: STATUS.OK, reason: 'usable manifest' };
}

/**
 * Probe every platform manifest under `baseUrl` and return a verdict.
 *
 * @param {object} opts
 * @param {string} opts.baseUrl            public base, e.g. https://nindeai.cn/updates
 * @param {boolean} opts.configured        true when the deploy credential exists
 * @param {Function} [opts.fetchImpl]      (url) => Promise<{code,body,error?}>
 * @param {string[]} [opts.manifests]      override manifest list (tests)
 * @returns {Promise<{ok:boolean, configured:boolean, baseUrl:string, results:Array,
 *                    published:number, broken:Array}>}
 */
async function verifyMirror(opts) {
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  const configured = !!opts.configured;
  const fetchImpl = opts.fetchImpl || ((url) => fetchText(url));
  const manifests = opts.manifests || PLATFORM_MANIFESTS;

  const results = [];
  for (const manifest of manifests) {
    const url = `${baseUrl}/${manifest}`;
    let res;
    try {
      res = await fetchImpl(url);
    } catch (e) {
      res = { code: 0, body: '', error: e && e.message };
    }
    const { status, reason } = classifyManifest(res.code, res.body);
    results.push({
      manifest,
      platform: PLATFORM_LABEL[manifest] || manifest,
      url,
      code: res.code,
      status,
      reason,
    });
  }

  const broken = results.filter((r) => r.status === STATUS.PENDING || r.status === STATUS.INVALID);
  const published = results.filter((r) => r.status === STATUS.OK).length;

  // Unconfigured: report, warn, but never red a build for a credential the
  // release job cannot supply. Configured: the deploy claims to run, so be strict.
  let ok;
  if (configured) {
    ok = broken.length === 0 && published > 0;
  } else {
    ok = true;
  }

  return { ok, configured, baseUrl, results, published, broken };
}

function renderReport(verdict) {
  const lines = [];
  lines.push(`China mirror verification — ${verdict.baseUrl}`);
  lines.push(`deploy credential: ${verdict.configured ? 'CONFIGURED' : 'UNSET (deploy cannot run)'}`);
  lines.push('');
  lines.push('| platform | manifest | http | status | note |');
  lines.push('|---|---|---|---|---|');
  for (const r of verdict.results) {
    lines.push(`| ${r.platform} | ${r.manifest} | ${r.code} | ${r.status} | ${r.reason} |`);
  }
  lines.push('');

  for (const r of verdict.results) {
    if (r.status === STATUS.OK) {
      lines.push(`::notice::${r.platform} feed OK — ${r.manifest}`);
    } else if (!verdict.configured) {
      lines.push(
        `::warning::${r.platform} feed NOT usable (${r.status}: ${r.reason}). CHINA_MIRROR_TARGET is unset, so nothing deploys this manifest — China clients on ${r.platform} cannot update.`
      );
    } else if (r.status === STATUS.ABSENT) {
      lines.push(
        `::warning::${r.platform} feed is absent (${r.manifest}). Acceptable only if this platform was not part of the release.`
      );
    } else {
      lines.push(
        `::error::${r.platform} feed is BROKEN (${r.status}: ${r.reason}) while the mirror deploy IS configured — ${r.platform} clients cannot update.`
      );
    }
  }

  if (verdict.configured && verdict.published === 0) {
    lines.push(
      '::error::the mirror deploy is configured but NO platform manifest is usable — the deploy ran and nothing landed.'
    );
  }

  lines.push('');
  lines.push(
    `SUMMARY: ${verdict.published}/${verdict.results.length} platform manifests usable; ` +
      `${verdict.broken.length} broken; verdict=${verdict.ok ? 'PASS' : 'FAIL'}`
  );
  return lines.join('\n');
}

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const baseUrl = argValue('--url', process.env.CHINA_MIRROR_URL || 'https://nindeai.cn/updates');
  const asJson = process.argv.includes('--json');
  const configured = !!process.env.CHINA_MIRROR_TARGET;

  const verdict = await verifyMirror({ baseUrl, configured });

  if (asJson) {
    process.stdout.write(JSON.stringify(verdict, null, 2) + '\n');
  }
  process.stdout.write(renderReport(verdict) + '\n');

  process.exit(verdict.ok ? 0 : 1);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`verify-china-mirror: ${e && e.message}`);
    process.exit(1);
  });
}

module.exports = {
  PLATFORM_MANIFESTS,
  STATUS,
  classifyManifest,
  verifyMirror,
  renderReport,
  fetchText,
};
