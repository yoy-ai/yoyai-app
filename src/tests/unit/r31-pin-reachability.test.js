// r31-pin-reachability.test.js — a pin a clean clone cannot resolve is not a pin.
//
// WHY (2026-12-11, CI run 48634615248 on PR #5081 head eda821678, shard 4/4):
// r31-account-profile-split.test.js pinned G9 at HEAD_PIN = "311e6db93", a PRE-SQUASH
// commit from hugo/pw-strength-label. That commit was never an ancestor of main and
// the branch was deleted after the squash (#5054), so a clean clone — what CI has —
// failed `git show 311e6db93:…` with "fatal: invalid object name" on EVERY pull
// request. The test stayed GREEN on the developer machine only because that machine
// still held the stale remote-tracking ref.
//
// DETECTION GAP:
// G9-style lineage tests compare the BYTES of an object they can already read. None
// asks "can a clean clone even resolve the sha I pinned?", so a pin that drifts onto
// a pre-squash sha is invisible locally and red only in CI — where it was then
// misread as "environment-dependent" (ledger rows 148 and 151 did exactly that).
//
// WHAT THIS FILE PINS (behaviour, not implementation):
//   P1  every sha that a unit test declares as a lineage pin and resolves with `git`
//       is either an ancestor of HEAD (commit) or a present object (blob) — i.e. a
//       clean clone of HEAD can hand back the bytes
//   P2  the census itself is alive: it finds lineage pins, and finds at least one of
//       each kind (a regex that silently stops matching would make P1 vacuously green)
//   P3  the r31 lineage compare holds: pinned account.js === account.js at HEAD
//
// P1 is a sweep, not a one-off: any future pin moved onto an unreachable sha re-reds
// HERE, naming the owning file, line and constant.
//
// SCOPE (honest limit): the census is by NAME — a `const` whose identifier contains
// the segment PIN (HEAD_PIN / BLOB_PIN / PART_PIN / PIN_SHA / PIN …). Constants that
// hold a sha but are named without PIN are NOT swept. A sha that is named without
// PIN and handed to git is out of this guard's sight.
//
// Reference is HEAD (not origin/main): the one ref every clone has, including a CI
// checkout of a pull request.
//
// Red on main ac4e0a6c5: P1 (r31 HEAD_PIN=311e6db93 is not an ancestor of HEAD).
// Green after the re-pin to 7f7f35f61 (the squash on main; byte-identical blob).

import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SELF = path.basename(__filename);
const R31 = "src/tests/unit/r31-account-profile-split.test.js";

function runGit(args, input) {
  return spawnSync("git", args, { cwd: ROOT, encoding: "utf8", input, maxBuffer: 32 * 1024 * 1024 });
}

let headOk = false;
try {
  headOk = runGit(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).status === 0;
} catch {
  headOk = false; // no git / not a repository: P1-P3 skip, they never pass for free
}

/**
 * Lineage pins by name: `const NAME = "hex"` where NAME contains the segment PIN.
 * NOT matched on purpose: content hashes such as ZONE_SHA1 / BODY_SHA / A5_NOW_SHA —
 * a test computes those and never hands them to git, so they cannot break a clone.
 * `…PIN_SHA` still matches (it declares itself a pin).
 */
const PIN_RE = /const\s+([A-Z][A-Z0-9_]*PIN[A-Z0-9_]*|PIN)\s*=\s*["']([0-9a-f]{7,40})["']/g;

function collectPins() {
  const dir = path.join(ROOT, "src/tests/unit");
  const out = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith(".test.js") || f === SELF) continue;
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    let m;
    while ((m = PIN_RE.exec(src))) {
      out.push({ name: m[1], sha: m[2], file: f, line: src.slice(0, m.index).split("\n").length });
    }
  }
  return out;
}

/** sha (as pinned) + resolved full sha + object type, in ONE git process. */
function resolveTypes(pins) {
  if (!pins.length) return [];
  const res = runGit(
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    pins.map((p) => p.sha).join("\n") + "\n",
  );
  expect(res.status, `git cat-file --batch-check exited ${res.status}: ${String(res.stderr).trim()}`).toBe(0);
  const lines = String(res.stdout || "")
    .split("\n")
    .filter(Boolean);
  // one output line per input line, in order — the index is the join key, never the
  // spelling of the sha (git echoes the FULL 40-char sha; pins may be abbreviated)
  expect(lines.length, "cat-file --batch-check did not answer one line per pin").toBe(pins.length);
  return pins.map((p, i) => {
    const parts = lines[i].trim().split(/\s+/);
    return { ...p, full: parts[0] || "", type: parts[1] || "missing" };
  });
}

describe("lineage pins a clean clone can resolve", () => {
  it.skipIf(!headOk)("P2: the census finds lineage pins, and at least one of each kind", () => {
    const resolved = resolveTypes(collectPins());
    const blobs = resolved.filter((p) => p.type === "blob").length;
    const commits = resolved.filter((p) => p.type === "commit").length;
    expect(resolved.length, "pin census found nothing — PIN_RE no longer matches the repo").toBeGreaterThan(0);
    expect(blobs, "no blob pin found — PIN_RE no longer matches blob lineage pins").toBeGreaterThan(0);
    expect(commits, "no commit pin found — PIN_RE no longer matches commit lineage pins").toBeGreaterThan(0);
  });

  it.skipIf(!headOk)("P1: every sha a unit test declares as a lineage pin resolves from a clean clone of HEAD", () => {
    const resolved = resolveTypes(collectPins());
    const bad = [];
    for (const p of resolved) {
      if (p.type === "missing") {
        bad.push(`${p.file}:${p.line} ${p.name}=${p.sha} (unknown object)`);
        continue;
      }
      // A blob sha is content-addressed: a present object === exact bytes. Reachability
      // from a path on HEAD is deliberately NOT required (a lineage pin names the
      // pre-split bytes by design).
      if (p.type === "blob") continue;
      if (p.type !== "commit") {
        bad.push(`${p.file}:${p.line} ${p.name}=${p.sha} (a ${p.type}, not a commit or blob)`);
        continue;
      }
      const anc = runGit(["merge-base", "--is-ancestor", p.full, "HEAD"]);
      if (anc.status !== 0) {
        bad.push(`${p.file}:${p.line} ${p.name}=${p.sha} (not an ancestor of HEAD: pre-squash sha or deleted branch)`);
      }
    }
    expect(bad).toEqual([]);
  });

  it.skipIf(!headOk)("P3: the r31 pin and HEAD carry the byte-identical account.js", () => {
    const src = fs.readFileSync(path.join(ROOT, R31), "utf8");
    const m = /const\s+HEAD_PIN\s*=\s*["']([0-9a-f]{7,40})["']/.exec(src);
    expect(m, "r31 no longer declares HEAD_PIN — re-anchor this guard, do not delete it").not.toBeNull();
    const pinned = runGit(["rev-parse", `${m[1]}:src/renderer/js/account.js`]);
    expect(pinned.status, `git rev-parse ${m[1]}:… exited ${pinned.status}: ${String(pinned.stderr).trim()}`).toBe(0);
    const head = runGit(["rev-parse", "HEAD:src/renderer/js/account.js"]);
    expect(head.status).toBe(0);
    expect(head.stdout.trim()).toBe(pinned.stdout.trim());
  });
});
