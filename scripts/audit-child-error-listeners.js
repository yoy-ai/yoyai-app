#!/usr/bin/env node
/**
 * audit-child-error-listeners.js
 *
 * Guard class: child_process children with NO 'error' listener.
 *
 * Node throws when an EventEmitter emits 'error' with no listener. For a child
 * process that becomes an uncaught exception in the parent. spawn('missing-
 * binary') emits 'error' (ENOENT) on a later tick, so one missing optional
 * dependency (ffmpeg / whisper / kokoro / yt-dlp) can crash the whole main
 * process instead of failing a single task.
 *
 * Distinct from W53 (unbounded sockets) and W55 (benign rejection killstorm).
 *
 * Comment AND string-literal stripping uses the ACORN TOKENIZER (a real JS
 * tokenizer), not regex. W70 found the old code stripped comments only, so a
 * STRING such as "spawn('nope')" was counted as a live call site (false
 * positive). String tokens are now blanked too, so neither `//` in a URL nor
 * text inside a string can ever be mistaken for code.
 *
 * W70 (18 Oct 2026) — ALIAS / MEMBER-CALL COVERAGE.
 * The W69 scanner matched `(?<![.\w$])(spawn|execFile|exec|fork)\s*\(`, whose
 * negative lookbehind silently excluded EVERY dotted call. These real call
 * sites were never counted at all — no bucket, no finding, green run:
 *   - require('child_process').spawn(...)   -> tools/cdp-browser.js:277
 *   - require('child_process').exec(...)    -> software-control/generator.js x2
 *   - const x = require('cp').execFile; x(...)
 *   - const cp = require('child_process'); cp.spawn(...)
 *   - const { spawn: sp } = require('child_process'); sp(...)
 * Same failure class as W68: a gap hiding inside a green run. Every binding
 * shape is now resolved to its real API name, and the no-silent-skip
 * invariant counts every DISCOVERED call site.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const ROOT = path.resolve(__dirname, '..');
// W70: allow a fixture root so the guard test can prove the detector still
// FIRES (anti-neuter RED proof) instead of only asserting a green count.
const SRC = process.env.YOY_SCAN_SRC
  ? path.resolve(process.env.YOY_SCAN_SRC)
  : path.join(ROOT, 'src');
const APIS = ['spawn', 'execFile', 'exec', 'fork'];
const API_ALT = '(spawn|execFile|exec|fork)';

/**
 * Strip comments (blanked to spaces, offsets preserved) and ALSO return the
 * byte ranges of every plain string / template literal.
 *
 * W70: a first attempt blanked string tokens outright, which silently killed
 * the listener check — `child.on('error')` lost its 'error' string and every
 * guarded site was re-flagged as risky (safe 22 -> 0, risky 0 -> 21). Strings
 * must stay INTACT (the listener detection needs their text); instead we
 * record their ranges and refuse to count a call site that falls inside one.
 */
function stripComments(src, filename) {
  const comments = [];
  const strings = [];
  const opts = {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowHashBang: true,
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    onComment: (block, text, start, end) => comments.push([start, end]),
  };
  try {
    const tok = acorn.tokenizer(src, opts);
    let t;
    while ((t = tok.getToken()).type.label !== 'eof') {
      if (t.type.label === 'string') strings.push([t.start, t.end]);
    }
  } catch (e) {
    return { code: null, strings: [], error: `${filename}: tokenize failed — ${e.message}` };
  }
  if (comments.length === 0) return { code: src, strings, error: null };
  const chars = src.split('');
  for (const [s, e] of comments) {
    for (let i = s; i < e; i++) {
      if (chars[i] !== '\n') chars[i] = ' ';
    }
  }
  return { code: chars.join(''), strings, error: null };
}

function walk(dir, acc) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'tests' || e.name === 'node_modules') continue;
      walk(p, acc);
    } else if (e.name.endsWith('.js')) {
      acc.push(p);
    }
  }
  return acc;
}

const esc = (s) => s.replace(/\$/g, '\\$');

/**
 * W70: resolve every child_process binding shape in this file.
 * Returns { fnAlias: Map<localName, api>, namespaces: Set<localName> }.
 * Precedence: destructure -> api-alias -> namespace, so an api-alias is never
 * also recorded as a namespace.
 */
function buildBindings(code) {
  const fnAlias = new Map();
  const namespaces = new Set();
  const claimed = [];
  const overlaps = (s, e) => claimed.some(([cs, ce]) => s < ce && e > cs);
  let m;

  // 1) const { spawn, execFile: ef } = require('child_process')
  const destructure = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*['"]child_process['"]\s*\)/g;
  while ((m = destructure.exec(code)) !== null) {
    claimed.push([m.index, m.index + m[0].length]);
    for (const rawPart of m[1].split(',')) {
      const part = rawPart.trim();
      if (!part) continue;
      const renamed = /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/.exec(part);
      if (renamed && APIS.includes(renamed[1])) fnAlias.set(renamed[2], renamed[1]);
      else if (APIS.includes(part)) fnAlias.set(part, part);
    }
  }

  // 2) const ef = require('child_process').execFile
  const alias = new RegExp(
    `(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*require\\(\\s*['"]child_process['"]\\s*\\)\\s*\\.\\s*${API_ALT}\\b`,
    'g'
  );
  while ((m = alias.exec(code)) !== null) {
    if (overlaps(m.index, m.index + m[0].length)) continue;
    claimed.push([m.index, m.index + m[0].length]);
    fnAlias.set(m[1], m[2]);
  }

  // 3) const cp = require('child_process')  ->  cp.spawn(...)
  const ns = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]child_process['"]\s*\)/g;
  while ((m = ns.exec(code)) !== null) {
    const end = m.index + m[0].length;
    if (overlaps(m.index, end)) continue;
    if (/^\s*\./.test(code.slice(end, end + 20))) continue; // api-alias above
    namespaces.add(m[1]);
  }

  return { fnAlias, namespaces };
}

/**
 * Resolve the variable a call result is assigned to, looking only at the
 * current statement prefix (cleaner and less error-prone than a 4-line window).
 */
function resolveAssignedVar(code, idx) {
  const nl = code.lastIndexOf('\n', idx - 1);
  const semi = code.lastIndexOf(';', idx - 1);
  const start = Math.max(nl, semi) + 1;
  const prefix = code.slice(start, idx);
  const decl = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?$/.exec(prefix);
  if (decl) return decl[1];
  const assign = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?$/.exec(prefix);
  if (assign) return assign[1];
  return null;
}

/**
 * W1110: resolve LOCAL ALIASES of the variable that received the child process.
 *   _pyW = spawn(...); const child = _pyW;  ->  ['child']
 * Bounded (single level, max 8) so a pathological file cannot blow up the scan.
 */
function resolveChildAliases(code, varName) {
  const out = [];
  if (!varName) return out;
  const re = new RegExp(
    `(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${esc(varName)}\\s*(?:;|\\r?\\n|$)`,
    'g'
  );
  let m;
  while ((m = re.exec(code)) !== null) {
    if (m[1] !== varName && !out.includes(m[1])) out.push(m[1]);
  }
  return out.slice(0, 8);
}

const findings = [];
const parseErrors = [];
const stats = { files: 0, sites: 0, safe: 0, safeInternalApi: 0, aliasGuarded: 0, risky: 0, aliasSites: 0 };

for (const file of walk(SRC, [])) {
  if (file.endsWith('.min.js')) continue;
  stats.files++;
  const raw = fs.readFileSync(file, 'utf8');
  const { code, strings, error } = stripComments(raw, path.relative(ROOT, file));
  if (error) { parseErrors.push(error); continue; }

  // Invariant: comment stripping must not change length.
  if (code.length !== raw.length) {
    throw new Error(`stripper changed length of ${file}: ${raw.length} -> ${code.length}`);
  }

  const { fnAlias, namespaces } = buildBindings(code);
  const lines = code.split('\n');

  // Collect every call site once, keyed by offset, so overlapping rules cannot
  // double-count one call.
  const sites = new Map();
  const inString = (i) => strings.some(([s, e]) => i >= s && i < e);
  const addSite = (index, api, viaAlias) => {
    if (inString(index)) return; // text inside a string literal is not code
    if (!sites.has(index)) sites.set(index, { api, viaAlias });
  };
  let m;

  // (a) bare builtin call
  const CALL_RE = new RegExp(`(?<![.\\w$])${API_ALT}\\s*\\(`, 'g');
  while ((m = CALL_RE.exec(code)) !== null) addSite(m.index, m[1], false);

  // (b) resolved alias call: sp(...)
  for (const [local, api] of fnAlias) {
    const re = new RegExp(`(?<![.\\w$])${esc(local)}\\s*\\(`, 'g');
    while ((m = re.exec(code)) !== null) addSite(m.index, api, true);
  }

  // (c) namespace member call: cp.spawn(...)
  for (const nsName of namespaces) {
    const re = new RegExp(`(?<![\\w$])${esc(nsName)}\\s*\\.\\s*${API_ALT}\\s*\\(`, 'g');
    while ((m = re.exec(code)) !== null) addSite(m.index, m[1], true);
  }

  // (d) inline member call: require('child_process').spawn(...)
  const inlineRe = new RegExp(
    `require\\(\\s*['"]child_process['"]\\s*\\)\\s*\\.\\s*${API_ALT}\\s*\\(`, 'g'
  );
  while ((m = inlineRe.exec(code)) !== null) addSite(m.index, m[1], true);

  for (const idx of [...sites.keys()].sort((a, b) => a - b)) {
    const { api, viaAlias } = sites.get(idx);
    const lineNo = code.slice(0, idx).split('\n').length;
    const lineText = lines[lineNo - 1] || '';

    stats.sites++;
    if (viaAlias) stats.aliasSites++;

    // W69: `exec` / `execFile` are INTERNALLY guarded by Node — they attach
    // their own 'error' handler and surface failure via the callback (or
    // swallow it when no callback is given), so a missing binary can never
    // emit an UNHANDLED 'error'. Verified empirically on node v25.6.1:
    // exec() with and without a callback, and execFile() without one, all
    // survive ENOENT with exit 0; spawn() without a listener is UNCAUGHT.
    if (api === 'exec' || api === 'execFile') { stats.safeInternalApi++; continue; }

    // W70: fork() verified empirically to be genuinely RISKY:
    //   fork(missing.js)                  -> survives, child exits 1
    //   fork(missing.js,{execPath:'/nope'}) -> UNCAUGHT spawn ENOENT, exit 1
    //   fork(undefined)                   -> synchronous TypeError (catchable)
    // The spawn-level path really can kill the parent, so fork stays risky.

    const varName = resolveAssignedVar(code, idx);
    const windowText = varName
      ? code.slice(idx)
      : lines.slice(lineNo - 1, lineNo - 1 + 40).join('\n');

    // W1110 — CHILD-ALIAS + BINDER SHAPES. Production code hands the child to a
    // local alias before wiring listeners, exactly like every other handle:
    //     _pyW = spawn(python, [...]);  const child = _pyW;  child.on("error", fn)
    // and some modules attach through a private binder:
    //     const on = _bindPyWorker(child);  on(child, "error", handler)
    // The W70 matcher only looked for `<spawnVar>.on("error")`, so both shapes
    // read as UNGUARDED: three fully-guarded Python workers were reported risky
    // and the W70 green assertion (risky === 0) sat RED on main — a permanently
    // red guard is a guard nobody reads, which is how a real unguarded spawn
    // would slip through unnoticed.
    const guardedNames = varName ? [varName, ...resolveChildAliases(code, varName)] : [];
    let matchedVia = null;
    const hasError = varName
      ? guardedNames.some((name) => {
        if (new RegExp(
          `\\b${esc(name)}\\s*\\.\\s*(?:on|once|addListener)\\s*\\(\\s*['"]error['"]`
        ).test(windowText)) {
          matchedVia = name;
          return true;
        }
        // binder shape: anyCall(<name>, "error", handler)
        if (new RegExp(
          `\\b[A-Za-z_$][\\w$]*\\s*\\(\\s*${esc(name)}\\s*,\\s*['"]error['"]`
        ).test(windowText)) {
          matchedVia = name;
          return true;
        }
        return false;
      })
      : /\.\s*(?:on|once|addListener)\s*\(\s*['"]error['"]/.test(windowText);

    if (hasError) {
      // Counted separately so this widening can never be mistaken for the
      // detector going quiet. `safe` stays a superset, so the no-silent-skip
      // invariant (safe + safeInternalApi + risky === sites) still holds.
      if (varName && matchedVia && matchedVia !== varName) stats.aliasGuarded++;
      stats.safe++;
      continue;
    }

    findings.push({
      file: path.relative(ROOT, file),
      line: lineNo,
      api,
      varName: varName || '(anonymous)',
      snippet: lineText.trim().slice(0, 130),
    });
    stats.risky++;
  }
}

const report = { generatedAt: new Date().toISOString(), stats, parseErrors, findings };
fs.writeFileSync('/tmp/child-audit.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify({ stats, parseErrors }, null, 2));

// No-silent-skip invariant (W68/W70): every call site must land in exactly one
// bucket, so a site can never vanish from a green run.
const classified = stats.safe + stats.safeInternalApi + stats.risky;
if (classified !== stats.sites) {
  console.error(`[child-error-listener audit] FATAL: sites=${stats.sites} but classified=${classified}`);
  process.exit(1);
}

console.error(`\n[child-error-listener audit] files=${stats.files} sites=${stats.sites} safe=${stats.safe} safeInternalApi=${stats.safeInternalApi} risky=${stats.risky} aliasSites=${stats.aliasSites} parseErrors=${parseErrors.length}`);
