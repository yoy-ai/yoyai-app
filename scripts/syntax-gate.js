#!/usr/bin/env node
// syntax-gate.js — SINGLE OWNER for "does this file parse?" across the repo.
//
// WHY THIS FILE EXISTS (2026-11-09 03:28 tick, measured not assumed):
// Three different syntax gates each carried their OWN hand-written file scope,
// so the same bug class could ship through whichever one was narrowest:
//
//   .github/workflows/sync-check.yml   find src scripts tests -name "*.js"
//        -> blind to every .cjs/.mjs (29 files at the time of writing).
//        PROVEN false green: injecting `function broken({` into
//        scripts/zz-injected-broken.cjs made `node --check <file>` exit 1,
//        yet the step still printed "PASS: full-repo syntax check".
//
//   .github/workflows/release.yml      git ls-files 'src/**/*.js' 'scripts/*.js'
//        -> blind to .cjs/.mjs AND to all 58 scripts/<subdir>/*.js, because
//        'scripts/*.js' is not recursive. 2680 of 2804 tracked JS-family files
//        were in scope; the release gate is the last one before shipping.
//
//   lint-staged.config.js              "src/**/*.js"
//        -> .cjs/.mjs never got a pre-commit parse at all.
//
// Fixing each scope separately would repeat last tick's lesson verbatim
// (df20ba5de): scope is not owner. Same class => one implementation, N callers.
// Every gate above now shells out to this file, so widening the scope once
// widens it everywhere and it cannot drift back.
//
// SCOPE WIDENING — .ts (2026-11-09 03:44 tick, measured not assumed):
//   supabase/functions/stripe-webhook/index.ts (268 lines: Stripe signature
//   verification + subscription sync — the AUTHORITATIVE "money -> access" path)
//   was covered by NO parse gate. EXT_RE stopped at js/cjs/mjs, and
//   `npm run verify:stripe-webhook` only probes the DEPLOYED endpoint over the
//   network, so a syntax error could only surface at runtime, after a payment.
//
//   The obvious fix was rejected by measurement. On v24.20.0 `node --check` on
//   .ts is wrong in BOTH directions:
//     . CJS-shaped TS  (`const a: number = 1;`, no import/export)  -> exit 1
//         FALSE RED: Node only strips types when it detects ESM, so every
//         valid annotation reads as a syntax error.
//     . ESM-shaped TS  (`export function broken({` — a real error) -> exit 0
//         FALSE GREEN: the gate would have "checked" the money path and passed.
//   So .ts is parsed by the TypeScript compiler instead (parse-only, no type
//   checking, no tsconfig needed): every broken fixture above FAILs, every valid
//   one PASSes, including the real 268-line file.
//
//   Single owner preserved — this file still decides what "parses" for every
//   caller. `typescript` is required LAZILY: when it is not installed the gate
//   prints SYNTAX SKIP per file plus a WARN summary and keeps enforcing
//   js/cjs/mjs. Visible blindness, never a silent green.
//
// CONTRACT
//   node scripts/syntax-gate.js                 # whole repo (git-tracked)
//   node scripts/syntax-gate.js a.cjs b.mjs     # only these files (lint-staged)
//   node scripts/syntax-gate.js --root <dir>    # explicit tree (tests/CI)
//   node scripts/syntax-gate.js --json          # machine-readable summary
//   exit 0 = every in-scope file parsed; exit 1 = at least one did not;
//   exit 2 = gate could not run (git + fs walk both failed) — never a silent pass.
//
// Node stdlib only: this runs inside CI before `npm ci` in some jobs.

"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

// EXT_RE is pinned by w350 (owner-drift guard): js/cjs/mjs go through
// `node --check`, which is exact for them. .ts is a SEPARATE path on purpose —
// see the SCOPE WIDENING note above for the measurement that proves
// `node --check` cannot be trusted with TypeScript.
const EXT_RE = /\.(?:js|cjs|mjs)$/i;
const TS_EXT_RE = /\.(?:ts|mts|cts)$/i;
const IN_SCOPE_RE = new RegExp(EXT_RE.source + "|" + TS_EXT_RE.source, "i");
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "out", "coverage"]);

function parseArgs(argv) {
  const opts = { root: process.cwd(), json: false, files: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root") opts.root = path.resolve(argv[++i] || ".");
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else opts.files.push(a);
  }
  opts.root = path.resolve(opts.root);
  return opts;
}

// Primary scope: exactly what git will ship. Using git also keeps build
// artefacts and untracked scratch files out of the gate (a stray .cjs in the
// working tree must not turn CI red for everyone).
function listFromGit(root) {
  const res = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  if (res.error || res.status !== 0 || typeof res.stdout !== "string") return null;
  return res.stdout.split("\0").filter(Boolean);
}

// Fallback scope for tarball/export checkouts (no .git). Same extension set,
// so a source export is never weaker than a git checkout.
function listFromFs(root) {
  const out = [];
  (function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(path.join(dir, e.name));
      } else if (e.isFile() && IN_SCOPE_RE.test(e.name)) {
        out.push(path.relative(root, path.join(dir, e.name)));
      }
    }
  })(root);
  return out;
}

function collect(opts) {
  if (opts.files.length) return { files: opts.files, source: "explicit" };
  const git = listFromGit(opts.root);
  if (git) {
    return { files: git.filter((f) => IN_SCOPE_RE.test(f)), source: "git" };
  }
  const fsList = listFromFs(opts.root);
  if (!fsList.length) return { files: [], source: "none" };
  return { files: fsList, source: "fs-walk" };
}

// node --check takes ONE file. `node --check a.js b.js` checks only a.js and
// exits 0 (re-proved on v24.20.0 during the 02:20 tick), so the gate must
// spawn once per file or silently skip everything after the first.
function checkOne(root, file) {
  const abs = path.isAbsolute(file) ? file : path.join(root, file);
  const res = spawnSync(process.execPath, ["--check", abs], { encoding: "utf8" });
  if (res.status === 0) return null;
  const reason = (res.stderr || "").split("\n").filter(Boolean).slice(0, 4).join("\n");
  return { file, reason: reason || `node --check exited ${res.status}` };
}

// Lazily loaded so the js/cjs/mjs path keeps its "Node stdlib only" contract
// (some CI jobs run this gate before `npm ci`).
let _ts;
let _tsTried = false;
function loadTs() {
  if (_tsTried) return _ts;
  _tsTried = true;
  try {
    _ts = require("typescript");
  } catch {
    _ts = null;
  }
  return _ts;
}

// Parse-only: no type checking, no tsconfig, no emit. Returns null when the
// file parses; a { skipped } marker when the parser is unavailable (reported
// loudly, never silently green); a { file, reason } failure otherwise.
function checkTs(root, file) {
  const abs = path.isAbsolute(file) ? file : path.join(root, file);
  const ts = loadTs();
  if (!ts) return { file, skipped: true, reason: "typescript not installed — file NOT parsed" };
  let src;
  try {
    src = fs.readFileSync(abs, "utf8");
  } catch (e) {
    return { file, reason: "unreadable: " + e.message };
  }
  const kind = /\.mts$/i.test(abs)
    ? ts.ScriptKind.MTS
    : /\.cts$/i.test(abs)
      ? ts.ScriptKind.CTS
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.Latest, true, kind);
  const diags = sf.parseDiagnostics || [];
  if (!diags.length) return null;
  const d = diags[0];
  const pos = sf.getLineAndCharacterOfPosition(d.start || 0);
  const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
  const more = diags.length > 1 ? ` (+${diags.length - 1} more)` : "";
  return { file, reason: `TS${d.code} ${pos.line + 1}:${pos.character + 1} ${msg}${more}` };
}

// One dispatch point: the extension decides the parser, and only this file
// decides either of them.
function checkFile(root, file) {
  return TS_EXT_RE.test(file) ? checkTs(root, file) : checkOne(root, file);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("usage: node scripts/syntax-gate.js [--root <dir>] [--json] [file ...]");
    process.exit(0);
  }

  const { files, source } = collect(opts);
  if (!files.length) {
    // fail closed: an empty scope means the gate did not check anything, and a
    // green "0 files" line is exactly how a gate rots into decoration.
    console.error("SYNTAX GATE: no files in scope (source=" + source + ") — refusing to pass");
    process.exit(2);
  }

  const failures = [];
  const skipped = [];
  for (const f of files) {
    const bad = checkFile(opts.root, f);
    if (!bad) continue;
    if (bad.skipped) skipped.push(bad);
    else failures.push(bad);
  }
  const checkedCount = files.length - skipped.length;
  const tsCount = files.filter((f) => TS_EXT_RE.test(f)).length - skipped.length;

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: failures.length === 0,
          checked: checkedCount,
          failed: failures.length,
          skipped: skipped.length,
          source,
          failures,
          skippedFiles: skipped,
        },
        null,
        2
      )
    );
  } else {
    for (const f of skipped) {
      console.error("SYNTAX SKIP: " + f.file + " — " + f.reason);
    }
    for (const f of failures) {
      console.error("SYNTAX FAIL: " + f.file);
      console.error(
        f.reason
          .split("\n")
          .map((l) => "  " + l)
          .join("\n")
      );
    }
    if (skipped.length) {
      console.error(
        `SYNTAX GATE: WARN — ${skipped.length} TypeScript file(s) were NOT parsed (parser unavailable). ` +
          `js/cjs/mjs results below are still enforced; this is visible blindness, not a green light.`
      );
    }
    if (failures.length) {
      console.error(
        `SYNTAX GATE: FAIL — ${failures.length}/${checkedCount} files do not parse (scope: ${source}, js/cjs/mjs + ts)`
      );
    } else {
      const tsNote = tsCount > 0 ? ` + ${tsCount} ts` : "";
      console.log(
        `PASS: syntax gate — ${checkedCount} files parsed (js/cjs/mjs${tsNote}, scope: ${source}, single owner: scripts/syntax-gate.js)`
      );
    }
  }

  process.exit(failures.length ? 1 : 0);
}

if (require.main === module) main();

module.exports = {
  collect,
  checkOne,
  checkTs,
  checkFile,
  listFromGit,
  listFromFs,
  EXT_RE,
  TS_EXT_RE,
  IN_SCOPE_RE,
};
