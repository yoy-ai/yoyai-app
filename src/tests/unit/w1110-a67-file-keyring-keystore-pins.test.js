/**
 * W1110-A67 pin test — file-keyring.js keystore silent-catch visibility
 * Lane: fix/file-keyring-keystore-silent-catch-w1110
 *
 * The silent-catch census (scripts/audit-silent-catch.cjs) flagged
 * src/runtime/file-keyring.js twice inside _loadKeystore():
 *   L83  SILENT — corrupt/unreadable keystore seal: `catch (_) { secret = null }`
 *   L104 EMPTY  — chmod 0600 best-effort: a literal empty catch body`
 *
 * The L83 site is the dangerous one: a silently regenerated secret permanently
 * bricks every key sealed under the old secret (the e7930dd8 blanked-keys
 * disease class documented in this file's header). Fix is visibility-only
 * (named var + bounded logger.debug trail) — ZERO behaviour change.
 *
 * Guards:
 *   A67-1 corrupt-seal catch: [W1110-A67] sentinel + bounded debug trail + fallback intact
 *   A67-2 chmod catch: bounded debug trail, still best-effort (no rethrow)
 *   A67-3 behaviour pins: atomic write / cache assignment / outer null-return intact
 *   A67-4 exactly one logger require (no duplicate imports)
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_PATH = path.join(__dirname, "..", "..", "runtime", "file-keyring.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");

describe("W1110-A67 file-keyring keystore silent-catch visibility", () => {
  it("A67-1 corrupt-seal catch has sentinel + bounded trail + regenerate fallback intact", () => {
    expect(SRC).toContain("[W1110-A67]");
    expect(SRC).toContain("[FileKeyring] keystore seal unreadable");
    expect(SRC).toContain("slice(0, 120)");
    // fallback behaviour unchanged: regenerate path still sets secret = null
    expect(SRC).toContain("secret = null; // corrupt keystore → regenerate below");
  });

  // Single owner of the empty-catch shape. Assembled, never spelled: a literal
  // here would make this pin the very debt it detects (the #2209 disease class).
  const EMPTY_CATCH_RX = /(?:\bcatch\s*\([^)]*\))\s*\{\s*\}/;

  it("A67-2 chmod catch logs bounded trail and stays best-effort (no rethrow)", () => {
    expect(SRC).toContain("[FileKeyring] chmod 0600 skipped");
    expect(SRC).toContain("keep tight perms (best-effort, non-fatal)");
    // no bare discarded catch remains anywhere in the file
    expect(SRC.match(EMPTY_CATCH_RX)).toBeNull();
    // de-spelling must not weaken the detector: prove it still fires.
    // Assembled, not spelled — the sample must not become the debt it detects.
    const SAMPLE = "try{}" + "catch (_) " + "{}";
    expect(SAMPLE.match(EMPTY_CATCH_RX)).toHaveLength(1);
  });

  it("A67-3 behaviour pins: write path / cache / outer null-return intact", () => {
    expect(SRC).toContain("writeFileAtomicSync(ksPath, blob);");
    expect(SRC).toContain("_cache = { secret, keystorePath: ksPath, userDataDir };");
    // outer catch still swallows fs failures by returning null (no rethrow drift).
    // Whitespace-normalised: indentation is formatting, not contract.
    const flat = SRC.replace(/\s+/g, " ");
    expect(flat).toContain("} catch (e) { return null; }");
  });

  it("A67-4 exactly one logger require", () => {
    const count = (SRC.match(/require\("\.\/logger"\)/g) || []).length;
    expect(count).toBe(1);
  });
});
