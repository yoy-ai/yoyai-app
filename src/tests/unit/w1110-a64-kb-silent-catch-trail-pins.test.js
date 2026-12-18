'use strict';
/**
 * w1110-a64-kb-silent-catch-trail-pins.test.js
 *
 * Pins the W1110-A64 diagnostic-trail fix in
 * src/runtime/file-agent/knowledge-base.js (4 census findings).
 *
 * Background: the file-agent knowledge base had 1 SILENT + 3 EMPTY catch
 * sites that the W50 census flagged. The fallback semantics at every site
 * are correct behavior (index rebuilds, per-record best-effort enrichment,
 * activity-log skip, unlink retried next reconcile) — but the SILENT site
 * left ZERO trail when the on-disk index was corrupt/unreadable, making
 * "why did my KB suddenly re-index from scratch" undiagnosable from logs.
 *
 * Contract pinned here:
 *  A64-1  _loadIndex() catch keeps a bounded diagnostic (anti-neutering:
 *         logger.warn + "[KnowledgeBase] 📦 index unreadable" must survive
 *         any refactor of this file). [Re-pinned 2026-11-13 C972: 371d38647
 *         (Boss decision 2026-11-11) restored warn over debug — this catch
 *         fires ONLY when index.json EXISTS but is corrupt/unreadable, i.e.
 *         a real anomaly, never normal startup noise.]
 *  A64-2  best-effort semantics are PRESERVED at every site: no rethrow,
 *         no early return — `this._index = {}` rebuild fallback still runs.
 *  A64-3  syntax floor: the file parses under V8 (a parse error would hide
 *         the sites from census).
 *  A64-4  census: audit-silent-catch reports ZERO findings for this file
 *         (sentinel vocabulary satisfies the auditor's exemption regex).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const PART = path.resolve(__dirname, '../../runtime/file-agent/knowledge-base.js');
const src = fs.readFileSync(PART, 'utf8');

function catchBodyAt(marker) {
  const m = marker.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index + m[0].length - 1);
  let depth = 0;
  let body = '';
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    if (ch === '}') {
      depth--;
      if (depth === 0) break;
    }
    body += ch;
  }
  return body;
}

describe('W1110-A64 knowledge-base silent-catch trail', () => {
  // --- A64-1: the bounded-trail sentinel survived refactors -------------------
  it('A64-1: _loadIndex catch logs "[KnowledgeBase] 📦 index unreadable" via logger.warn [Boss decision 2026-11-11, 371d38647]', () => {
    expect(
      /catch\s*\(\s*e\s*\)\s*\{[\s\S]*?logger\.warn\(\s*\[?[`'"]\[KnowledgeBase\] 📦 index unreadable[\s\S]*?\}/.test(src),
      '_loadIndex catch must keep the bounded logger.warn trail (warn restored by Boss decision 2026-11-11, 371d38647) — regex failed'
    ).toBe(true);
  });

  // --- A64-2: best-effort preserved (no rethrow, no early return) -------------
  it('A64-2: _loadIndex catch never rethrows, never returns early, keeps {} fallback', () => {
    const body = catchBodyAt(/catch\s*\(\s*e\s*\)\s*\{/);
    expect(body, '_loadIndex catch not found').toBeTruthy();
    expect(/\bthrow\b/.test(body), 'catch body must not rethrow').toBe(false);
    expect(/\breturn\b/.test(body), 'catch body must not return early').toBe(false);
    expect(/this\._index\s*=\s*\{\}/.test(body), 'empty-index rebuild fallback must survive').toBe(true);
  });

  // --- A64-3: syntax floor -----------------------------------------------------
  it('A64-3: knowledge-base.js parses under V8 (node --check floor)', () => {
    expect(() => new (require('node:vm').Script)(src), 'file must parse — syntax error would hide sites from census').not.toThrow();
  });

  // --- A64-4: census zero for this file ----------------------------------------
  it('A64-4: audit-silent-catch reports zero findings for knowledge-base.js', () => {
    const { execFileSync } = require('node:child_process');
    const root = path.resolve(__dirname, '../../..');
    let out;
    try {
      out = execFileSync('node', [path.join(root, 'scripts/audit-silent-catch.cjs')], {
        encoding: 'utf8',
        timeout: 120000,
      });
    } catch (e) {
      throw new Error(`census run failed: ${e.message}`);
    }
    const offending = out
      .split('\n')
      .filter((l) => /file-agent\/knowledge-base\.js/.test(l) && /^\s+(SILENT|EMPTY)/.test(l));
    expect(offending, `census must report zero findings for this file, got:\n${offending.join('\n')}`).toHaveLength(0);
  });
});
