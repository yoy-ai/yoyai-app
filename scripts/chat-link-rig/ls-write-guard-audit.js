#!/usr/bin/env node
/**
 * W231 / D5b — localStorage write-guard audit (REAL AST, no regex guessing).
 *
 * v4: severity now keys off harm (statements skipped after a throw), not just
 * "is it inside a try".
 *
 * v3: fixes the reachability model. v2 treated every write inside a function as
 * "not on the boot path", which DOWN-GRADED the exact W219 failure class to LOW:
 * the offending writes lived inside `devToken = (()=>{ ... })()` — an IIFE that
 * runs at module-evaluation time. An audit that cannot see IIFEs will bless the
 * bug it was written to find.
 *
 *   R1 DEFINITE boot path : Program-level statements, IIFEs reachable from R1,
 *                           DOMContentLoaded/load/deviceready/pageshow listeners.
 *   R2 POSSIBLE boot path : R1 plus any function passed as a callback / assigned
 *                           to an `on*` handler / referenced by name in a call.
 *
 * Verdicts:
 *   GUARDED_LOCAL   try wraps just this statement (<=3 lines) with a catch — safe
 *   GUARDED_NARROW  caught, but <=12 lines in the try block — bounded skip
 *   GUARDED_WIDE    caught, yet >12 lines would be skipped on throw
 *   GUARDED_HELPER  body of a tight safe accessor (single try/catch around one write)
 *   BARE_TOPLEVEL / BARE_DEFINITE_BOOT  -> CRITICAL (throw aborts module evaluation)
 *   BARE_POSSIBLE_BOOT                  -> HIGH
 *   BARE_DEAD_PATH                      -> LOW
 *
 * Usage: node w231-ls-write-guard-audit.js --file <chat.js> [--out <json>] [--label <s>] [--quiet]
 */
'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = { file: null, out: null, quiet: false, label: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file') out.file = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--label') out.label = argv[++i];
  }
  return out;
}

const WRITE_METHODS = new Set(['setItem', 'removeItem', 'clear']);
const FN_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const BOOT_EVENTS = new Set(['DOMContentLoaded', 'load', 'deviceready', 'pageshow', 'readystatechange']);

function resolveParser() {
  for (const t of [
    () => require('acorn'),
    () => require(path.join(process.cwd(), 'node_modules', 'acorn')),
    () => require(path.join('/Users/andyliteco.com.au/YOY/source', 'node_modules', 'acorn')),
  ]) { try { return t(); } catch (_) { /* next */ } }
  throw new Error('acorn not found');
}

function walkAST(node, visit, ancestors) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, ancestors) === false) return;
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    const v = node[key];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walkAST(c, visit, ancestors); }
    else if (v && typeof v.type === 'string') walkAST(v, visit, ancestors);
  }
  ancestors.pop();
}

function fnNameOf(node, parent) {
  if (!node) return null;
  if (node.id && node.id.name) return node.id.name;
  if (parent) {
    if (parent.type === 'VariableDeclarator' && parent.id && parent.id.name) return parent.id.name;
    if ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition')
        && parent.key && parent.key.name) return parent.key.name;
    if (parent.type === 'AssignmentExpression' && parent.left) {
      if (parent.left.type === 'MemberExpression' && parent.left.property && parent.left.property.name) return parent.left.property.name;
      if (parent.left.type === 'Identifier') return parent.left.name;
    }
  }
  return null;
}

function isLocalStorageMember(node) {
  if (!node || node.type !== 'MemberExpression') return null;
  const obj = node.object;
  const isLS =
    (obj.type === 'Identifier' && obj.name === 'localStorage') ||
    (obj.type === 'MemberExpression' && obj.object && obj.object.type === 'Identifier'
      && ['window', 'self', 'globalThis'].includes(obj.object.name)
      && obj.property && obj.property.name === 'localStorage');
  if (!isLS) return null;
  const p = node.property && (node.property.name || (node.property.computed && node.property.value));
  return typeof p === 'string' ? p : null;
}

const inRange = (outer, inner) => inner.start >= outer.start && inner.end <= outer.end;

function main() {
  const args = parseArgs(process.argv);
  if (!args.file) { console.error('usage: w231-ls-write-guard-audit.js --file <chat.js> [--out <json>] [--label <s>] [--quiet]'); process.exit(2); }
  const src = fs.readFileSync(args.file, 'utf8');
  const acorn = resolveParser();

  const nlStarts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) nlStarts.push(i + 1);
  const lineOf = (off) => {
    let lo = 0, hi = nlStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nlStarts[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };

  let ast, sourceType = 'script';
  try {
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowHashBang: true, locations: true });
  } catch (e) {
    sourceType = 'module';
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true });
  }

  const sites = [];
  const fnInfo = new Map();          // key -> { name, node, calls:Set }
  const topLevelCallNames = new Set();
  const definiteRootKeys = new Set(); // fn keys that certainly run at boot
  const definiteRootNames = new Set();
  const callbackEdges = [];           // { fromName|null, toKey|toName }
  const iifeEdges = [];               // { fromName|null, toKey }

  const nameOfFnNode = (fnode, parentNode) =>
    fnNameOf(fnode, parentNode) || `<anon@${lineOf(fnode.start)}>`;
  const keyOfFnNode = (fnode, parentNode) =>
    nameOfFnNode(fnode, parentNode) + '#' + fnode.start;

  walkAST(ast, (node, ancestors) => {
    const parent = ancestors.length ? ancestors[ancestors.length - 1] : null;
    const enclosingFnNode = [...ancestors].reverse().find((a) => FN_TYPES.has(a.type));
    const ownerParent = enclosingFnNode ? (ancestors[ancestors.indexOf(enclosingFnNode) - 1] || null) : null;
    const ownerName = enclosingFnNode ? nameOfFnNode(enclosingFnNode, ownerParent) : null;

    if (FN_TYPES.has(node.type)) {
      const name = nameOfFnNode(node, parent);
      const key = name + '#' + node.start;
      node.__w231key = key;
      fnInfo.set(key, { name, node, calls: new Set() });
      return;
    }

    if (node.type === 'CallExpression') {
      let calleeName = null;
      if (node.callee) {
        if (node.callee.type === 'Identifier') calleeName = node.callee.name;
        else if (node.callee.type === 'MemberExpression' && node.callee.property && node.callee.property.name) calleeName = node.callee.property.name;
      }
      if (calleeName) {
        if (enclosingFnNode && enclosingFnNode.__w231key) {
          const fi = fnInfo.get(enclosingFnNode.__w231key);
          if (fi) fi.calls.add(calleeName);
        } else {
          topLevelCallNames.add(calleeName);
        }
      }

      // IIFE: runs at the exact point it appears -> boot-immediate when top-level
      if (node.callee && FN_TYPES.has(node.callee.type)) {
        iifeEdges.push({ fromName: ownerName, toKey: keyOfFnNode(node.callee, node) });
      }

      // functions passed as arguments may be invoked later (callback / handler)
      for (const a of (node.arguments || [])) {
        if (a && FN_TYPES.has(a.type)) callbackEdges.push({ fromName: ownerName, toKey: keyOfFnNode(a, node) });
        else if (a && a.type === 'Identifier') callbackEdges.push({ fromName: ownerName, toName: a.name });
      }

      // boot listeners are DEFINITE roots
      if (node.callee && node.callee.type === 'MemberExpression'
          && node.callee.property && node.callee.property.name === 'addEventListener'
          && node.arguments && node.arguments[0] && node.arguments[0].type === 'Literal'
          && BOOT_EVENTS.has(node.arguments[0].value)) {
        const cb = node.arguments[1];
        if (cb && FN_TYPES.has(cb.type)) definiteRootKeys.add(keyOfFnNode(cb, node));
        else if (cb && cb.type === 'Identifier') definiteRootNames.add(cb.name);
      }
      return;
    }

    // `x.onmessage = handler` / `ws.onclose = () => {...}` -> POSSIBLE boot path
    if (node.type === 'AssignmentExpression' && node.left && node.left.type === 'MemberExpression'
        && node.left.property && typeof node.left.property.name === 'string'
        && /^on[a-z]/.test(node.left.property.name) && node.right) {
      if (FN_TYPES.has(node.right.type)) callbackEdges.push({ fromName: ownerName, toKey: keyOfFnNode(node.right, node) });
      else if (node.right.type === 'Identifier') callbackEdges.push({ fromName: ownerName, toName: node.right.name });
      return;
    }

    if (node.type === 'MemberExpression') {
      const method = isLocalStorageMember(node);
      if (!method || !WRITE_METHODS.has(method)) return;
      if (!(parent && parent.type === 'CallExpression' && parent.callee === node)) return;

      const tryChain = [...ancestors].reverse().filter((a) => a.type === 'TryStatement' && inRange(a.block, node));
      const withCatch = tryChain.find((a) => !!a.handler) || null;
      const anyTry = tryChain[0] || null;
      const guardTry = withCatch || anyTry;

      const arg0 = parent.arguments && parent.arguments[0];
      let keyLiteral = null;
      if (arg0 && arg0.type === 'Literal' && typeof arg0.value === 'string') keyLiteral = arg0.value;
      else if (arg0 && arg0.type === 'Identifier') keyLiteral = `<var:${arg0.name}>`;
      else if (arg0 && arg0.type === 'BinaryExpression') keyLiteral = '<concat>';

      let guardSpanLines = null, stmtsAfter = null, guardKind = null, skippedRisk = null;
      if (guardTry) {
        guardSpanLines = lineOf(guardTry.block.end) - lineOf(guardTry.block.start) + 1;
        const after = (guardTry.block.body || []).filter((st) => st.start > node.end);
        stmtsAfter = after.length;
        // statements after the throw that themselves touch boot-visible state
        skippedRisk = after.filter((st) => /\b(connect|init|gate|banner|register|proceed|restore|render|route)\w*/.test(src.slice(st.start, st.end))).length;
        guardKind = guardSpanLines <= 3 ? 'LOCAL' : (guardSpanLines <= 12 ? 'NARROW' : 'WIDE');
      }

      sites.push({
        line: lineOf(node.start),
        method,
        keyLiteral,
        tryWithCatch: !!withCatch,
        tryAny: !!anyTry,
        guardKind, guardSpanLines, stmtsAfter, skippedRisk,
        enclosingFn: ownerName,
        atTopLevel: !enclosingFnNode,
        fnKey: enclosingFnNode ? enclosingFnNode.__w231key : null,
        raw: src.slice(node.start, Math.min(node.end, node.start + 80)).replace(/\s+/g, ' ')
      });
      return;
    }
  }, []);

  // ---- tight safe-helper detection ---------------------------------------
  const HELPER_NAMES = new Set();
  for (const [, fi] of fnInfo) {
    let body = fi.node.body;
    if (body && body.type === 'BlockStatement' && body.body.length === 1) body = body.body[0];
    if (!body || body.type !== 'TryStatement' || !body.handler) continue;
    const tb = body.block && body.block.body;
    if (!tb || tb.length === 0) continue;
    // The first statement must BE the storage access...
    const st0 = tb[0];
    const st0expr = st0.type === 'ExpressionStatement' ? st0.expression
      : (st0.type === 'ReturnStatement' ? st0.argument : null);
    const isWrite = st0expr && st0expr.type === 'CallExpression' && st0expr.callee
      && st0expr.callee.type === 'MemberExpression' && isLocalStorageMember(st0expr.callee);
    // ...and everything after it must be a plain return, so the function has no
    // side effects beyond the guarded access. `_lsSet` is exactly this shape:
    //   try { localStorage.setItem(k,v); return true; } catch(_) { return false; }
    // Requiring a SINGLE statement (v3) missed _lsSet itself — the very helper
    // W219 introduced — which is why this relaxation exists.
    const restIsReturnOnly = tb.slice(1).every((st) => st.type === 'ReturnStatement');
    if (isWrite && restIsReturnOnly) HELPER_NAMES.add(fi.name);
  }
  for (const s of sites) s.inSafeHelper = !!(s.enclosingFn && HELPER_NAMES.has(s.enclosingFn));

  // ---- reachability: R1 definite, R2 possible ----------------------------
  const byName = new Map();
  for (const [key, fi] of fnInfo) {
    if (!byName.has(fi.name)) byName.set(fi.name, []);
    byName.get(fi.name).push({ key, fi });
  }
  const keyToName = new Map();
  for (const [key, fi] of fnInfo) keyToName.set(key, fi.name);

  function closure(seedNames, seedKeys, useCallbacks) {
    const names = new Set(seedNames);
    const keys = new Set(seedKeys);
    const pendingKeys = [...seedKeys];
    const addKey = (k) => { if (k && !keys.has(k)) { keys.add(k); pendingKeys.push(k); } };
    // seed keys contribute their names
    for (const k of seedKeys) { const n = keyToName.get(k); if (n) names.add(n); }
    let changed = true, iter = 0;
    while (changed && iter++ < 200) {
      changed = false;
      while (pendingKeys.length) {
        const k = pendingKeys.pop();
        const n = keyToName.get(k);
        if (n && !names.has(n)) { names.add(n); changed = true; }
      }
      for (const n of [...names]) {
        for (const { fi } of (byName.get(n) || [])) {
          for (const c of fi.calls) if (!names.has(c)) { names.add(c); changed = true; }
        }
        for (const e of iifeEdges) if (e.fromName === n) addKey(e.toKey);
        if (useCallbacks) {
          for (const e of callbackEdges) {
            if (e.fromName === n) { if (e.toKey) addKey(e.toKey); else if (e.toName && !names.has(e.toName)) { names.add(e.toName); changed = true; } }
          }
        }
      }
    }
    return { names, keys };
  }

  const topIifeKeys = iifeEdges.filter((e) => e.fromName === null).map((e) => e.toKey);
  const R1 = closure([...topLevelCallNames, ...definiteRootNames], [...definiteRootKeys, ...topIifeKeys], false);
  const R2 = closure([...R1.names], [...R1.keys], true);
  // any function whose name is reachable is reachable, regardless of which node instance
  const r1Names = new Set(R1.names); for (const k of R1.keys) { const n = keyToName.get(k); if (n) r1Names.add(n); }
  const r2Names = new Set(R2.names); for (const k of R2.keys) { const n = keyToName.get(k); if (n) r2Names.add(n); }

  // ---- verdicts ----------------------------------------------------------
  const results = sites.map((s) => {
    const definite = s.atTopLevel || (s.enclosingFn && r1Names.has(s.enclosingFn));
    const possible = definite || (s.enclosingFn && r2Names.has(s.enclosingFn));
    let verdict, severity;
    if (s.tryWithCatch) {
      // v4: a caught throw is benign ONLY when nothing consequential follows it in
      // the same block. "inside a try" without this check is the false green this
      // whole exercise exists to avoid: the exception is caught, the boot is maimed.
      const harm = (s.skippedRisk || 0) > 0 || (s.stmtsAfter || 0) > 3;
      if (s.guardKind === 'LOCAL') { verdict = 'GUARDED_LOCAL'; severity = 'OK'; }
      else if (s.guardKind === 'NARROW') { verdict = 'GUARDED_NARROW'; severity = harm ? 'MEDIUM' : 'OK'; }
      else { verdict = 'GUARDED_WIDE'; severity = harm ? 'MEDIUM' : 'LOW'; }
    } else if (s.inSafeHelper) { verdict = 'GUARDED_HELPER'; severity = 'OK'; }
    else if (s.atTopLevel) { verdict = 'BARE_TOPLEVEL'; severity = 'CRITICAL'; }
    else if (definite) { verdict = 'BARE_DEFINITE_BOOT'; severity = 'CRITICAL'; }
    else if (possible) { verdict = 'BARE_POSSIBLE_BOOT'; severity = 'HIGH'; }
    else { verdict = 'BARE_DEAD_PATH'; severity = 'LOW'; }
    return { ...s, verdict, severity, definiteBoot: !!definite, possibleBoot: !!possible };
  });

  const counts = results.reduce((a, r) => { a[r.verdict] = (a[r.verdict] || 0) + 1; return a; }, {});
  const summary = {
    label: args.label || null,
    file: path.resolve(args.file),
    bytes: Buffer.byteLength(src, 'utf8'),
    sha256: require('crypto').createHash('sha256').update(src).digest('hex').slice(0, 16),
    parsedAs: sourceType,
    totalWriteSites: results.length,
    counts,
    trulyUnguarded: results.filter((r) => r.verdict.startsWith('BARE_')).length,
    critical: results.filter((r) => r.severity === 'CRITICAL').length,
    high: results.filter((r) => r.severity === 'HIGH').length,
    wideGuardSites: results.filter((r) => r.verdict === 'GUARDED_WIDE').length,
    safeHelperNames: [...HELPER_NAMES].sort(),
    r1Size: r1Names.size, r2Size: r2Names.size,
    topLevelCalls: [...topLevelCallNames].sort().slice(0, 20)
  };
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify({ summary, sites: results }, null, 2));
  }

  if (!args.quiet) {
    console.log(`=== W231/D5b audit${summary.label ? ' [' + summary.label + ']' : ''} ===`);
    console.log(`sha256[:16] ${summary.sha256} (${summary.bytes}B, ${summary.parsedAs})  sites ${summary.totalWriteSites}`);
    console.log(`counts ${JSON.stringify(counts)}`);
    console.log(`truly unguarded ${summary.trulyUnguarded}  CRITICAL ${summary.critical}  HIGH ${summary.high}  wide-guard ${summary.wideGuardSites}`);
    console.log(`R1(definite) ${summary.r1Size} fns  R2(possible) ${summary.r2Size} fns  helpers ${summary.safeHelperNames.join(',') || '(none)'}`);
    const bad = results.filter((r) => r.severity !== 'OK').sort((a, b) => a.line - b.line);
    console.log(`\n--- ${bad.length} site(s) needing attention ---`);
    for (const r of bad) {
      console.log(`  L${String(r.line).padStart(5)} ${r.severity.padEnd(8)} ${r.verdict.padEnd(20)} ${r.method}(${r.keyLiteral || '?'}) span=${r.guardSpanLines} after=${r.stmtsAfter} risk=${r.skippedRisk} fn=${r.enclosingFn || '<top>'} definite=${!!r.definiteBoot}`);
    }
  }
  process.exit(summary.critical > 0 ? 1 : 0);
}

main();
