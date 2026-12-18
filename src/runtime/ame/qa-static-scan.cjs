#!/usr/bin/env node
/**
 * qa-static-scan.cjs — G1 static gate scanner (called by system-qa.mjs)
 *
 * Usage: node qa-static-scan.cjs '<json array of absolute file paths>'
 * Prints: {"checked":N,"esm":N,"bad":[{"file","error"}]}
 * Contract: no process.exit — throws on fatal input; per-file failures are
 * summarised in the JSON line, which is what the caller classifies.
 *
 * Why this file exists as a standalone: parsing ESM inside a CommonJS template
 * literal is unmaintainable — .mjs / import-export files MUST be validated with
 * `node --check` (module goal), everything else with vm.Script (script goal).
 */
'use strict';

const fs = require('fs');
const vm = require('vm');
const { execFileSync } = require('child_process');

// Single owner for per-file failure records (3 copy-pasted catch blocks collapsed).
const pushBad = (file, error) => bad.push({ file, error });
const bad = [];
let esm = 0;

let files;
try {
  files = JSON.parse(process.argv[2] || "[]");
} catch (e) {
  throw new Error(`qa-static-scan: argv[2] is not valid JSON: ${e.message}`);
}

const TOP_LEVEL_ESM = /(^|[\r\n])[ \t]*(import|export)[ \t\r\n{*]/;

for (const f of files) {
  let src;
  try {
    src = fs.readFileSync(f, 'utf8');
  } catch (e) {
    pushBad(f, 'unreadable: ' + e.message);
    continue;
  }

  const isEsm = /\.mjs$/.test(f) || TOP_LEVEL_ESM.test(src);

  if (isEsm) {
    esm++;
    try {
      execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    } catch (e) {
      const lines = String((e.stderr && e.stderr.toString()) || e.message || '').split(/\r?\n/);
      pushBad(f, (lines.find((l) => /Error/.test(l)) || lines[0] || 'parse error').trim());
    }
  } else {
    try {
      new vm.Script(src, { filename: f });
    } catch (e) {
      pushBad(f, e.message);
    }
  }
}

process.stdout.write(JSON.stringify({ checked: files.length, esm, bad }) + '\n');
if (bad.length > 0) throw new Error(`qa-static-scan: ${bad.length} file(s) failed to parse — summary above`);
