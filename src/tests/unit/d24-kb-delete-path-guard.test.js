/**
 * D24-F001 — knowledge-delete path-traversal guard is a bare prefix check.
 *
 * The handler builds:
 *   const filePath = path.join(targetDir, id);
 *   if (!filePath.startsWith(targetDir)) return { success:false, error:"Invalid path" };
 *   fs.unlinkSync(filePath);
 *
 * `startsWith(targetDir)` WITHOUT a trailing path separator accepts any sibling
 * directory whose name shares the prefix (e.g. targetDir "/d/long-term" also
 * matches "/d/long-term-evil/x.md"). path.join normalises "../long-term-evil/x.md"
 * into exactly that sibling path, so the guard is bypassed and an arbitrary file
 * OUTSIDE the intended directory can be unlinked.
 *
 * Card acceptance: "刪除規則一致 / 路徑穿越" — the delete must never escape the
 * category directory, and ids must be plain filenames (no separators, no "..").
 *
 * The fix: reject ids that contain a path separator or are ".."/"." (ids are
 * always filenames from a directory listing), and use a separator-aware
 * containment check as defence in depth.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join, resolve, sep } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../../ipc/knowledge-handlers.js");
const code = readFileSync(SRC, "utf8");

// Slice out the knowledge-delete handler body for inspection.
function deleteHandlerBody() {
  const start = code.indexOf('"knowledge-delete"');
  expect(start, "knowledge-delete handler must exist").toBeGreaterThan(-1);
  return code.slice(start, start + 3200);
}

describe("D24-F001 — knowledge-delete path guard (no traversal escape)", () => {
  it("rejects ids containing a path separator or parent ref (source guard)", () => {
    const body = deleteHandlerBody();
    // Must actively validate the id, not merely rely on a prefix startsWith.
    const hasIdValidation =
      /id\s*[!=]==?\s*["'`]\.\.["'`]/.test(body) ||
      /includes\s*\(\s*["'`][/\\]["'`]\s*\)/.test(body) ||
      /path\.basename\s*\(\s*id\s*\)/.test(body) ||
      /[\\/]\.\.[\\/]/.test(body) ||
      /separator|path\.sep/.test(body);
    expect(hasIdValidation, "id must be validated against separators/.. before use").toBe(true);
  });

  it("containment check is separator-aware, not a bare startsWith (source guard)", () => {
    const body = deleteHandlerBody();
    // The naive guard `filePath.startsWith(targetDir)` must be upgraded to
    // `startsWith(targetDir + path.sep)` (or equivalent resolve+sep containment).
    const naive = /filePath\.startsWith\(\s*targetDir\s*\)/.test(body);
    const sepAware =
      /startsWith\(\s*targetDir\s*\+\s*(path\.)?sep\s*\)/.test(body) ||
      /startsWith\(\s*targetDir\s*\+\s*[\\/]/.test(body) ||
      /resolve\([\s\S]{0,80}startsWith/.test(body);
    expect(sepAware, "containment must be separator-aware").toBe(true);
    expect(naive, "bare startsWith(targetDir) guard must NOT remain").toBe(false);
  });

  it("behavioural: prefix-guard bypass is real, separator-guard blocks it", () => {
    // Build the demo with the PLATFORM separator so semantics are identical on
    // POSIX ("/data/...") and win32 ("C:\data\..." — resolve() normalises both).
    // Literally hardcoding "/data/..." flips the demonstration on Windows.
    const targetDir = resolve(sep, "data", "dci", "long-term");
    const maliciousId = ["..", "long-term-evil", "secret.md"].join(sep);
    const filePath = resolve(targetDir, maliciousId); // -> sibling "long-term-evil" dir

    // Naive guard (the bug) — sibling dir with matching prefix escapes.
    const naiveAllows = filePath.startsWith(targetDir);
    // Separator-aware guard (the fix) — blocks it.
    const sepAllows = filePath.startsWith(targetDir + sep);

    expect(naiveAllows, "demonstrates the bypass the naive guard permits").toBe(true);
    expect(sepAllows, "separator-aware guard must block the sibling escape").toBe(false);
  });
});
