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

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const BASE = process.env.GUARD_DRIFT_BASE || "origin/main";
const WARN_ONLY = process.env.GUARD_DRIFT_WARN === "1";

function sh(cmd) {
  return execSync(cmd, { encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 }).trim();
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
        `(?:readFileSync|statSync)\\([^\\n]*${base.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`,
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
      if (!changedSet.has(testRel)) drift.push({ guard: testRel, pinnedSource: srcFile });
    }
  }

  if (drift.length === 0) {
    console.log(`[guard-drift] ✅ clean — ${srcChanged.length} source file(s) touched, all pinned guards updated.`);
    return;
  }
  console.error(`[guard-drift] ⚠️ ${drift.length} guard(s) pin a touched source file but were NOT updated:`);
  for (const d of drift) console.error(`   • ${d.guard}  pins  ${d.pinnedSource}`);
  console.error("\nRe-anchor the byte/geometry guard in the same change, or use GUARD_DRIFT_WARN=1 only for a documented rollout.");
  if (!WARN_ONLY) process.exitCode = 1;
}

main();
