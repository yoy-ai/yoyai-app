#!/usr/bin/env node
// AME C74 P0 — init-subsystems closure fix (C72-class bug found in C73 split)
// Proof: node -e proxy test -> "[MAIN] Memory init error: ctx is not defined"
// Fix: config-store pattern (L14 let ctx = null + factory assigns before return)
// RULE: every assertion runs BEFORE any disk write.
const fs = require('fs');
const path = require('path');
const PART = path.join(__dirname, '..', 'src', 'init-subsystems.js');
const BAK = '/Users/macmini1/YOY/HugoDay/AME/backups/init-subsystems.js.pre-c74-closure-fix-20261019.bak';

const src = fs.readFileSync(PART, 'utf8');

// ── assertions (pre-write) ──
const a1 = /^let ctx = null;/m.test(src) === false;                 // bug still present (no binding)
const a2 = src.includes('module.exports = (ctx) => ({ initMemorySystem, initToolExecutor });'); // exact export form
const a3 = (src.match(/^async function initMemorySystem\(/m) || []).length === 1;
const a4 = (src.match(/^async function initToolExecutor\(/m) || []).length === 1;
const a5 = /^\/\/                ipcMain, app, dialog } — late-bound getters in main\.js initCtx$/m.test(src); // header anchor (L8)
const a6 = (src.match(/\bctx\./g) || []).length > 40;                // substantial ctx refs exist
console.log('A1 no existing binding:', a1);
console.log('A2 exact factory export:', a2);
console.log('A3/A4 single decls:', a3, a4);
console.log('A5 header anchor L8:', a5);
console.log('A6 ctx refs > 40:', a6, (src.match(/\bctx\./g) || []).length);
if (!(a1 && a2 && a3 && a4 && a5 && a6)) { console.error('ASSERTION FAILED — NO WRITE'); process.exit(1); }

// ── transform ──
// 1) insert binding + explanation right after the header comment block (after L8 anchor line)
const anchorLine = '//                ipcMain, app, dialog } — late-bound getters in main.js initCtx';
const insertBlock = [
  '',
  '// 2026-10-19 C74 (Hugo Day) — CLOSURE FIX (C72-class, found in C73 split):',
  '// initMemorySystem/initToolExecutor are MODULE-TOP-LEVEL, so the factory param',
  '// `ctx` was never in their scope — every call threw "ctx is not defined" (caught',
  '// by initMemorySystem try/catch → memory system silently dead on restart). Same',
  '// bug+fix as config-store C72: module-scope `let ctx` assigned by the factory.',
  'let ctx = null; // late-bound by the factory below (single consumer: main.js)',
].join('\n');
let out = src.replace(anchorLine, anchorLine + '\n' + insertBlock);

// 2) factory assigns module ctx before returning
const oldExport = 'module.exports = (ctx) => ({ initMemorySystem, initToolExecutor });';
const newExport = [
  'module.exports = (_ctx) => {',
  '  ctx = _ctx; // late-bind module scope BEFORE any call (C72 closure-fix pattern)',
  '  return { initMemorySystem, initToolExecutor };',
  '};',
].join('\n');
if (!out.includes(oldExport)) { console.error('EXPORT ANCHOR LOST MID-TRANSFORM — NO WRITE'); process.exit(1); }
out = out.replace(oldExport, newExport);

// ── post-transform invariants (still pre-write) ──
const p1 = /^let ctx = null;/m.test(out);
const p2 = out.includes('module.exports = (_ctx) => {');
const p3 = (out.match(/\bctx = _ctx;/) || []).length === 1;
const p4 = out.length > src.length;                                   // strictly grew
console.log('P1 binding present:', p1, '| P2 factory form:', p2, '| P3 single assign:', p3, '| P4 grew:', p4, `(+${out.length - src.length}B)`);
if (!(p1 && p2 && p3 && p4)) { console.error('POST-TRANSFORM INVARIANT FAILED — NO WRITE'); process.exit(1); }

// ── write (backup first) ──
fs.copyFileSync(PART, BAK);
fs.writeFileSync(PART, out);
console.log('WROTE', PART, out.length + 'B', '(backup:', BAK + ')');
