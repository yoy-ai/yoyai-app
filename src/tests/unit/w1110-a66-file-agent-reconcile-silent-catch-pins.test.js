// [W1110-A66] Pin: file-agent scan reconcile silent-catch fix (fix/file-agent-reconcile-silent-catch-w1110)
// Anchor commit: base main 6632d94b4, production file src/runtime/file-agent/index.js L570.
// A66-1 sentinel trail, A66-2 best-effort success path preserved, A66-3 no-throw contract, A66-4 syntax floor.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FILE = join(ROOT, "src", "runtime", "file-agent", "index.js");
const src = readFileSync(FILE, "utf8");

describe("W1110-A66 file-agent reconcile silent-catch pins", () => {
  it("A66-1: reconcile failure now leaves a bounded debug trail (sentinel regex)", () => {
    expect(src).toMatch(
      /Reconcile unavailable after scan \(\$\{String\(e && e\.message \? e\.message : e\)\.slice\(0, 120\)\}\) — stale KB records may persist until next scan/,
    );
  });

  it("A66-2: best-effort success path preserved — reconcileDeletions() call + success debug line intact", () => {
    expect(src).toMatch(/const _pruned = this\._kb\.reconcileDeletions\(\);/);
    expect(src).toMatch(
      /if \(_pruned > 0\) logger\.debug\(`\[FileAgent\] 🧹 Reconciled \$\{_pruned\} stale KB record\(s\) after scan`\)/,
    );
  });

  it('A66-3: catch is bounded, not rethrowing — no "throw" inside the reconcile catch block', () => {
    const m = src.match(
      /} catch \(e\) \{\s*\n\s*\/\/ \[W1110-A66\][\s\S]*?stale KB records may persist until next scan`\);\s*\n\s*\}/,
    );
    expect(m, "reconcile catch block should exist and close without rethrow").toBeTruthy();
    expect(m[0]).not.toMatch(/\bthrow\b/);
  });

  it("A66-4: production file still parses under this Node (V8 syntax floor)", () => {
    expect(() => execFileSync(process.execPath, ["--check", FILE], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });
});
