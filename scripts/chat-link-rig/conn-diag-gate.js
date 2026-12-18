#!/usr/bin/env node
/**
 * Chat Link — Connection Diagnostics Regression Gate (W181 / C9f)
 * ---------------------------------------------------------------
 * Single command that answers: "does the phone's error card still TELL THE
 * TRUTH about why a connection failed?"
 *
 * Why this exists
 *   W178/W179/W180 built a diagnostic card that measures five things
 *   (build / service worker / manifest / socket / pairing), persists a
 *   "last successful connection" baseline, and then derives its own advice
 *   sentence from the comparison instead of printing one blanket sentence.
 *
 *   Every one of those three waves produced the SAME class of bug at least
 *   once (W177, W178, W179, W180 all logged it): a check that silently
 *   stops counting and leaves a green screen. W180 alone produced three
 *   self-corrections of that family — a probe that printed "FAIL" while
 *   tallying neither side, a byte-delta measured in UTF-16 code units, and
 *   a test harness whose slice hid a duplicate declaration.
 *
 *   The card's whole value is that a shortfall is LOUD. So the properties
 *   that make it loud must be enforced mechanically, before deploy — not
 *   re-verified by a human reading a diff at 3am.
 *
 * Checks (all against the SHIPPED artifact, not a reimplementation)
 *   G0  the artifact parses (`node --check`) — nothing else means anything
 *       if the file is broken
 *   G1  `_DIAG_EXPECTED_ROWS` is declared and equals 5 (the five measurements)
 *   G2  BOTH render sites require `_DIAG_EXPECTED_ROWS + 1` — five
 *       measurements PLUS at least one baseline row. A missing baseline may
 *       not render as a clean card (W180 change c)
 *   G3  no site compares against the bare constant (that would silently drop
 *       the baseline requirement back to 5)
 *   G4  both sites carry the hard-red `diagnostics incomplete` line
 *   G5  `_connAdvice` produces all six verdicts (unreadable / never /
 *       build-changed / uncomparable / stale / recent) — the seventh is the
 *       caller's throw-fallback
 *   G6  `showConnectError` derives its title from `_connAdvice` (the sentence
 *       is MEASURED, not guessed)
 *   G7  the old blanket sentence may only appear inside `_connAdvice`'s
 *       `never` branch — where it is CORRECT. It must never come back as an
 *       unconditional title. (A naive substring ban would be wrong here and
 *       would break a legitimate branch: W178's applier lesson, applied in
 *       reverse.)
 *   G8  the throw-path fallback exists and admits it does not know
 *   G9  a genuine socket open still writes the baseline (`ws.onopen` ->
 *       `_noteConnectSuccess`)
 *   G10 `unreadable` is tested BEFORE `none`, so a corrupt store can never
 *       be reported as "never connected" (W179 honesty rule)
 *
 * Usage
 *   node scripts/chat-link-rig/conn-diag-gate.js                 # human summary
 *   node scripts/chat-link-rig/conn-diag-gate.js --json          # machine output
 *   node scripts/chat-link-rig/conn-diag-gate.js --target=/path/to/chat.js
 *
 * Exit codes
 *   0 = the card can still explain itself (all checks PASS)
 *   1 = REGRESSION — the card got quieter; nobody may call the diagnostics live
 *   2 = gate could not run at all (artifact missing / unparseable input)
 *
 * FAIL-CLOSED CONTRACT: a check that cannot be evaluated is a FAIL, never a
 * silent skip. This file is itself subject to the bug class it guards.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ARGS = process.argv.slice(2);
const JSON_OUT = ARGS.includes('--json');
const TARGET_ARG = (ARGS.find((a) => a.startsWith('--target=')) || '').split('=')[1];

const ROOT = path.resolve(__dirname, '..', '..');
const TARGET = TARGET_ARG ? path.resolve(TARGET_ARG) : path.join(ROOT, 'deploy', 'chat-web', 'chat.js');

const results = [];
const ALLOWED = new Set(['PASS', 'FAIL', 'INFO']);

/**
 * Record one verdict. Mirrors the W177/W180 `rec()` fix: an illegal status is
 * coerced to FAIL rather than being counted nowhere. This is the guard that
 * caught the probe printing "FAIL" while tallying neither side.
 */
function rec(id, status, detail) {
  const s = ALLOWED.has(status) ? status : 'FAIL';
  const d = ALLOWED.has(status) ? detail : `illegal status ${JSON.stringify(status)} (coerced to FAIL) — ${detail}`;
  results.push({ id, status: s, detail: d });
  return s === 'PASS';
}

/** Blank out comments only, preserving byte offsets and string literals. */
function maskComments(src) {
  const out = src.split('');
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      while (i < n && src[i] !== '\n') { out[i] = ' '; i++; }
      continue;
    }
    if (c === '/' && c2 === '*') {
      out[i] = ' '; out[i + 1] = ' '; i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      if (i < n) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

/**
 * Blank out string literals AND comments, preserving byte offsets.
 * Used for brace matching so a `{` inside a string cannot corrupt the depth.
 */
function maskCode(src) {
  const out = src.split('');
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      while (i < n && src[i] !== '\n') { out[i] = ' '; i++; }
      continue;
    }
    if (c === '/' && c2 === '*') {
      out[i] = ' '; out[i + 1] = ' '; i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      if (i < n) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out[i] = q;
      i++;
      while (i < n) {
        if (src[i] === '\\') { out[i] = ' '; if (i + 1 < n) out[i + 1] = ' '; i += 2; continue; }
        if (src[i] === q) { out[i] = q; i++; break; }
        if (src[i] !== '\n') out[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

/**
 * Extract a top-level `function NAME(...) { ... }` block using brace matching
 * over a masked copy, so braces inside strings/comments cannot shift the end.
 * Returns null when the function is absent — callers must treat that as FAIL.
 */
function extractFn(src, masked, name) {
  const sig = new RegExp('function[ \\t]+' + name + '[ \\t]*\\(');
  const m = sig.exec(masked);
  if (!m) return null;
  const open = masked.indexOf('{', m.index);
  if (open < 0) return null;
  let depth = 0;
  for (let j = open; j < masked.length; j++) {
    const ch = masked[j];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { start: m.index, end: j + 1, body: src.slice(m.index, j + 1), maskedBody: masked.slice(m.index, j + 1) };
      }
    }
  }
  return null;
}

/**
 * Extract an ASSIGNED arrow-function body, e.g. `wsInst.onopen = () => { ... }`.
 *
 * NOTE (W181 self-correction #3): the socket handlers in chat.js are assigned
 * arrow functions, not `function onopen(...)` declarations, so extractFn()
 * returned null and G9 reported "baseline not written from a real socket
 * open" against entirely correct product code. The gate was looking for the
 * wrong shape, not finding a real defect.
 */
function extractAssignArrow(src, masked, prop) {
  const sig = new RegExp('\\.' + prop + '[ \\t]*=[ \\t]*(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)[ \\t]*=>[ \\t]*\\{');
  const m = sig.exec(masked);
  if (!m) return null;
  const open = masked.indexOf('{', m.index + m[0].length - 1);
  if (open < 0) return null;
  let depth = 0;
  for (let j = open; j < masked.length; j++) {
    const ch = masked[j];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { start: m.index, end: j + 1, body: src.slice(m.index, j + 1) };
      }
    }
  }
  return null;
}

function countOccurrences(hay, needle) {
  if (!needle) return 0;
  let n = 0;
  let at = 0;
  for (;;) {
    const i = hay.indexOf(needle, at);
    if (i < 0) return n;
    n++;
    at = i + needle.length;
  }
}

function main() {
  // ---- G0: the artifact must exist and parse ----------------------------
  if (!fs.existsSync(TARGET)) {
    rec('G0', 'FAIL', `artifact not found: ${TARGET} — the gate cannot pass on a file it cannot read`);
    return finish(2);
  }
  const raw = fs.readFileSync(TARGET, 'utf8');
  const sha = crypto.createHash('sha256').update(raw).digest('hex');

  rec('G0a', 'INFO', `${TARGET} · ${Buffer.byteLength(raw, 'utf8')} bytes · sha256 ${sha.slice(0, 12)}…`);

  const check = spawnSync(process.execPath, ['--check', TARGET], { encoding: 'utf8' });
  if (check.status !== 0) {
    rec('G0', 'FAIL', `node --check failed (exit ${check.status}): ${(check.stderr || '').trim().split('\n').slice(0, 3).join(' | ')}`);
    return finish(2);
  }
  rec('G0', 'PASS', 'artifact parses (node --check exit 0)');

  const masked = maskCode(raw);
  const codeNoComments = maskComments(raw);

  // ---- G1: the five measurements are still declared ----------------------
  const constM = /const[ \t]+_DIAG_EXPECTED_ROWS[ \t]*=[ \t]*(\d+)[ \t]*;/.exec(masked);
  const expectedRows = constM ? Number(constM[1]) : null;
  if (expectedRows === null) {
    rec('G1', 'FAIL', '_DIAG_EXPECTED_ROWS is not declared — the row count is no longer pinned, so a shortfall cannot be detected');
  } else if (expectedRows !== 5) {
    rec('G1', 'FAIL', `_DIAG_EXPECTED_ROWS = ${expectedRows}, expected 5 (build / service worker / manifest / socket / pairing)`);
  } else {
    rec('G1', 'PASS', '_DIAG_EXPECTED_ROWS = 5 (five measurements pinned)');
  }

  // ---- G2: both render sites must require measurements + baseline -------
  // NOTE (W181 self-correction #1): count the COMPARISON form only. Each site
  // legitimately contains the expression twice — once in the `if` and once in
  // the "n/6" message string. Counting the bare expression reported 4 and
  // cried regression against correct product code. The invariant is about the
  // guard, so the guard is what gets counted.
  const plusOneCmp = countOccurrences(masked, '< (_DIAG_EXPECTED_ROWS + 1)');
  // NOTE (W181 self-correction #5): `'/'` is a string literal, and `masked`
  // blanks string CONTENTS — so searching it in `masked` can never match and
  // the gate reported 0 messages against correct code. Message text must be
  // searched in codeNoComments (comments blanked, literals preserved).
  const plusOneMsg = countOccurrences(codeNoComments, "'/' + (_DIAG_EXPECTED_ROWS + 1)");
  if (plusOneCmp === 2 && plusOneMsg >= 2) {
    rec('G2', 'PASS', `${plusOneCmp} guard(s) require _DIAG_EXPECTED_ROWS + 1 (5 measurements + >=1 baseline row); ${plusOneMsg} matching "n/6" message(s)`);
  } else {
    rec('G2', 'FAIL', `expected 2 guards comparing "< (_DIAG_EXPECTED_ROWS + 1)" and >=2 matching messages; found guards=${plusOneCmp} messages=${plusOneMsg}. A site that lost the +1 accepts a card with NO baseline row as clean.`);
  }

  // ---- G3: nobody may fall back to the bare constant --------------------
  const bareCmp = countOccurrences(masked, '_DIAG_EXPECTED_ROWS)');
  if (bareCmp === 0) {
    rec('G3', 'PASS', 'no site compares against the bare constant (baseline row cannot be silently dropped)');
  } else {
    rec('G3', 'FAIL', `found ${bareCmp} comparison(s) against bare _DIAG_EXPECTED_ROWS — that recreates the pre-W180 five-row card where a missing baseline looked clean`);
  }

  // ---- G4: the loud shortfall line must exist at both sites ------------
  const incomplete = countOccurrences(codeNoComments, 'diagnostics incomplete');
  if (incomplete >= 2) {
    rec('G4', 'PASS', `${incomplete} hard-red "diagnostics incomplete" guard(s) present`);
  } else {
    rec('G4', 'FAIL', `found ${incomplete} "diagnostics incomplete" guard(s), expected >=2 — a shortfall could render as a clean card`);
  }

  // ---- G5: every verdict must still be reachable ------------------------
  const advice = extractFn(raw, masked, '_connAdvice');
  if (!advice) {
    rec('G5', 'FAIL', '_connAdvice is missing — the card has gone back to guessing');
  } else {
    const KEYS = ['unreadable', 'never', 'build-changed', 'uncomparable', 'stale', 'recent'];
    const missing = KEYS.filter((k) => advice.body.indexOf(`key: '${k}'`) < 0);
    if (missing.length === 0) {
      rec('G5', 'PASS', `_connAdvice emits all ${KEYS.length} verdicts (${KEYS.join(' / ')})`);
    } else {
      rec('G5', 'FAIL', `_connAdvice is missing verdict(s): ${missing.join(', ')} — the card cannot distinguish those failure modes any more`);
    }

    // ---- G10: unreadable must be tested before none --------------------
    // NOTE (W181 self-correction #2): `maskedBody` blanks string CONTENTS, so
    // `key: 'unreadable'` reads as `key: '         '` and the search found
    // nothing — reporting a missing invariant that is actually present. Use
    // the comment-masked body, which preserves literals so the verdict keys
    // stay searchable while commentary cannot fake the ordering.
    const adviceCode = codeNoComments.slice(advice.start, advice.end);
    const iUnreadable = adviceCode.indexOf("'unreadable'");
    const iNever = adviceCode.indexOf("'never'");
    if (iUnreadable < 0 || iNever < 0) {
      rec('G10', 'FAIL', 'cannot locate the unreadable/never branches inside _connAdvice — honesty ordering is unverifiable');
    } else if (iUnreadable < iNever) {
      rec('G10', 'PASS', 'unreadable is tested BEFORE never (a corrupt store is never reported as "never connected")');
    } else {
      rec('G10', 'FAIL', 'never is tested BEFORE unreadable — a corrupt baseline would be reported as "never connected", which is a false accusation');
    }
  }

  // ---- G6: the error card must derive its sentence from _connAdvice -----
  const showErr = extractFn(raw, masked, 'showConnectError');
  if (!showErr) {
    rec('G6', 'FAIL', 'showConnectError is missing — the error card this gate protects no longer exists');
  } else if (showErr.body.indexOf('_connAdvice(') >= 0) {
    rec('G6', 'PASS', 'showConnectError derives its title from _connAdvice (sentence is measured, not guessed)');
  } else {
    rec('G6', 'FAIL', 'showConnectError does not call _connAdvice — the title is hardcoded again, i.e. every failure gets one blanket sentence');
  }

  // ---- G7: the old blanket sentence may live ONLY in correct contexts ---
  //
  // NOTE (W181 self-correction #4): a first version required every occurrence
  // to sit inside _connAdvice. It reported 1 violation at byte 85056 — which
  // turned out to be `out.push(['bad','Pairing', inv + ' — rescan the QR
  // code'])` in _connectDiagLines: when the stored token is MISSING, telling
  // the user to rescan the QR is precisely correct. The rule, not the code,
  // was wrong. The real invariant is narrower and stronger:
  //   (a) the phrase must still exist somewhere (never-connected/pairing-lost
  //       callers must keep a next step), and
  //   (b) it must NEVER appear inside showConnectError, which is where a
  //       blanket title would live, and
  //   (c) every occurrence must be in an allowed context.
  const PHRASE = 'rescan the QR code';
  const diagLines = extractFn(raw, masked, '_connectDiagLines');
  const spans = [];
  let at = 0;
  for (;;) {
    const i = codeNoComments.indexOf(PHRASE, at);
    if (i < 0) break;
    spans.push(i);
    at = i + PHRASE.length;
  }
  const inSpan = (i, s) => !!s && i >= s.start && i < s.end;
  if (!advice) {
    rec('G7', 'FAIL', `cannot verify containment of "${PHRASE}" because _connAdvice is missing`);
  } else if (spans.length === 0) {
    rec('G7', 'FAIL', `"${PHRASE}" is absent entirely — the never-connected / pairing-lost branches lost their (correct) advice, so a genuinely unpaired phone gets no next step`);
  } else {
    const inTitle = spans.filter((i) => inSpan(i, showErr));
    const unaccounted = spans.filter((i) => !inSpan(i, advice) && !inSpan(i, diagLines) && !inSpan(i, showErr));
    if (inTitle.length > 0) {
      rec('G7', 'FAIL', `"${PHRASE}" appears inside showConnectError (byte ${inTitle[0]}) — the blanket title is back, so a phone that connected 10 min ago is told to rescan`);
    } else if (unaccounted.length > 0) {
      rec('G7', 'FAIL', `${unaccounted.length} occurrence(s) of "${PHRASE}" sit in an unrecognised context (first at byte ${unaccounted[0]}) — a new call site reintroduced blanket advice`);
    } else {
      rec('G7', 'PASS', `all ${spans.length} occurrence(s) of "${PHRASE}" sit in correct contexts only (_connAdvice never branch / pairing-lost row); none inside showConnectError`);
    }
  }

  // ---- G8: the throw path must admit it does not know -------------------
  if (!showErr) {
    rec('G8', 'FAIL', 'cannot verify the throw-path fallback because showConnectError is missing');
  } else {
    const admits = showErr.body.indexOf('could not determine why this failed') >= 0;
    const hasCatch = showErr.body.indexOf('catch') >= 0;
    if (admits && hasCatch) {
      rec('G8', 'PASS', 'throw path renders "could not determine why this failed" instead of pretending nothing happened');
    } else {
      rec('G8', 'FAIL', `throw path is not honest (admits_unknown=${admits}, has_catch=${hasCatch}) — an exception would fall back to a confident-but-wrong sentence`);
    }
  }

  // ---- G9: a real socket open must still write the baseline ------------
  // wsInst.onopen is an ASSIGNED arrow function, not a declaration, so this
  // must use extractAssignArrow (see self-correction #3).
  const onopen = extractAssignArrow(raw, masked, 'onopen');
  const defCount = countOccurrences(masked, 'function _noteConnectSuccess(');
  const openedFromOnopen = onopen ? onopen.body.indexOf('_noteConnectSuccess(') >= 0 : false;
  if (openedFromOnopen && defCount === 1) {
    rec('G9', 'PASS', 'wsInst.onopen calls _noteConnectSuccess — every genuine open refreshes the baseline');
  } else {
    rec('G9', 'FAIL', `baseline is not written from a real socket open (from_onopen=${openedFromOnopen}, definitions=${defCount}) — the card would always claim "never connected"`);
  }

  // ---- INFO: what this gate deliberately does NOT prove -----------------
  rec('INFO', 'INFO', 'source-level invariants only. This does not prove the card renders correctly, that a deploy happened, or that Boss\'s phone shows any of it. Rendering evidence lives in evidence/W180/ (real Chrome, 39 PASS).');

  return finish(0);
}

function finish(forceExit) {
  const tally = { PASS: 0, FAIL: 0, INFO: 0 };
  for (const r of results) tally[r.status]++;
  const verdict = tally.FAIL === 0 ? 'PASS' : 'REGRESSION';
  const exit = forceExit === 2 ? 2 : (tally.FAIL === 0 ? 0 : 1);

  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({
      gate: 'conn-diag-gate',
      wave: 'W181 (C9f)',
      target: TARGET,
      verdict,
      exit,
      tally,
      checks: results,
    }, null, 2) + '\n');
  } else {
    for (const r of results) {
      process.stdout.write(`${r.status === 'PASS' ? '  ok  ' : r.status === 'INFO' ? ' info ' : ' FAIL '} ${r.id.padEnd(4)} ${r.detail}\n`);
    }
    process.stdout.write(`\n${verdict} — PASS ${tally.PASS} · FAIL ${tally.FAIL} · INFO ${tally.INFO} (exit ${exit})\n`);
    if (verdict === 'PASS') {
      process.stdout.write('The error card can still measure itself and explain the failure. This is NOT proof that anything is deployed.\n');
    } else {
      process.stdout.write('The card got quieter. Do not deploy: a failure it can no longer describe is a failure Boss cannot act on.\n');
    }
  }
  process.exit(exit);
}

main();
