#!/usr/bin/env node
/**
 * guard-drift-check.cjs — [C770 刀3]
 *
 * Detects byte/geometry guard drift before commit. A test is considered a
 * lineage pin only when it reads the exact source file's bytes or metadata;
 * ordinary runtime imports and unrelated fs assertions are not pins.
 *
 * A test that reads a source only to RUN it (a behaviour contract) is not a
 * pin either. It says so explicitly with `guard-drift: behaviour-contract
 * <basename>` in a comment; the rule below decides when that is honoured.
 */
"use strict";

const { execSync, spawnSync } = require("child_process");
const crypto = require("crypto");
const os = require("os");
const fs = require("fs");
const path = require("path");

const BASE = process.env.GUARD_DRIFT_BASE || "origin/main";
const WARN_ONLY = process.env.GUARD_DRIFT_WARN === "1";

function sh(cmd) {
  return execSync(cmd, { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }).trim();
}


// ── [C775] AUTO_REPIN_BLOCK — auto re-pin patch (Option A, Boss 2026-12-22) ──
// Drift used to mean hand-editing a byte count / sha256 literal in a guard test.
// The detector now also EMITS the re-pin patch for values it can PROVE:
//   • a guard-test literal equal to the PRE-change source value (computed from
//     git show <baseRef>:<src>) that occurs EXACTLY ONCE in that guard file;
//   • a __pins__/<name>.json snapshot whose {bytes,lines,sha256} equals the
//     pre-change source triple.
// Default = dry run: patch printed (so the CI log shows exactly what is stale).
// GUARD_DRIFT_FIX=1 = apply in place. Never auto-applied in CI.
const AUTO_FIX = process.env.GUARD_DRIFT_FIX === "1";

function gitShowRaw(ref, file) {
  try {
    return execSync(`git show ${ref}:${file}`, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (_) {
    return null;
  }
}

function factsOf(text) {
  return {
    bytes: Buffer.byteLength(text, "utf8"),
    lines: (text.match(/\n/g) || []).length,
    chars: text.length,
    sha256: crypto.createHash("sha256").update(text, "utf8").digest("hex"),
  };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function planGuardRepin(guardRel, srcFile, baseRef) {
  const oldText = gitShowRaw(baseRef, srcFile);
  if (oldText == null) return null;
  let newText;
  try { newText = fs.readFileSync(srcFile, "utf8"); } catch (_) { return null; }
  const a = factsOf(oldText), b = factsOf(newText);
  if (a.sha256 === b.sha256) return null;

  const abs = path.resolve(guardRel);
  const before = fs.readFileSync(abs, "utf8");
  let after = before;
  const hits = [];

  for (const n of [64, 16, 12, 10, 8]) {
    const o = a.sha256.slice(0, n), w = b.sha256.slice(0, n);
    if (o === w) continue;
    const c = after.split(o).length - 1;
    if (c === 1) { after = after.split(o).join(w); hits.push(`sha256[${n}] ${o} -> ${w}`); }
    else if (c > 1) hits.push(`sha256[${n}] ${o} ambiguous (${c}x) — skipped`);
  }
  for (const key of ["bytes", "lines"]) {
    if (a[key] === b[key]) continue;
    const re = new RegExp(`\\b${a[key]}\\b`, "g");
    const c = (after.match(re) || []).length;
    if (c === 1) { after = after.replace(re, String(b[key])); hits.push(`${key} ${a[key]} -> ${b[key]}`); }
    else if (c > 1) hits.push(`${key} ${a[key]} ambiguous (${c}x) — skipped`);
  }
  if (after === before) return { rel: guardRel, abs, before, after: null, hits };
  return { rel: guardRel, abs, before, after, hits };
}

function planSnapshotRepin(srcFile, baseRef) {
  const pinsDir = path.join(process.cwd(), "src", "tests", "unit", "__pins__");
  let names = [];
  try { names = fs.readdirSync(pinsDir).filter((f) => f.endsWith(".json")); } catch (_) { return []; }
  const oldText = gitShowRaw(baseRef, srcFile);
  if (oldText == null) return [];
  let newText;
  try { newText = fs.readFileSync(srcFile, "utf8"); } catch (_) { return []; }
  const a = factsOf(oldText), b = factsOf(newText);
  if (a.sha256 === b.sha256) return [];
  const out = [];
  for (const n of names) {
    const p = path.join(pinsDir, n);
    let j;
    try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch (_) { continue; }
    if (j.bytes === a.bytes && j.lines === a.lines && j.sha256 === a.sha256) {
      const before = fs.readFileSync(p, "utf8");
      const next = JSON.stringify({ ...j, bytes: b.bytes, lines: b.lines, sha256: b.sha256 }, null, 2) + "\n";
      out.push({
        rel: path.relative(process.cwd(), p),
        abs: p,
        before,
        after: next,
        hits: [`snapshot ${n}: ${a.sha256.slice(0, 8)}… -> ${b.sha256.slice(0, 8)}…`],
      });
    }
  }
  return out;
}

function repinDiffText(rel, after) {
  const tmp = path.join(os.tmpdir(), `guard-drift-repin-${process.pid}-${path.basename(rel)}`);
  fs.writeFileSync(tmp, after);
  const r = spawnSync("git", ["diff", "--no-index", "--", rel, tmp], { encoding: "utf8" });
  try { fs.unlinkSync(tmp); } catch (_) {}
  let out = r.stdout || "";
  out = out.split(tmp).join("b/" + rel);
  return out;
}

// ── [C780] PROVABLE-STALE VERDICT — root fix (Boss 2026-12-23) ──────────────
// Before: a guard that pinned a touched source had to be TOUCHED in the same
// change. "Touched" was a static proxy for "the pin is still valid", so it
// fired on every source edit even when the guard still passed — 37 guards on
// the i18n packs + index.html per PR (2026-12-23), each costing a hand
// re-anchor. The gate now PROVES staleness instead of assuming it: drift is
// reported only when a guard literal that held for the PRE-change source no
// longer holds for the new one — sha prefix, bytes/lines/chars count, or a
// text literal its includes()/toContain() asserts. That is exactly "the guard
// would now FAIL". Anything not provable is left to the unit-test job, which
// already runs every guard test.
const _staleFacts = new Map();
function staleFacts(srcFile, baseRef) {
  const key = baseRef + "::" + srcFile;
  if (_staleFacts.has(key)) return _staleFacts.get(key);
  const oldText = gitShowRaw(baseRef, srcFile);
  let newText = null;
  try { newText = fs.readFileSync(srcFile, "utf8"); } catch (_) {}
  const v = oldText == null || newText == null
    ? null
    : { oldText, newText, a: factsOf(oldText), b: factsOf(newText) };
  _staleFacts.set(key, v);
  return v;
}

function staleEvidence(guardText, srcFile, baseRef) {
  const f = staleFacts(srcFile, baseRef);
  if (!f) return [];
  const { oldText, newText, a, b } = f;
  if (a.sha256 === b.sha256) return [];
  const ev = [];
  for (const n of [64, 16, 12, 10, 8]) {
    const o = a.sha256.slice(0, n);
    if (o === b.sha256.slice(0, n)) continue;
    if (guardText.includes(o)) ev.push("sha256[" + n + "] " + o + "…");
  }
  for (const k of ["bytes", "lines", "chars"]) {
    if (a[k] === b[k]) continue;
    if (new RegExp("\\b" + a[k] + "\\b").test(guardText)) ev.push(k + " " + a[k] + " -> " + b[k]);
  }
  const litRe = /\.(?:includes|toContain)\(\s*(["'`])([^"'`\n]{1,200}?)\1\s*\)/g;
  for (const m of guardText.matchAll(litRe)) {
    const lit = m[2];
    if (!lit) continue;
    if (oldText.includes(lit) && !newText.includes(lit)) {
      ev.push("text literal gone: " + JSON.stringify(lit.slice(0, 40)));
    }
  }
  return ev;
}

function main() {
  const repoRoot = sh("git rev-parse --show-toplevel");
  process.chdir(repoRoot);

  let baseRef;
  try {
    baseRef = sh(`git merge-base HEAD ${BASE}`);
  } catch (_) {
    baseRef = BASE;
  }

  const collect = (cmd) => {
    try {
      return sh(cmd).split("\n").filter(Boolean);
    } catch (err) {
      // Must not vanish: an empty list here would silently downgrade this
      // detector to "clean" for that source (W50 ratchet).
      console.warn("[guard-drift] git query failed (".concat(cmd, "): ").concat(err && err.message ? err.message : String(err)));
      return [];
    }
  };
  const changed = [...new Set([
    ...collect(`git diff --name-only ${baseRef}...HEAD`),
    ...collect("git diff --name-only --cached"),
    ...collect("git diff --name-only"),
    ...collect("git ls-files --others --exclude-standard"),
  ])].filter((f) => fs.existsSync(f));
  const changedSet = new Set(changed);
  if (changedSet.size === 0) {
    console.log("[guard-drift] no changed files — clean.");
    return;
  }

  const SRC_PINNABLE = /^(src|deploy)\/.*\.(js|mjs|cjs|html|json)$/;
  const srcChanged = changed.filter((f) => SRC_PINNABLE.test(f) && !f.includes("/tests/"));
  if (srcChanged.length === 0) {
    console.log("[guard-drift] no pinnable source files touched — clean.");
    return;
  }

  const testDir = path.join(repoRoot, "src", "tests", "unit");
  let testFiles = [];
  try { testFiles = fs.readdirSync(testDir).filter((f) => /\.test\.(js|cjs)$/.test(f)); } catch (_) {
    console.log("[guard-drift] no unit test dir found — clean.");
    return;
  }

  const drift = [];
  const untouchedNotStale = [];
  for (const srcFile of srcChanged) {
    const base = path.basename(srcFile);
    for (const tf of testFiles) {
      const testPath = path.join(testDir, tf);
      let content;
      try { content = fs.readFileSync(testPath, "utf-8"); } catch (_) { continue; }

      const refsExactPath =
        content.includes(`"${srcFile}"`) || content.includes(`'${srcFile}'`) ||
        content.includes(`/${base}"`) || content.includes(`/${base}'`);
      if (!refsExactPath) continue;

      // A true lineage pin must read the target source path (not merely import
      // it) and assert bytes/geometry from that read. This avoids false positives
      // where a guard test uses fs.statSync/readFileSync only for its temp fixture.
      const sourceRead = new RegExp(
        `(?:readFileSync|statSync)\\([^\\n]*${escapeRe(base)}`,
      ).test(content);
      const hasPinAssertion = /(createHash|byteLength|\.size\)|\.length\)|toBe\()/.test(content);
      if (!sourceRead || !hasPinAssertion) continue;

      const testRel = `src/tests/unit/${tf}`;

      // Explicit opt-out for a behaviour contract: the test reads the source only to RUN
      // it (cut a function out, execute it in a vm) and asserts on behaviour, not on
      // bytes, hash, size, length or text geometry. It declares, in a comment:
      //     guard-drift: behaviour-contract <basename>
      // Honoured only when the file has NO strong pin term, so a real byte/hash/size/
      // length guard can never opt out, and only for the named source. Every honoured
      // line is printed, so the opt-out shows in the CI log and in the PR diff.
      // Not a heuristic on purpose: among the toBe-only tests on main that execute a
      // source in a sandbox, about half are real ordering/structure pins (22 of 45).
      const strongPinTerm = /(createHash|byteLength|\.size\)|\.length\))/.test(content);
      const declaredContracts = new Set();
      // Longest extension first + lazy prefix + a trailing boundary: with `js` tried before
  // `json`, a declared contract for `foo.json` was captured as `foo.js`, so the
  // documented opt-out never matched the touched .json source (C771b regression).
  for (const m of content.matchAll(/guard-drift:\s*behaviour-contract\s+([\w.-]+?\.(?:json|mjs|cjs|html|js))(?!([\w.-]))/g)) {
        declaredContracts.add(m[1]);
      }
      if (declaredContracts.has(base) && !strongPinTerm) {
        if (!changedSet.has(testRel)) {
          console.log(`[guard-drift] behaviour-contract declared, not a byte/geometry pin: ${testRel}  ->  ${srcFile}`);
        }
        continue;
      }
      if (changedSet.has(testRel)) continue; // touched in this change — re-anchored
      const ev = staleEvidence(content, srcFile, baseRef);
      if (ev.length > 0) {
        drift.push({ guard: testRel, pinnedSource: srcFile, evidence: ev });
      } else {
        untouchedNotStale.push({ guard: testRel, pinnedSource: srcFile });
      }
    }
  }

  if (drift.length === 0) {
    if (untouchedNotStale.length > 0) {
      console.log(
        `[guard-drift] ${untouchedNotStale.length} guard(s) pin a touched source but NO pin literal is invalidated — they still hold, no re-anchor needed:`
      );
      for (const u of untouchedNotStale.slice(0, 12)) console.log(`   · ${u.guard}  pins  ${u.pinnedSource}`);
      if (untouchedNotStale.length > 12) console.log(`   … and ${untouchedNotStale.length - 12} more (all still hold)`);
    }
    console.log(`[guard-drift] ✅ clean — ${srcChanged.length} source file(s) touched, all pinned guards updated.`);
    return;
  }
  console.error(`[guard-drift] ⚠️ ${drift.length} guard(s) pin a touched source file but were NOT updated:`);
  for (const d of drift) console.error(`   • ${d.guard}  pins  ${d.pinnedSource}  [${(d.evidence || []).join("; ")}]`);
  console.error("\nRe-anchor the byte/geometry guard in the same change, or use GUARD_DRIFT_WARN=1 only for a documented rollout.");
  // ── [C775] emit / apply the re-pin patch ────────────────────────────────
  const plans = [];
  for (const d of drift) {
    const p = planGuardRepin(d.guard, d.pinnedSource, baseRef);
    if (p) plans.push(p);
    for (const s of planSnapshotRepin(d.pinnedSource, baseRef)) plans.push(s);
  }
  let applied = 0;
  let unresolved = 0;
  if (plans.length > 0) {
    console.error("\n[guard-drift] ── auto re-pin patch (C775) ──");
    for (const p of plans) {
      for (const h of p.hits) console.error("   • " + h);
      if (!p.after) { unresolved++; continue; }
      console.error(repinDiffText(p.rel, p.after));
      if (AUTO_FIX) { fs.writeFileSync(p.abs, p.after); applied++; }
    }
    if (AUTO_FIX && applied > 0 && unresolved === 0) {
      console.error(`[guard-drift] ✅ auto re-pin applied to ${applied} file(s). Review the diff and commit it in the SAME PR as the source change.`);
      return;
    }
    if (!AUTO_FIX) {
      console.error("[guard-drift] DRY RUN — nothing written. Apply in place: GUARD_DRIFT_FIX=1 node scripts/guard-drift-check.cjs");
    }
  }

  if (!WARN_ONLY) process.exitCode = 1;
}

main();
