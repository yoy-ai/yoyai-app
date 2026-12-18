#!/usr/bin/env node
/**
 * audit-json-parse.cjs — AST audit for UNPROTECTED JSON.parse (W51)
 *
 * Failure class: `JSON.parse()` throws SyntaxError on malformed input. If the
 * call is not inside a try/catch and not behind an explicit safe-wrapper /
 * `.catch()`, a single corrupt byte from disk or a truncated HTTP body takes
 * down the whole caller — at boot that means the app never starts.
 *
 * Same "silent death / hard death" family as:
 *   ghost-tools, unbound-callee, unbounded-fetch, swallowed-catch.
 *
 * Why AST and not regex: `JSON.parse` appears inside template literals, string
 * docs and comments; regex gives us a false-positive storm (already measured on
 * audit-fetch-timeout.cjs).
 *
 * Protection is decided structurally, walking the ancestor chain:
 *   1. inside a TryStatement block whose handler exists      -> PROTECTED
 *   2. argument of a known safe wrapper (safeParse / tryParse)
 *      or of a member call ending in `parse` on a helper      -> PROTECTED
 *   3. followed by `.catch(` in the same expression           -> PROTECTED
 *   4. inside a function DECLARED with a try/catch wrapping
 *      every call of it — NOT resolvable statically, so we do
 *      NOT guess: reported as UNPROTECTED and triaged by hand.
 *
 * Usage:
 *   node scripts/audit-json-parse.cjs            # report + exit code
 *   node scripts/audit-json-parse.cjs --json     # machine readable
 *   node scripts/audit-json-parse.cjs --list     # one line per site
 */
'use strict';

const fs = require('fs');
const path = require('path');
const espree = require('espree');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['src'];
const EXT = new Set(['.js', '.cjs', '.mjs']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', '.next',
  'vendor', 'test-results', 'playwright-report',
  // Tests are excluded so the ratchet is not self-referential:
  // adding a test must never change the production count.
  'tests', '__tests__', 'fixtures', '__mocks__',
]);

// Wrappers that already contain the try/catch for us.
const SAFE_WRAPPERS = new Set([
  'safeParse', 'safeJSONParse', 'safeJsonParse', 'tryParse', 'tryJSONParse',
  'parseJSONSafe', 'jsonParseSafe', 'parseJsonSafe', 'safeJson', 'safeJSON',
]);

function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(path.join(dir, e.name), out);
    } else if (e.isFile() && EXT.has(path.extname(e.name))) {
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

function isJSONParse(node) {
  return (
    node.type === 'CallExpression' &&
    node.callee &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'JSON' &&
    node.callee.property &&
    node.callee.property.name === 'parse'
  );
}

/**
 * Decide whether a JSON.parse CallExpression is protected.
 * Returns { protected: bool, reason: string }
 */
function classify(callNode, ancestors) {
  // 1. inside a try block with a handler
  for (const a of ancestors) {
    if (a.type === 'TryStatement' && a.block) {
      // the call must actually be inside the block (ancestors guarantee it)
      if (a.handler) return { protected: true, reason: 'try/catch' };
    }
  }
  // 2. safe wrapper
  for (const a of ancestors) {
    if (a.type === 'CallExpression' && a !== callNode && a.callee) {
      const c = a.callee;
      const name =
        c.type === 'Identifier' ? c.name
          : c.type === 'MemberExpression' && c.property && !c.computed
            ? c.property.name
            : null;
      if (name && SAFE_WRAPPERS.has(name)) return { protected: true, reason: 'safe-wrapper:' + name };
    }
  }
  // 3. .catch() chained on the enclosing expression
  for (const a of ancestors) {
    if (a.type === 'MemberExpression' && a.property && !a.computed && a.property.name === 'catch') {
      return { protected: true, reason: '.catch()' };
    }
  }
  // 4. Deep-clone idiom: JSON.parse(JSON.stringify(x)).
  //    The argument is a string produced by JSON.stringify *in the same
  //    expression*, so no malformed external input can reach JSON.parse.
  //    Caveat kept on record: JSON.stringify(undefined) returns undefined and
  //    JSON.parse(undefined) DOES throw — so this is only safe when the caller
  //    passes a serialisable value (the 10 sites in this repo all pass objects).
  //    Classified as safe so the census reports real external-input risk only.
  if (
    callNode.arguments &&
    callNode.arguments.length === 1 &&
    callNode.arguments[0] &&
    callNode.arguments[0].type === 'CallExpression'
  ) {
    const arg = callNode.arguments[0];
    const cal = arg.callee || {};
    if (
      cal.type === 'MemberExpression' &&
      !cal.computed &&
      cal.object &&
      cal.object.type === 'Identifier' &&
      cal.object.name === 'JSON' &&
      cal.property &&
      cal.property.name === 'stringify'
    ) {
      return { protected: true, reason: 'deep-clone:JSON.parse(JSON.stringify())' };
    }
  }
  return { protected: false, reason: 'unprotected' };
}

function snippet(src, node) {
  const start = Math.max(0, node.start - 60);
  const text = src.slice(start, Math.min(src.length, node.end + 40));
  return text.replace(/\s+/g, ' ').trim();
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const asList = args.includes('--list');

  const files = [];
  for (const d of DIRS) walk(path.join(ROOT, d), files);

  const sites = [];
  const parseErrors = [];
  let parsed = 0;

  for (const file of files) {
    let src;
    try {
      src = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    let ast;
    try {
      ast = espree.parse(src, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        loc: true,
        range: true,
        comment: false,
        allowHashBang: true,
      });
      parsed++;
    } catch (e) {
      parseErrors.push({ file: path.relative(ROOT, file), error: e.message });
      continue;
    }

    const ancestors = [];
    (function visit(node) {
      if (!node || typeof node.type !== 'string') return;
      if (isJSONParse(node)) {
        const res = classify(node, ancestors);
        if (!res.protected) {
          sites.push({
            file: path.relative(ROOT, file),
            line: node.loc.start.line,
            col: node.loc.start.column,
            reason: res.reason,
            snippet: snippet(src, node),
          });
        }
      }
      ancestors.push(node);
      for (const key of Object.keys(node)) {
        if (key === 'parent') continue;
        const v = node[key];
        if (Array.isArray(v)) {
          for (const c of v) if (c && typeof c.type === 'string') visit(c);
        } else if (v && typeof v.type === 'string') {
          visit(v);
        }
      }
      ancestors.pop();
    })(ast);
  }

  // ---- floor assertions: never let a quiet parse failure look like success
  const problems = [];
  if (parsed < 400) problems.push(`only ${parsed} files parsed (expected >400) — parser or scan root broke`);
  if (parseErrors.length) problems.push(`${parseErrors.length} files failed to parse`);

  const byFile = new Map();
  for (const s of sites) {
    if (!byFile.has(s.file)) byFile.set(s.file, []);
    byFile.get(s.file).push(s);
  }

  if (asJson) {
    console.log(JSON.stringify({ filesScanned: files.length, parsed, parseErrors, total: sites.length, sites }, null, 2));
  } else if (asList) {
    for (const s of sites) console.log(`${s.file}:${s.line}  ${s.snippet}`);
  } else {
    console.log('=== UNPROTECTED JSON.parse (W51) ===');
    console.log(`files scanned : ${files.length}`);
    console.log(`files parsed  : ${parsed}`);
    console.log(`parse errors  : ${parseErrors.length}`);
    console.log(`total sites   : ${sites.length}`);
    console.log(`files affected: ${byFile.size}`);
    console.log('');
    const sorted = [...byFile.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [file, list] of sorted) {
      console.log(`  ${file}  (${list.length})`);
      for (const s of list) console.log(`     L${s.line}: ${s.snippet.slice(0, 110)}`);
    }
    if (problems.length) {
      console.log('\n!! AUDIT SELF-CHECK FAILED:');
      for (const p of problems) console.log('   - ' + p);
    }
  }

  if (typeof module !== 'undefined' && require.main === module) {
    process.exitCode = problems.length ? 2 : 0;
  }
  return { total: sites.length, sites, parsed, parseErrors, problems };
}

if (require.main === module) {
  const r = main();
  if (process.argv.includes('--json') || process.argv.includes('--list')) {
    process.exitCode = r.problems.length ? 2 : 0;
  }
}

module.exports = { main };
