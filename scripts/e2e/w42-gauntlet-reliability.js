#!/usr/bin/env node
// W42 gauntlet — reliability capabilities: W39 extraction guards, W40 preflight digest,
// W41 telemetry, W42 self-heal. Source-contract + runtime hybrid checks.
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.resolve(__dirname, '../..');
let pass = 0, fail = 0; const results = [];
function check(name, cond, detail) {
  if (cond) { pass++; results.push(`✓ ${name}`); }
  else { fail++; results.push(`✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
async function main() {
  // C1: W39 — two-pass extraction + garbage guards in runner
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'evals/gaia-runner.js'), 'utf8');
  check('W39: garbage guard patterns present', runnerSrc.includes('GARBAGE_PATTERNS') && runnerSrc.includes('unchanged', 'i'), 'pattern list');
  check('W39: no last-line fallback', !/fallback.*last.line/i.test(runnerSrc) && !runnerSrc.includes('lastNonEmpty'), 'extractor purity');

  // C2: W39 — pivot rule + verify nudge in prompt
  check('W39: pivot rule in prompt', runnerSrc.includes('IMMEDIATELY pivot to a different engine'), 'prompt rule 1');
  check('W39: verify nudge in prompt', runnerSrc.includes('re-read the question and verify'), 'prompt rule 2');

  // C3: W40 — preflight digest wired in cdp-browser
  const cdpSrc = fs.readFileSync(path.join(ROOT, 'src/tools/cdp-browser.js'), 'utf8');
  check('W40: preflightDigest marker', cdpSrc.includes('preflightDigest'), 'sense digest wiring');

  // C4: W41 — telemetry elapsedMs in runner
  check('W41: elapsedMs recorded', runnerSrc.includes('ms: Date.now() - t0'), 'per-task telemetry');

  // C5: W42 — self-heal in runner
  check('W42: ensureEvalInstance self-heal', runnerSrc.includes('ensureEvalInstance') && runnerSrc.includes('start-eval.sh'), 'relaunch path');

  // C6: eval instance alive (runtime check, fail-open if dev machine)
  const alive = await new Promise((res) => {
    const r = require('node:http').get({ host: '127.0.0.1', port: 9290, path: '/json/version', timeout: 2500 }, (rs) => { res(rs.statusCode === 200); rs.resume(); });
    r.on('error', () => res(false)); r.on('timeout', () => { r.destroy(); res(false); });
  });
  check('W42: eval instance :9290 alive', alive, alive ? '' : 'instance down (self-heal would relaunch)');

  // C7: reports dir exists + has at least one GAIA report
  const reports = fs.existsSync(path.join(ROOT, 'evals/reports')) ? fs.readdirSync(path.join(ROOT, 'evals/reports')).filter(f => f.startsWith('gaia-')) : [];
  check('W42: GAIA reports present', reports.length >= 1, reports.length + ' reports');

  console.log(results.join('\n'));
  console.log(`\nW42-GAUNTLET: ${pass}/${pass + fail} PASS`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error('gauntlet error:', e.message); process.exit(2); });
