/**
 * [W1110-A111] Pin test — connect-oauth-test silent-catch sentinels
 *
 * Lane: fix/connect-oauth-test-silent-catch-w1110
 * Guards: 3 catch sites (L41 startGoogleOAuthFlow persist-swallow / L233
 * testAndSaveConnection registry-refresh swallow / L247 testAndSaveConnection
 * failure-card UI) must stay on census vocabulary so a failed OAuth connect /
 * wizard test is never silently swallowed, and the failure card UI must keep
 * surfacing e.message with a Try Again button.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "renderer", "js", "connect-oauth-test.js");
const src = readFileSync(FILE, "utf8");

describe("[W1110-A111] connect-oauth-test silent-catch pins", () => {
  it("A111-0 file surface: 285-line split (twin collapse), family intact (5 fns)", () => {
    // 305 -> 285 lines: debt beat 13:41 collapsed the Google/Microsoft OAuth
    // twins into a single _runOAuthFlow owner (both public fns now delegate).
    // [beat 0331] exact line-count pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). A line count is a forgeable proxy: a
    // same-length content change kept it GREEN. Re-pin a sanctioned refactor
    // via YOY_PIN_UPDATE=1 in the same PR; structural assertions stay unconditional.
    // [2026-11-23 20:05 re-pin] connect-oauth-test.js 14,093 -> 14,913B, 283 -> 298L. #4460 (7e6a666dc) — "a
    // configured install is never covered by the first-run wizard": the gate now reads the sealed-key state before
    // showing the wizard (+23/-8). Structural A111 assertions below still hold unchanged.
    expectPinSnapshot("w1110-a111-connect-oauth-test", snapshotOf(src), {
      context: { retires: "exact line-count pin (286)", file: "w1110-a111-connect-oauth-test-silent-catch.test.js" },
    });
    for (const fn of [
      "function showOnboardingModal()",
      "async function startGoogleOAuthFlow(service)",
      "async function startMicrosoftOAuthFlow(service)",
      "async function testAndSaveConnection(appId, provider)",
      "async function testCapabilityConnection(serviceId, capabilityName)",
    ]) {
      expect(src).toContain(fn);
    }
  });

  it("A111-1 L41 config-persist swallow: on-vocab sentinel inside braces (no bare catch)", () => {
    // Re-pinned C950: 54572011a restored the warn trail, so the catch binder is (e)
    // with a multi-line comment + console.warn instead of the old single-line catch (_).
    const m = src.match(/await window\.YOY\.saveConfig\(cfg\);\s*\n\s*\} catch \(e\) \{[\s\S]{0,500}?\n\s*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("[ConnectOAuth] saveConfig failed");
    // the bare-catch regression this pin guards against must stay gone
    expect(src).not.toMatch(/saveConfig\(cfg\);\s*\n\s*\} catch \(_\) \{[^\n]*\}/);
  });

  it("A111-2 L233 registry-refresh swallow: on-vocab sentinel inside braces (comment no longer trails the brace)", () => {
    // Re-pinned C950: multi-line comment inside catch (e) + console.warn trail (54572011a).
    const m = src.match(/await renderResolvedIntegrationRegistry\(\);\s*\n\s*\} catch \(e\) \{[\s\S]{0,500}?\n\s*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("[ConnectOAuth] registry badge refresh failed");
    expect(src).not.toMatch(/\} catch \(_\) \{\} \/\/ refresh capability grid badges/);
  });

  it("A111-3 L247 failure-card catch: on-vocab intentional sentinel + error UI intact", () => {
    // Re-pinned C950: the failure-card catch now opens with a multi-line comment
    // ("Connection test threw ... non-fatal to renderer") + console.warn before the UI.
    const m = src.match(/\} catch \(e\) \{[\s\S]{0,200}?Connection test threw[\s\S]{0,900}?body\.innerHTML =/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("[ConnectOAuth] setupIntegration threw");
    // failure card still surfaces the error and offers retry
    expect(src).toContain("Connection failed");
    expect(src).toMatch(/\(e\.message \|\| "Could not connect\./);
    expect(src).toContain("Try Again");
  });

  it("A111-4 regression guard: zero silent catches remain in this file", () => {
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/); // no empty catch of any binder
    const offVocab = src.match(
      /catch\s*\([^)]*\)\s*\{\s*\/\*(?![^*]*(best-effort|intentional|optional|non-fatal|expected|cleanup|safe to ignore|not an error|rethrow:))[^*]*\*\/\s*\}/,
    );
    expect(offVocab).toBeNull();
  });

  it("A111-5 control-flow pin: success path + outer OAuth error toast unchanged", () => {
    expect(src).toContain('OAuth error: " + e.message'); // _runOAuthFlow outer catch still warns (both twins delegate)
    expect(src).toContain("updateConnectSummary();"); // success summary refresh retained
    expect(src).toContain("renderResolvedIntegrationRegistry();"); // capability-grid refresh retained
  });
});
