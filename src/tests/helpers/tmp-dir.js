/**
 * Single owner for per-test temp directories — BOTH halves of the lifecycle.
 *
 * Why this exists: `function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), "…")); }`
 * had been copy-pasted into 38 test files. Every copy could drift (different base
 * dir, swallowed mkdir error, silent non-unique naming) and a fix to one never
 * reached the other 37 — the classic dup_name signal debt-scan.py reports.
 *
 * 2026-11-14 (beat88c524cf1b): PR #2458 gave CREATION a single owner (mkTmpDir)
 * but left DESTRUCTION behind. Teardown was still hand-copied into 16 test files
 * as `try { fs.rmSync(x, { recursive: true, force: true }); } catch {}` — 16
 * empty catches, each 3.0 on debt-scan.py's silent_catch signal, and each one
 * able to drift independently. Ownership of "how a temp dir is torn down" was
 * therefore split across half an owner and 16 private re-implementations.
 * rmTmpDir closes that half so call sites can no longer disagree.
 *
 * Callers keep their own prefix so temp residue stays attributable to one test.
 */
import fs from "fs";
import os from "os";
import path from "path";

export function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Remove a per-test temp dir. `force: true` already makes ENOENT a no-op, so the
 * only way into the catch is a real failure (EPERM/EBUSY/ENOTEMPTY) — which is
 * exactly the case an empty catch used to erase. It is logged BOUNDED (one line,
 * code or message, path reduced to its basename, capped) because teardown
 * failures are diagnostics, not fatal: a leftover mkdtemp dir must not fail a
 * suite whose assertions already passed.
 */
export function rmTmpDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    const why = String((e && e.code) || (e && e.message) || e).slice(0, 120);
    process.emitWarning(`[tmp-dir] teardown failed (${path.basename(String(dir))}): ${why}`);
  }
}
