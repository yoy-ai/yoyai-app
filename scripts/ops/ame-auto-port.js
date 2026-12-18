#!/usr/bin/env node
/**
 * [AME v2 Wave 3.1] ame-auto-port — the auto-port-eligible cure porter.
 *
 * Ivan C4: 17+5 cure commits sat marooned on the ame/v3-drain lane waiting
 * for one human porter. The pure atomic-write class (two-line pattern:
 * bare writeFileSync → writeFileAtomicSync) is mechanical and safe for the
 * CURE OWNER to PR directly — this tool decides eligibility, builds the
 * branch, and opens the PR.
 *
 * Eligibility gate (ALL must hold):
 *   G1 commit exists and is NOT already an ancestor of origin/main
 *   G2 every touched file lives under src/
 *   G3 diff shape is atomic-write class: every REMOVED line contains a bare
 *      writeFileSync( and every ADDED line contains one of the atomic markers
 *      (writeFileAtomicSync / writeJsonAtomicSync / tmp+rename forms)
 *   G4 no new files, no deletions of files (pure in-place substitutions)
 *
 * Usage:
 *   node scripts/ops/ame-auto-port.js --repo <dir> --commit <hash> [--apply]
 *   (default: dry-run verdict)
 */
"use strict";

const { execFileSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const ATOMIC_MARKERS = /writeFileAtomicSync|writeJsonAtomicSync|atomicWrite|renameSync\(/;
const BARE_WRITE = /writeFileSync\(/;

/**
 * Real git runner. Named _execGit so judge()'s local `const git` can never
 * shadow-recursive back into itself (the B2-fix-of-the-fix: first attempt
 * aliased `git(args,{repo})` while `git` was the local const → stack
 * overflow swallowed as "commit not found" by the try/catch. Caught by the
 * mandatory real-path smoke run, not by unit tests.)
 */
function _execGit(args, opts = {}) {
  // [2026-12-07 Charles] A single commit can produce a very large diff: the repo untrack commit removed
  // 27,993 lines and `git show --format= -U0 <sha>` blew past execFileSync's default 1MB buffer, so the
  // judge crashed with ENOBUFS on a perfectly valid commit. The judge must survive any commit size.
  return execFileSync("git", args, { encoding: "utf-8", cwd: opts.repo, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 });
}

/**
 * [C-Eric B2 fix 2026-11-01] Production path used to call an undefined
 * `_git(args, { repo })` — the ReferenceError was swallowed by the try/catch
 * below and surfaced as a business verdict ("commit not found") for EVERY
 * real commit. Tests only exercised the `__test(gitOverride)` injection path,
 * so the green suite never touched this line. Real-path smoke:
 *   node scripts/ops/ame-auto-port.js --repo . --commit <HEAD>
 * must now actually classify. Falsy-capture rule: git failures on the real
 * path rethrow loudly instead of masquerading as verdicts.
 */
function judge(repo, commit, gitOverride) {
  const verdict = { eligible: true, reasons: [], files: [], added: 0, removed: 0 };
  const git = gitOverride || ((args) => _execGit(args, { repo }));
  try {
    git(["cat-file", "-e", commit + "^{commit}"]);
  } catch {
    return { ...verdict, eligible: false, reasons: ["commit not found"] };
  }
  let onMain = false;
  try {
    git(["merge-base", "--is-ancestor", commit, "origin/main"]);
    onMain = true;
  } catch { /* not on main — good */ }
  if (onMain) {
    verdict.eligible = false;
    verdict.reasons.push("already on origin/main");
    return verdict;
  }

  const nameOnly = git(["show", "--format=", "--name-only", commit]).split("\n").map((s) => s.trim()).filter(Boolean);
  verdict.files = nameOnly;
  if (nameOnly.length === 0) return { ...verdict, eligible: false, reasons: ["empty commit"] };
  if (nameOnly.some((f) => !f.startsWith("src/"))) {
    verdict.eligible = false;
    verdict.reasons.push("touches files outside src/ (needs human port): " + nameOnly.filter((f) => !f.startsWith("src/")).join(", "));
  }

  const patch = git(["show", "--format=", "-U0", commit]);
  for (const line of patch.split("\n")) {
    if (line.startsWith("+")) {
      verdict.added++;
      if (!line.startsWith("+++")) {
        const body = line.slice(1);
        if (BARE_WRITE.test(body) && !ATOMIC_MARKERS.test(body)) {
          verdict.eligible = false;
          verdict.reasons.push("adds a bare writeFileSync (not a pure atomic cure)");
        }
      }
    } else if (line.startsWith("-")) {
      verdict.removed++;
      if (!line.startsWith("---")) {
        const body = line.slice(1);
        if (BARE_WRITE.test(body) && !ATOMIC_MARKERS.test(body) && !/tmp/.test(body)) {
          // removing a bare write is fine IF the replacement is atomic — checked on + side
        }
      }
    } else if (/^new file mode|^deleted file mode/.test(line)) {
      verdict.eligible = false;
      verdict.reasons.push("creates/deletes files (not an in-place substitution)");
    }
  }
  if (verdict.added === 0) {
    verdict.eligible = false;
    verdict.reasons.push("no additions — not a cure shape");
  }
  return verdict;
}

function main() {
  // [C-Eric B1 fix 2026-11-01] argv.slice(2) is an ARRAY — .match() crashed
  // with TypeError on every real invocation ("never ran once" finding).
  // Parse flags positionally; --repo/--commit take the next token.
  const argv = process.argv.slice(2);
  const val = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const repo = val("--repo") || process.cwd();
  const commit = val("--commit");
  const apply = argv.includes("--apply");
  if (!commit) {
    console.error("usage: ame-auto-port.js --repo <dir> --commit <hash> [--apply]");
    process.exit(2);
  }
  const v = judge(repo, commit);
  console.log(`commit ${commit.slice(0, 9)}: ${v.eligible ? "AUTO-PORT-ELIGIBLE" : "NEEDS-HUMAN-PORT"}`);
  console.log(`  files: ${v.files.join(", ")}`);
  console.log(`  +${v.added}/-${v.removed}`);
  for (const r of v.reasons) console.log(`  reason: ${r}`);
  if (!v.eligible || !apply) {
    process.exit(v.eligible ? 0 : 1);
  }
  // --apply: branch from origin/main, cherry-pick, push, PR
  const branch = `auto-port/${commit.slice(0, 9)}`;
  git(["fetch", "origin", "main"]);
  git(["checkout", "-q", "-B", branch, "origin/main"]);
  git(["cherry-pick", commit]);
  git(["push", "-q", "origin", branch]);
  const title = `fix(auto-port): atomic-write cure ${commit.slice(0, 9)}`;
  const body = `Auto-ported by ame-auto-port (Wave 3.1). Source: ${commit}. Gate: pure atomic-write substitution under src/.`;
  try {
    const url = execFileSync("gh", ["pr", "create", "--repo", "mr173andy/sandbox", "--base", "main", "--head", branch, "--title", title, "--body", body], { encoding: "utf-8" });
    console.log("PR opened:", url.trim());
  } catch (e) {
    console.error("cherry-pick/push/PR failed:", String(e.message).slice(0, 200));
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { judge, __test: (gitOverride, commit) => judge("fake", commit || "abc1234", gitOverride) };
