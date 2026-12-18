/**
 * [queue row 3.1 · 2026-11-17] .husky/pre-push DELETE false-positive.
 *
 * WHY THIS TEST EXISTS (real incident):
 *   The pre-push guard used to short-circuit on the CHECKED-OUT branch —
 *   `current_branch == main` => exit 1 — BEFORE it ever read the refs on
 *   stdin. So pure branch housekeeping was rejected:
 *
 *     (on main)  git push origin --delete beat/debt-cache-hygiene
 *     => ⛔ BLOCKED: Direct push to 'main' is not allowed.
 *
 *   ...even though a deletion publishes NO commits to any branch. Found by
 *   the 2010 beat during cleanup; the workaround was to check out another
 *   branch just to delete a stale one, which is exactly the kind of thing a
 *   guard should not make you do.
 *
 * CONTRACT UNDER TEST (from the row's Definition of Done): the verdict comes
 * from the PUSHED REFS ONLY —
 *   block <=> some stdin line has remote_ref = refs/heads/main with a
 *             non-zero local_sha (a real update / force-push to main)
 *   allow <=> any non-main remote_ref, from ANY checkout, and deletions
 *             (local_sha = 40 zeros) of anything except main
 *
 * HOW: the hook is executed for real (sh .husky/pre-push) with real stdin
 * lines, in the real repo, so the verdict is the hook's actual exit code —
 * not a string-guess about its source. Two PATH shims keep it hermetic and
 * make the test STRONGER than a manual repro:
 *   • `node`  -> exits 0, so the (unchanged, byte-identical) boot-smoke step
 *               cannot dominate the run time or the verdict;
 *   • `git`   -> answers `rev-parse --abbrev-ref HEAD` with "main" and
 *               `--show-toplevel` with the repo root, i.e. every case below
 *               runs as if the worktree were sitting on main. If the guard
 *               ever starts consulting the checked-out branch again, cases
 *               1 and 4 go red immediately.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const HOOK = path.join(REPO_ROOT, ".husky", "pre-push");
const ZERO = "0".repeat(40);
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

/** Run the real hook with the given stdin lines; return {status, out}. */
function runHook(lines, shimDir) {
  const input = lines.join("\n") + "\n";
  const res = spawnSync("sh", [HOOK], {
    input,
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` },
  });
  return { status: res.status, out: `${res.stdout || ""}${res.stderr || ""}` };
}

let shimDir;

beforeEach(() => {
  shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "prepush-shim-"));
  const nodeShim = path.join(shimDir, "node");
  fs.writeFileSync(nodeShim, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const gitShim = path.join(shimDir, "git");
  fs.writeFileSync(
    gitShim,
    [
      "#!/bin/sh",
      `case "$*" in`,
      `  *--abbrev-ref*) echo main ;;`,
      `  *--show-toplevel*) echo "${REPO_ROOT}" ;;`,
      `  *) echo "${REPO_ROOT}" ;;`,
      "esac",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
});

afterEach(() => {
  if (shimDir) fs.rmSync(shimDir, { recursive: true, force: true });
});

describe("pre-push guard decides from pushed refs only (row 3.1)", () => {
  it("CASE 1 — delete of a FEATURE ref from a main checkout is ALLOWED", () => {
    // the exact repro from the row: no commits published, only a ref removed
    const { status, out } = runHook([`(delete) ${ZERO} refs/heads/beat/debt-cache-hygiene ${SHA_A}`], shimDir);
    expect(out).not.toMatch(/BLOCKED/);
    expect(status).toBe(0);
  });

  it("CASE 2 — an update to refs/heads/main is BLOCKED", () => {
    const { status, out } = runHook([`refs/heads/feat/x ${SHA_A} refs/heads/main ${ZERO}`], shimDir);
    expect(out).toMatch(/BLOCKED/);
    expect(status).toBe(1);
  });

  it("CASE 3 — deleting refs/heads/main itself is BLOCKED", () => {
    const { status, out } = runHook([`(delete) ${ZERO} refs/heads/main ${SHA_A}`], shimDir);
    expect(out).toMatch(/BLOCKED/);
    expect(status).toBe(1);
  });

  it("CASE 4 — any non-main remote_ref is allowed from a main checkout (P1-6 unchanged)", () => {
    const { status, out } = runHook([`refs/heads/feat/x ${SHA_B} refs/heads/feat/remote-new ${ZERO}`], shimDir);
    expect(out).not.toMatch(/BLOCKED/);
    expect(status).toBe(0);
  });

  it("CASE 5 — one allowed line does not mask a blocked main update in the same push", () => {
    const { status, out } = runHook(
      [
        `refs/heads/feat/x ${SHA_B} refs/heads/feat/remote-new ${ZERO}`,
        `refs/heads/feat/x ${SHA_A} refs/heads/main ${ZERO}`,
      ],
      shimDir,
    );
    expect(out).toMatch(/BLOCKED/);
    expect(status).toBe(1);
  });

  it("CASE 6 — empty stdin (nothing pushed to a branch) exits 0", () => {
    const { status } = runHook([], shimDir);
    expect(status).toBe(0);
  });

  it("boot-smoke step is still present and still no-bypass (byte-identical block)", () => {
    const src = fs.readFileSync(HOOK, "utf8");
    expect(src).toContain("scripts/boot-smoke.js");
    expect(src).toMatch(/boot smoke failed[\s\S]{0,120}exit 1/);
    // the old pre-empting branch check must be gone: it was the false positive
    expect(src).not.toMatch(/current_branch=.?\\?\$?\(git rev-parse --abbrev-ref HEAD\)/);
  });
});
