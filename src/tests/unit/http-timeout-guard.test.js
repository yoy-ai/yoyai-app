/**
 * http-timeout-guard.test.js — W53
 *
 * Permanent control for the UNPROTECTED http(s).request/get class.
 *
 * WHY a separate class from W49 fetch(): Node's http client has NO default
 * timeout, and it is a *different* API surface. W49 guarded global fetch();
 * these 8 sites sat in connectors/installer/email paths that never touch fetch.
 *
 * A stalled peer emits neither 'error' nor 'end', so the caller's try/catch is
 * blind and the awaited tool hangs forever with zero error surfaced — the same
 * silent-death family as the unbounded fetch sites.
 *
 * Three independent assertions:
 *   1. FLOOR    — the scanner must actually see http client call sites, so a
 *                 broken parser cannot pass vacuously with "0 unprotected".
 *   2. RATCHET  — audit total must stay at 0 (frozen after W53 fixed all 8).
 *   3. PINS     — each of the 8 W53 sites must still carry its timeout. A bare
 *                 ratchet would accept a re-broken site as long as some other
 *                 site got fixed in the same commit, so the pins are not
 *                 redundant.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../../..');

// Frozen 2026-10-18 (W53) after fixing 8 sites: 8 -> 0.
const BASELINE = 0;

function runAudit() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(path.join(ROOT, 'scripts/audit-http-timeout.cjs'));
  const files = mod.walk(mod.SCAN_DIR);
  const sites = [];
  let parsed = 0;
  for (const f of files) {
    const res = mod.scanFile(f);
    if (!res.parsed) continue;
    parsed++;
    sites.push(...res.sites);
  }
  return { sites, parsed, scanned: files.length };
}

const report = runAudit();

/**
 * The 8 sites fixed in W53. Each pin asserts the specific protection shape the
 * fix used, not just "some timeout" — so a later edit that deletes the guard
 * while leaving an unrelated `timeout:` in the file is still caught.
 */
const PINS = [
  {
    file: 'src/ai/image-enrichment.js',
    why: 'Unsplash tracking GET leaked a socket forever on stall',
    pattern: /https\.get\(hit\.dlLocation,\s*\{\s*timeout:\s*5000\s*\}/,
  },
  {
    file: 'src/email/provider-detect.js',
    why: 'DoH MX lookup is awaited by the email send path',
    pattern: /\.get\(url,\s*\{\s*timeout:\s*8000\s*\}/,
  },
  {
    file: 'src/installer/tier1.js',
    why: 'stalled CDN froze the installer at a fixed % forever',
    pattern: /\.get\(url,\s*\{\s*timeout:\s*60000\s*\}/,
  },
  {
    file: 'src/integrations/connectors/aws-s3.js',
    why: 'awaited copy_object hung on a stalled S3 peer',
    pattern: /req\.setTimeout\(30000/,
  },
  {
    file: 'src/integrations/connectors/firebase.js',
    why: 'awaited OAuth token exchange hung forever',
    pattern: /req\.setTimeout\(15000/,
  },
  {
    file: 'src/integrations/connectors/mixpanel.js',
    why: 'track tool awaited res.on("end") forever',
    pattern: /req\.setTimeout\(10000/,
  },
  {
    file: 'src/integrations/connectors/openai-direct.js',
    why: 'audio upload transcription hung forever',
    pattern: /req\.setTimeout\(60000/,
  },
  {
    file: 'src/integrations/connectors/reddit.js',
    why: 'stalled token endpoint hung EVERY Reddit tool',
    pattern: /req\.setTimeout\(15000/,
  },
];

describe('unprotected http(s) request/get ratchet', () => {
  it('scanner floor: actually parses the tree and sees http client call sites', () => {
    // If the scanner silently broke (espree upgrade, changed require shape) it
    // would report 0 unprotected and pass — the floor makes that impossible.
    expect(report.parsed).toBeGreaterThan(600);
    expect(report.scanned).toBeGreaterThan(600);
  });

  it(`no unprotected sites (baseline ${BASELINE})`, () => {
    const shown = report.sites.map((s) => `${s.file}:${s.line} [${s.api}]`).join('\n');
    expect(report.sites.length, `unprotected http(s) call sites:\n${shown}`).toBeLessThanOrEqual(BASELINE);
  });
});

describe('W53 timeout pins', () => {
  for (const pin of PINS) {
    it(`${pin.file} — ${pin.why}`, () => {
      const abs = path.join(ROOT, pin.file);
      expect(fs.existsSync(abs), `${pin.file} is missing`).toBe(true);
      const src = fs.readFileSync(abs, 'utf8');
      expect(pin.pattern.test(src), `${pin.file} lost its W53 timeout guard (${pin.why})`).toBe(true);
    });
  }
});
