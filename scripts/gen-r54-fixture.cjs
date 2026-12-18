#!/usr/bin/env node
"use strict";

// [R54 LINEAGE FIXTURE GENERATOR 2026-11-30]
// WHY THIS EXISTS: src/tests/unit/r54-cdp-nav-split.test.js is a byte-lineage
// guard whose drift reversal used to shell out to git at RUNTIME:
//   hunkPairs(commit, path) -> git show <commit> -- <path>
//   gitShowAt(commit, path) -> git show <commit>:<path>
// Several commits in its drift tables are BRANCH commits of squash-merged
// PRs — NOT ancestors of main, branches deleted — so the objects exist only
// in clones that predate the deletion. On a fresh clone, CI, or any checkout
// after `git prune`, the guard dies with `fatal: bad revision` and main reads
// RED even though the code is untouched (measured 2026-11-30: 12/12 green on
// a machine that still held the objects, G1 red on a clean clone at the same
// commit). A byte-lineage guard must not depend on objects a prune can
// delete.
//
// WHAT THIS DOES: dumps, once, every (commit, path) the test uses into
// src/tests/fixtures/r54-lineage-fixture.json — the hunk pairs hunkPairs()
// would return and the blob texts gitShowAt()/gitShow() would return — with
// the commit id, path, and a sha256 per blob and per hunk set, so drift in
// the fixture itself is detectable at test load time (fails loud, never
// silently skips).
//
// RUN: node scripts/gen-r54-fixture.cjs
//   - from a clone that can still see the objects (verified up front);
//   - regenerate when a drift table gains a commit or PIN/LAST_GREEN moves
//     (the test fails loud naming the missing key until you do).
// The drift tables are parsed OUT OF THE TEST FILE itself, so this script
// and the test can never drift apart.

const { execSync } = require("node:child_process");
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");

const REPO = join(__dirname, "..");
const TEST_PATH = join(REPO, "src", "tests", "unit", "r54-cdp-nav-split.test.js");
const OUT_PATH = join(REPO, "src", "tests", "fixtures", "r54-lineage-fixture.json");

// which files each drift table applies to (mirrors the test's own usage:
// U7 wraps all three family parts; the named tables are per-part)
const TABLE_FILES = {
  U7_DRIFT: ["src/tools/cdp-nav.js", "src/tools/cdp-registry.js", "src/tools/cdp-interact.js"],
  NAV_DRIFT: ["src/tools/cdp-nav.js"],
  REG_DRIFT: ["src/tools/cdp-registry.js"],
  IACT_DRIFT: ["src/tools/cdp-interact.js"],
};

function sh(cmd) {
  return execSync(cmd, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}
const sha = (s) => createHash("sha256").update(s).digest("hex");

const src = readFileSync(TEST_PATH, "utf8");
function mustMatch(re, what) {
  const m = src.match(re);
  if (!m) throw new Error("gen-r54-fixture: cannot extract " + what + " from " + TEST_PATH);
  return m;
}
const PIN = mustMatch(/const PIN = "([0-9a-f]+)"/, "PIN")[1];
const LAST_GREEN = mustMatch(/const LAST_GREEN = "([0-9a-f]+)"/, "LAST_GREEN")[1];

// hunk-set keys (commit, path), taken from the test's own tables
const hunkKeys = [];
for (const [name, paths] of Object.entries(TABLE_FILES)) {
  const body = mustMatch(new RegExp("const " + name + " = \\[([\\s\\S]*?)\\];"), name)[1];
  const commits = [...body.matchAll(/\["([0-9a-f]+)",/g)].map((m) => m[1]);
  if (!commits.length) throw new Error("gen-r54-fixture: " + name + " parsed empty — regex drift");
  for (const c of commits) for (const p of paths) hunkKeys.push([c, p]);
}
// blobs the test reads: the pin blob (gitShow) + the three last-green blobs
// (gitShowAt self-proof x3 + restoreRegTwin's registry splice)
const blobKeys = [
  [PIN, "src/tools/cdp-nav.js"],
  [LAST_GREEN, "src/tools/cdp-nav.js"],
  [LAST_GREEN, "src/tools/cdp-registry.js"],
  [LAST_GREEN, "src/tools/cdp-interact.js"],
];

// reachability pre-check: generating from a pruned clone would silently
// produce a truncated fixture — refuse instead.
const allCommits = [...new Set([...hunkKeys, ...blobKeys].map((k) => k[0]))];
const missing = allCommits.filter(
  (c) => sh("git -C " + JSON.stringify(REPO) + " cat-file -e " + c + " 2>/dev/null; echo $?").trim() !== "0",
);
if (missing.length) {
  throw new Error(
    "gen-r54-fixture: this clone does NOT hold objects for: " +
      missing.join(", ") +
      " — the fixture cannot be generated here. Generate from a clone that still has them (these are branch commits of squash-merged PRs; once every such clone is pruned, the pairs must be re-derived from the GitHub PR diffs).",
  );
}

// EXACT copy of the parser the test used at runtime (quirks included) so the
// dumped pairs are byte-identical to what hunkPairs() returned live.
function hunkPairs(commit, path) {
  const d = sh("git -C " + JSON.stringify(REPO) + " show " + commit + " -- " + path);
  const dl = d.split("\n");
  const pairs = [];
  let i = 0;
  while (i < dl.length) {
    if (dl[i].startsWith("@@")) {
      i++;
      const cur = [];
      const pin = [];
      while (i < dl.length && !dl[i].startsWith("@@") && !dl[i].startsWith("diff ")) {
        const l = dl[i];
        if (l.startsWith("-")) pin.push(l.slice(1));
        else if (l.startsWith("+")) cur.push(l.slice(1));
        else {
          const c = l.startsWith(" ") ? l.slice(1) : l;
          cur.push(c);
          pin.push(c);
        }
        i++;
      }
      const curT = cur.join("\n");
      const pinT = pin.join("\n");
      if (curT !== pinT) pairs.push([curT, pinT]);
    } else i++;
  }
  return pairs;
}

const blobs = blobKeys.map(([commit, path]) => {
  const text = sh("git -C " + JSON.stringify(REPO) + " show " + commit + ":" + path);
  return { commit, path, sha256: sha(text), text };
});
const hunks = hunkKeys.map(([commit, path]) => {
  const pairs = hunkPairs(commit, path);
  return { commit, path, pairs, pairsSha256: sha(JSON.stringify(pairs)) };
});

const head = sh("git -C " + JSON.stringify(REPO) + " rev-parse --short HEAD").trim();
const fixture = {
  meta: {
    generated: new Date().toISOString(),
    generatedFrom: head,
    pin: PIN,
    lastGreen: LAST_GREEN,
    note:
      "Machine-dumped by scripts/gen-r54-fixture.cjs. Do NOT hand-edit: every blob sha256 and hunk-set sha256 is verified at test load time and any edit fails loud. Regenerate deliberately with node scripts/gen-r54-fixture.cjs (requires a clone that still holds the branch-commit objects).",
  },
  blobs,
  hunks,
};
mkdirSync(join(REPO, "src", "tests", "fixtures"), { recursive: true });
writeFileSync(OUT_PATH, JSON.stringify(fixture) + "\n");
const totalPairs = hunks.reduce((n, h) => n + h.pairs.length, 0);
console.log(
  "wrote " + OUT_PATH + " @ " + head + ": " + blobs.length + " blobs, " + hunks.length + " hunk sets (" + totalPairs + " pairs)",
);
