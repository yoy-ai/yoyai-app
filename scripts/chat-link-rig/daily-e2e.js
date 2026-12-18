#!/usr/bin/env node
// W318 Daily E2E — production chat link health check (no browser needed; CDP-free)
// Checks: buildid consistency, asset 200s, index refs, sw precache, key DOM markers in HTML
const BASE = 'https://chat.yoyai.io';
const https = require('https');
const fs = require('fs');
const path = require('path');

function get(p, depth) {
  depth = depth || 0;
  return new Promise((res) => {
    const t = setTimeout(() => res({ err: 'timeout' }), 15000);
    https.get(BASE + p, { headers: { 'cache-control': 'no-cache' } }, (r) => {
      if ((r.statusCode === 308 || r.statusCode === 301) && r.headers.location && depth < 2) {
        clearTimeout(t); r.resume();
        const loc = r.headers.location.startsWith('http') ? r.headers.location : BASE + r.headers.location;
        return res(getUrl(loc, depth + 1));
      }
      let d = ''; let bytes = 0;
      r.on('data', (c) => { d += c; bytes += c.length; });
      r.on('end', () => { clearTimeout(t); res({ status: r.statusCode, body: d, bytes }); });
    }).on('error', (e) => { clearTimeout(t); res({ err: e.message }); });
  });
}
function getUrl(u, depth) {
  depth = depth || 0;
  return new Promise((res) => {
    const t = setTimeout(() => res({ err: 'timeout' }), 15000);
    https.get(u, { headers: { 'cache-control': 'no-cache' } }, (r) => {
      if ((r.statusCode === 308 || r.statusCode === 301) && r.headers.location && depth < 2) {
        clearTimeout(t); r.resume();
        return res(getUrl(r.headers.location, depth + 1));
      }
      let d = ''; let bytes = 0;
      r.on('data', (c) => { d += c; bytes += c.length; });
      r.on('end', () => { clearTimeout(t); res({ status: r.statusCode, body: d, bytes }); });
    }).on('error', (e) => { clearTimeout(t); res({ err: e.message }); });
  });
}

(async () => {
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : '')); };

  // 1. buildid
  const bid = await get('/buildid.txt');
  const id = (bid.body || '').trim();
  check('buildid.txt 200', bid.status === 200, id);
  if (!/^[a-f0-9]{10}$/.test(id)) { check('buildid format', false, id); }

  // 2. core assets 200
  for (const f of ['chat.js', 'conversations-sheet.js', 'settings-hub.js', 'offline-queue.js', 'strings.js', 'sw.js', 'index.html', '/reset']) {
    const r = await get(f === '/reset' ? '/reset' : '/' + f + '?v=' + id);
    check(f + ' 200', r.status === 200, r.bytes + 'B');
  }

  // 3. index refs consistent
  const idx = await get('/');
  const refs = [...idx.body.matchAll(/(?:chat|strings|conversations-sheet|settings-hub)\.js\?v=([a-z0-9]+)/g)].map(m => m[1]);
  const allMatch = refs.length >= 4 && refs.every(r => r === id);
  check('index ?v= refs all == buildid (' + refs.length + ' refs)', allMatch, [...new Set(refs)].join(','));

  // 4. sw build id + precache coverage
  const sw = await get('/sw.js');
  check('sw _BUILD_ID matches', sw.body.includes("_BUILD_ID = '" + id + "'"));
  check('sw precaches conversations-sheet', sw.body.includes('conversations-sheet'));
  check('sw precaches settings-hub', sw.body.includes('settings-hub'));
  check('sw precaches offline-queue', sw.body.includes('offline-queue'));

  // 5. DOM markers present in served HTML
  check("index has topic toggle btn", idx.body.includes("topics") && (idx.body.includes("openTopicSheet") || idx.body.includes("topic")));
  check('index has TTS toggle', idx.body.includes('tb-tts') || idx.body.includes('spk-toggle'));
  check('index loads offline-queue', idx.body.includes('offline-queue.js?v=' + id), 'v=' + id);

  const fail = results.filter(r => !r.ok).length;
  const out = { ts: new Date().toISOString(), base: BASE, buildId: id, pass: results.length - fail, fail, results };
  const dir = path.join(process.env.HOME, 'YOY/DavidParker/workspace/e2e-daily');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'last-run.json'), JSON.stringify(out, null, 2));
  console.log('\nVERDICT: ' + (fail === 0 ? 'HEALTHY' : 'DEGRADED (' + fail + ' failures)'));
  process.exit(fail === 0 ? 0 : 1);
})();
