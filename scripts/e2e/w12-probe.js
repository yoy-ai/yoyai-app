#!/usr/bin/env node
// W12 probe: trace executeJS + type returns verbatim
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const REPO = '/Users/macmini1/YOY/source';
const cdp = require(path.join(REPO, 'src/tools/cdp-browser.js'));

(async () => {
  const htmlPath = path.join(os.tmpdir(), 'w12-probe.html');
  fs.writeFileSync(htmlPath, `<!DOCTYPE html><html><body><input id="plain" value=""></body></html>`);
  await cdp.navigate('file://' + htmlPath);
  console.log('--- nav done ---');
  const a = await cdp.executeJS("document.getElementById('plain').value");
  console.log('executeJS raw return:', JSON.stringify(a), typeof a);
  const r = await cdp.type('#plain', 'abc');
  console.log('type raw return:', typeof r, String(r).slice(0, 300));
  const b = await cdp.executeJS("document.getElementById('plain').value");
  console.log('executeJS after type:', JSON.stringify(b));
  await cdp.disconnect();
  process.exit(0);
})().catch(e => { console.error('PROBE-FATAL', e); process.exit(1); });
