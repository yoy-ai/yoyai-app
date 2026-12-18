/**
 * W1109 (2026-11-09 17:05) — workspace-output-watcher silent-catch surfacing.
 *
 * Background: audit-silent-catch.cjs flagged 6 sites in
 * src/runtime/workspace-output-watcher.js (4 EMPTY + 2 SILENT). The worst was
 * the boot-sweep catch: a dead sweep meant shell deliverables written during
 * app start silently never reached the chat — the exact gap this watcher was
 * built (2026-09-18) to close, failing invisibly.
 *
 * Fix shape (guards-follow-code, u011 / empty-catch-guard precedent):
 *   - every catch now routes through logger (debug) or logger.warn (boot sweep)
 *   - file keeps the "watcher errors are logged only" no-throw contract
 *
 * This guard pins the SOURCE SHAPE so the cluster can never quietly regress
 * to silent swallowing. Census re-run remains the numeric gate:
 *   node scripts/audit-silent-catch.cjs | grep output-watcher  → 0
 */
import { describe, it, expect } from "vitest";
import { readSource as read } from "../helpers/read-source.js";

describe("W1109 workspace-output-watcher silent-catch surfacing", () => {
  const src = read("src/runtime/workspace-output-watcher.js");

  it("has zero silent catch blocks (census shape)", () => {
    expect(src).not.toMatch(/catch\s*(\(_\))?\s*\{\s*\}/);
  });

  it("boot-sweep failure surfaces at warn level", () => {
    expect(src).toMatch(/boot sweep failed/);
    expect(src).toMatch(/logger\.warn\(\s*`\[WorkspaceWatcher\] boot sweep failed/);
  });

  it("sweep readdir/stat skips leave a debug trace", () => {
    expect(src).toMatch(/sweep readdir failed/);
    expect(src).toMatch(/sweep stat failed/);
  });

  it("logger fallback is announced, not silent", () => {
    expect(src).toMatch(/runtime\/logger unavailable/);
  });
});
