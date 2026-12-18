/**
 * W1110-A68 pin test — dual-updater.js dev-guard silent-catch visibility
 * Lane: fix/dual-updater-devguard-silent-catch-w1110
 *
 * The silent-catch census (scripts/audit-silent-catch.cjs) flagged
 * src/runtime/dual-updater.js once inside checkForUpdates():
 *   L155 EMPTY — dev-mode guard catch-discards-error with only a comment body
 *
 * The guard is correct behaviour (tests / node scripts must proceed past the
 * electron require) but a BROKEN require (node_modules corruption, bad
 * ELECTRON_RUN_AS_NODE interactions) used to vanish with zero diagnostics —
 * in a dual-source updater, an invisible guard failure means every caller
 * silently skips the dev-skip path and burns a real network check in dev.
 * Fix is visibility-only (named var + bounded console.warn trail, matching
 * this file's existing [DualUpdate] console tag convention) — ZERO behaviour
 * change: no rethrow, no early return, guard-failure still proceeds.
 *
 * Guards:
 *   A68-1 catch has [W1110-A68] sentinel + bounded trail + still proceeds
 *   A68-2 dev-skip return shape unchanged (dev-skipped contract)
 *   A68-3 no bare discarded catch (_) remains anywhere in the file
 *   A68-4 _withTimeout settle-once hygiene intact (clearTimeout + unref)
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_PATH = path.join(__dirname, "..", "..", "runtime", "dual-updater.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");

// Each mechanism is located EXACTLY ONCE and every fact is asserted against
// that one extraction. Previously A68-1 re-searched the whole file for each of
// its four facts AND again for the block itself, and A68-4 pinned three facts
// by unscoped substring — so any of those mechanisms could drift into another
// function in dual-updater.js and the pins would stay green.
function extract(re, label) {
  const m = SRC.match(re);
  if (!m) throw new Error(`${label}: mechanism block not found in dual-updater.js`);
  return m[0];
}

const DEVGUARD_CATCH = extract(
  /\} catch \(e\) \{\s*\n\s*\/\/ Non-Electron context[\s\S]{0,400}?\n\s*\}/,
  "A68-1 dev-guard catch",
);

const WITH_TIMEOUT = extract(/function _withTimeout\(promise, ms\) \{[\s\S]*?\n\}/, "A68-4 _withTimeout");

describe("W1110-A68 dual-updater dev-guard silent-catch visibility", () => {
  it("A68-1 electron-require catch has sentinel + bounded trail + proceeds (no rethrow)", () => {
    expect(DEVGUARD_CATCH).toContain("[W1110-A68]");
    expect(DEVGUARD_CATCH).toContain("[DualUpdate] electron require unavailable — proceeding:");
    expect(DEVGUARD_CATCH).toContain("slice(0, 120)");
    // visibility-only: the catch must NOT rethrow or return early — guard
    // failure still falls through to the real update check
    expect(DEVGUARD_CATCH).toContain("Non-Electron context (tests / node scripts) — proceed with the check.");
    expect(DEVGUARD_CATCH).not.toContain("throw");
    expect(DEVGUARD_CATCH).not.toContain("return");
  });

  it("A68-2 dev-skip return contract unchanged", () => {
    // dev mode must still short-circuit with this exact shape (callers key on it)
    expect(SRC).toContain('return { source: "dev-skipped", result: null, fellBack: false };');
    expect(SRC).toContain("app && !app.isPackaged");
  });

  it("A68-3 no bare discarded catch remains anywhere in the file", () => {
    // "catch (_) {" subsumes "catch (_) {}" — the empty-body literal is not a
    // second mechanism, so it is pinned through its one longer owner.
    expect(SRC.includes("catch (_) {")).toBe(false);
  });

  it("A68-4 _withTimeout settle-once hygiene intact (clearTimeout + unref)", () => {
    expect(WITH_TIMEOUT).toContain('if (typeof timer.unref === "function") timer.unref();');
    expect(WITH_TIMEOUT).toContain("if (timer) clearTimeout(timer);");
    expect(WITH_TIMEOUT).toContain("Promise.race([promise, timeout]).finally(");
  });
});
