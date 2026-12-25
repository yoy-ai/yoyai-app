#!/usr/bin/env node
/**
 * empty-catch-ratchet.js — COMMIT-TIME enforcement of the empty-catch ceiling.
 *
 * WHY THIS EXISTS (ledger line 459, 2026-11-24)
 * ---------------------------------------------
 * src/tests/unit/w1116-empty-catch-ratchet.test.js froze a per-file CEILING for
 * the empty-catch class, but it only ran inside vitest. Nothing executed it
 * before a commit or a merge, so #4421 grew
 * src/main/whenready-autoupdate.js from 1 empty catch to 2 (ceiling 1) and the
 * ratchet only noticed hours later. A ratchet that is not on the commit path is
 * a report, not a gate.
 *
 * WHAT IT DOES
 * ------------
 * Reads the ceiling table straight out of the ratchet test (single source of
 * truth — no second copy of 300 numbers to drift), counts empty catches in the
 * STAGED blob of every src/**.js file, and refuses the commit when any file
 * exceeds its ceiling or the tree total exceeds BASELINE_TOTAL.
 *
 * Staged blob, not working tree: what is about to be committed is the index.
 * `git show :<path>` returns it, so a file staged and then further edited on
 * disk is judged by the version that would actually land.
 *
 * SAME DETECTOR AS THE RATCHET
 * ----------------------------
 * CatchClause with ZERO body statements (comment-only counts as empty, because
 * a comment is not a statement). Same optional-catch-binding "catch {" handling
 * and same ESM fallback as the test, so gate and ratchet cannot disagree.
 *
 * Usage:  node scripts/guards/empty-catch-ratchet.js [--quiet] [--json]
 * Exit:   0 = at or below every ceiling     1 = ceiling exceeded / scan failed
 * Bypass (deliberate ceiling raise only):  YOY_ALLOW_EMPTY_CATCH_GROWTH=1
 *   A deliberate raise belongs in the ratchet test, in the SAME commit.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const acorn = require("acorn");

const REPO_ROOT = (() => {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return path.resolve(__dirname, "../..");
  }
})();

const SRC_ROOT = REPO_ROOT;
const SRC_DIR = path.join(SRC_ROOT, "src");
const RATCHET_TEST = path.join(SRC_ROOT, "src/tests/unit/w1116-empty-catch-ratchet.test.js");

// Not production source: test trees, vendored code, and fixture corpora. A
// catch in a fixture is test data, not swallowed production failure.
// [2026-12-24] "vendor" added — the comment above already declared vendored code
// out of scope, but the set omitted it: three.min.js (vendored third-party, MIT)
// ships one upstream empty catch we cannot edit. Kept in sync with the ratchet test.
const EXCLUDED_DIRS = new Set(["node_modules", "tests", "__tests__", "fixtures", "vendor"]);

/**
 * Read the ceiling table out of the ratchet test.
 * Throws if either piece is missing — an empty ceiling map would flag every
 * file, and a zero total would gate nothing.
 */
function loadCeilings() {
  const src = fs.readFileSync(RATCHET_TEST, "utf8");

  const totalMatch = src.match(/const\s+BASELINE_TOTAL\s*=\s*(\d+)/);
  if (!totalMatch) throw new Error(`no BASELINE_TOTAL in ${RATCHET_TEST}`);

  const start = src.indexOf("const BASELINE = {");
  if (start === -1) throw new Error(`no BASELINE map in ${RATCHET_TEST}`);
  const open = src.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) throw new Error("unterminated BASELINE map");

  // eslint-disable-next-line no-new-func
  const baseline = new Function(`return (${src.slice(open, end + 1)});`)();
  if (!baseline || typeof baseline !== "object") throw new Error("BASELINE did not evaluate to an object");

  return { baseline, total: Number(totalMatch[1]) };
}

/** Empty-catch count for one SOURCE STRING — mirrors the ratchet test. */
function countEmptyCatchInSource(src) {
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: "latest", locations: true });
  } catch {
    // ESM fallback: a src file using import/export is still production source
    // and must not be silently skipped (mirrors the ratchet's fallback).
    try {
      ast = acorn.parse(src, { ecmaVersion: "latest", locations: true, sourceType: "module" });
    } catch {
      return { count: 0, parsed: false };
    }
  }
  let n = 0;
  (function visit(node) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CatchClause" && node.body.body.length === 0) n += 1;
    for (const key in node) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === "string" && visit(c));
      else if (v && typeof v.type === "string") visit(v);
    }
  })(ast);
  return { count: n, parsed: true };
}

/** Staged file list (relative to repo root). */
function stagedPaths() {
  try {
    const out = execFileSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACM"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return new Set(out.split("\n").map((s) => s.trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** STAGED blob when staged, else the working tree. */
function readSource(absPath, relPath, staged) {
  if (staged.has(relPath)) {
    try {
      return execFileSync("git", ["show", `:${relPath}`], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      // staged blob unreadable -> fall through to disk
    }
  }
  try {
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function walkJs(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      walkJs(p, out);
    } else if (entry.name.endsWith(".js")) {
      out.push(p);
    }
  }
  return out;
}

/**
 * The whole check, side-effect free (no printing, no exit) so the structural
 * guard suite can consume it. Returns:
 * { ok, total, totalCeiling, violations:[{file,actual,ceiling}], totalViolation, unparsed }
 */
function audit() {
  const ceilings = loadCeilings();
  const staged = stagedPaths();
  const counts = {};
  let total = 0;
  let unparsed = 0;

  for (const abs of walkJs(SRC_DIR, [])) {
    const rel = path.relative(SRC_ROOT, abs).split(path.sep).join("/");
    const src = readSource(abs, rel, staged);
    if (src == null) continue;
    const { count, parsed } = countEmptyCatchInSource(src);
    if (!parsed) {
      unparsed += 1;
      continue;
    }
    if (count > 0) {
      counts[rel] = count;
      total += count;
    }
  }

  const violations = Object.keys(counts)
    .filter((f) => counts[f] > (ceilings.baseline[f] || 0))
    .map((f) => ({ file: f, actual: counts[f], ceiling: ceilings.baseline[f] || 0 }));

  const totalViolation = total > ceilings.total ? { actual: total, ceiling: ceilings.total } : null;

  return {
    ok: violations.length === 0 && !totalViolation,
    total,
    totalCeiling: ceilings.total,
    files: Object.keys(counts).length,
    violations,
    totalViolation,
    unparsed,
  };
}

function main(argv) {
  const quiet = argv.includes("--quiet");
  const json = argv.includes("--json");

  if (process.env.YOY_ALLOW_EMPTY_CATCH_GROWTH === "1") {
    if (!quiet) console.log("[empty-catch-ratchet] bypassed via YOY_ALLOW_EMPTY_CATCH_GROWTH=1");
    return 0;
  }

  let r;
  try {
    r = audit();
  } catch (err) {
    console.error(`[empty-catch-ratchet] FATAL: cannot run audit — ${err.message}`);
    return 1;
  }

  if (json) {
    console.log(JSON.stringify(r, null, 2));
  } else if (!r.ok) {
    console.error("[empty-catch-ratchet] ⛔ COMMIT REFUSED — empty-catch ceiling exceeded");
    for (const v of r.violations) {
      console.error(`  ${v.file}: ${v.actual} > ceiling ${v.ceiling}`);
    }
    if (r.totalViolation) {
      console.error(`  TREE TOTAL: ${r.totalViolation.actual} > ceiling ${r.totalViolation.ceiling}`);
    }
    console.error("  Fix: put a statement in the catch (bounded log, stat, rethrow) — or, if the");
    console.error("  rise is deliberate, raise the ceiling in w1116-empty-catch-ratchet.test.js");
    console.error("  in the SAME commit so the ratchet and the gate agree.");
  } else if (!quiet) {
    console.log(
      `[empty-catch-ratchet] ✅ ${r.total} sites across ${r.files} files ` +
        `(ceiling ${r.totalCeiling}) — no file above its ceiling`,
    );
  }

  return r.ok ? 0 : 1;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { loadCeilings, countEmptyCatchInSource, audit, main };
