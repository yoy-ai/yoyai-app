/**
 * update-check-truth.test.js
 *
 * WHY (measured on a live dev instance, 2026-11-22 19:45): calling the `check-for-updates` IPC returned
 *
 *     { available: true, version: undefined, source: "dev-skipped" }
 *
 * `available` was hard-coded `true` whenever the dual-updater call did not throw. So the app said "an update is
 * available" with no version, on a run that had deliberately skipped the check. Any UI that trusts `available` shows a
 * bogus banner, and a packaged run that skips for another reason (no feed configured, offline on first launch) would do
 * the same. For a launch where auto-update is one of the three named critical systems, "we never checked" must never be
 * reported as "there is an update".
 *
 * This pins the contract: `available` is true ONLY when a version came back.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const nodeRequire = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO, "src/ipc/update-handlers.js");
const src = fs.readFileSync(SRC, "utf8");

// Strip comments first. The fix's own explanation quotes the old `{ available: true, version: undefined }` shape, and a
// raw grep counts that prose as code — the exact mistake I made in the stream-empty-chunk test earlier tonight. A guard
// that cannot tell prose from code fails against a correct build and gets deleted.
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");

const checkBlock = () => {
  const clean = stripComments(src);
  const i = clean.indexOf('ipcMain.handle("check-for-updates"');
  return clean.slice(i, clean.indexOf("});", i) + 3);
};

describe("check-for-updates must not invent an update", () => {
  it("derives availability from a real version, not from 'did not throw'", () => {
    const block = checkBlock();
    expect(block).toMatch(/_hasUpdate\s*=\s*!!_version/);
    expect(block).toMatch(/available:\s*_hasUpdate/);
    // The old hard-coded literal must be gone.
    expect(block).not.toMatch(/available:\s*true/);
  });

  it("reports the skip honestly instead of pretending there is an update", () => {
    const block = checkBlock();
    expect(block).toMatch(/source\s*===\s*"dev-skipped"/);
    expect(block).toMatch(/reason:\s*_hasUpdate\s*\?/);
  });

  it("still keeps a distinct path when the updater is unavailable entirely", () => {
    const block = checkBlock();
    expect(block).toMatch(/Updates not available in dev mode/);
  });
});
