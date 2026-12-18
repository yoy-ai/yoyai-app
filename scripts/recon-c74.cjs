#!/usr/bin/env node
// AME C74 recon — candidate zones in src/main.js (post-C73 @8ad20443)
// Rules: {locations:true} mandatory; census shorthand props w/ swap-name (C73 lesson)
const fs = require('fs');
const path = require('path');
const acorn = require(path.join(__dirname, '..', 'node_modules', 'acorn'));

const SRC = path.join(__dirname, '..', 'src', 'main.js');
const code = fs.readFileSync(SRC, 'utf8');
console.log(`file: src/main.js ${Buffer.byteLength(code)}B / ${code.split('\n').length}L`);

// ---- locate anchors (function declarations) ----
const anchors = {};
const bodyDecls = [];
const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowHashBang: true });
(function walk(node, parent, inTopLevel) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'FunctionDeclaration' && node.id) {
    if (inTopLevel) bodyDecls.push({ name: node.id.name, start: node.start, end: node.end, sl: node.loc.start.line, el: node.loc.end.line });
  }
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) v.forEach(c => { if (c && c.type) walk(c, node, false); });
    else if (v && typeof v === 'object' && v.type) walk(v, node, false);
  }
})(ast, null, true);

console.log(`\ntop-level FunctionDeclarations: ${bodyDecls.length}`);
const targets = ['setupPaths', '_startKokoroWorker'];
for (const t of targets) {
  const f = bodyDecls.find(d => d.name === t);
  if (f) {
    const lines = f.el - f.sl + 1;
    const bytes = f.end - f.start;
    console.log(`\n== ${t}: L${f.sl}-L${f.el} (${lines}L, ${bytes}B)`);
  } else console.log(`\n== ${t}: NOT FOUND as top-level FunctionDeclaration`);
}
console.log('\n-- top-10 largest functions --');
bodyDecls.slice().sort((a, b) => (b.el - b.sl) - (a.el - a.sl)).slice(0, 10)
  .forEach(d => console.log(`  ${d.name}: L${d.sl}-L${d.el} (${d.el - d.sl + 1}L)`));

// ---- whenReady tail zone: locate app.whenReady().then(...) ----
const wrIdx = code.indexOf('whenReady');
console.log(`\nwhenReady first ref @ char ${wrIdx}`);
// find all
let idx = -1; const wrRefs = [];
while ((idx = code.indexOf('whenReady', idx + 1)) !== -1) {
  const line = code.slice(0, idx).split('\n').length;
  wrRefs.push({ charIdx: idx, line });
}
console.log('whenReady refs:', JSON.stringify(wrRefs));

// ---- ExpressionStatement zones L2472 / L4788 (from C74 candidate list) ----
// note: file now 3,864L post-C73 — L4788 no longer exists; scan for large top-level ExpressionStatements
const topExprs = [];
(function collect(node) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'ExpressionStatement') {
    topExprs.push({ sl: node.loc.start.line, el: node.loc.end.line, chars: node.end - node.start });
  }
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) v.forEach(c => { if (c && c.type) collect(c); });
    else if (v && typeof v === 'object' && v.type) collect(v);
  }
})(ast);
console.log(`\ntotal ExpressionStatements: ${topExprs.length}`);
console.log('-- top-10 largest ExpressionStatements (any depth) --');
topExprs.slice().sort((a, b) => b.chars - a.chars).slice(0, 10)
  .forEach(e => console.log(`  L${e.sl}-L${e.el} (${e.el - e.sl + 1}L, ${e.chars}B)`));

// ---- shorthand-prop census inside target zones (C73 landmine) ----
function censusShorthand(startLine, endLine, label) {
  const hits = [];
  (function sw(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Property' && node.shorthand === true && node.key && node.key.name) {
      if (node.loc.start.line >= startLine && node.loc.end.line <= endLine) {
        hits.push({ name: node.key.name, line: node.loc.start.line });
      }
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (Array.isArray(v)) v.forEach(c => { if (c && c.type) sw(c); });
      else if (v && typeof v === 'object' && v.type) sw(v);
    }
  })(ast);
  console.log(`\nshorthand props in ${label} (L${startLine}-L${endLine}): ${hits.length}`);
  hits.slice(0, 20).forEach(h => console.log(`  L${h.line}: {${h.name},}`));
  return hits;
}

for (const t of targets) {
  const f = bodyDecls.find(d => d.name === t);
  if (f) censusShorthand(f.sl, f.el, t);
}
// whenReady tail = after last whenReady ref to EOF heuristic — census the IPC registration zone
if (wrRefs.length) {
  const last = wrRefs[wrRefs.length - 1].line;
  censusShorthand(last, code.split('\n').length, `whenReady-tail(L${last}-EOF)`);
}
console.log('\nRECON DONE');
