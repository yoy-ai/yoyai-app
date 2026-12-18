/**
 * [W1110-A111] Pin test — connect-oauth-test silent-catch sentinels
 *
 * Lane: fix/connect-oauth-silent-catch-w1110
 * Guards: 3 catch sites (saveConfig L41-empty / registry-refresh L233-empty /
 * setupIntegration-throw L247-silent) must stay on census vocabulary + keep
 * console.warn visibility so OAuth/connector failures are never silently
 * swallowed again. Original fallback behavior (in-memory state kept, failure
 * UI rendered) is pinned unchanged.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "renderer", "js", "connect-oauth-test.js");
const src = readFileSync(FILE, "utf8");

describe("[W1110-A111] connect-oauth-test silent-catch pins", () => {
  it("A111-0 file surface: 285-line split (twin collapse), extraction header + 5 exported fns intact", () => {
    // 305 -> 285 lines: debt beat 13:41 collapsed the OAuth twins into _runOAuthFlow (was 302 -> 305 at #1789).
    // [beat 0331] exact line-count pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). A line count is a forgeable proxy: a
    // same-length content change kept it GREEN. Re-pin a sanctioned refactor
    // via YOY_PIN_UPDATE=1 in the same PR; structural assertions stay unconditional.
    expectPinSnapshot("w1110-a111-connect-oauth-test", snapshotOf(src), {
      context: { retires: "exact line-count pin (286)", file: "w1110-a111-connect-oauth-silent-catch.test.js" },
    });
    expect(src).toContain("extracted from connect-tab.js (AME Cycle 90, 2026-10-20)");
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

  it("A111-1 saveConfig catch (was L41 empty): on-vocab sentinel + warn, in-memory state kept", () => {
    const m = src.match(/await window\.YOY\.saveConfig\(cfg\);\s*\} catch \(e\) \{[\s\S]{0,600}?\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("[ConnectOAuth] saveConfig failed");
  });

  it("A111-2 registry badge refresh catch (was L233 empty): on-vocab sentinel + warn", () => {
    const m = src.match(/await renderResolvedIntegrationRegistry\(\);\s*\} catch \(e\) \{[\s\S]{0,600}?\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("[ConnectOAuth] registry badge refresh failed");
  });

  it("A111-3 setupIntegration throw catch (was L247 silent): warn before failure UI render", () => {
    const m = src.match(/\} catch \(e\) \{[\s\S]{0,200}?Connection test threw[\s\S]{0,900}?body\.innerHTML =/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("[ConnectOAuth] setupIntegration threw");
    expect(m[0]).toContain("best-effort");
  });

  it("A111-4 regression guard: zero silent catches remain in this file", () => {
    expect(src).not.toMatch(/catch\s*\(_\w*\)\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\(\w+\)\s*\{\s*\}/);
  });

  it("A111-5 control-flow pin: ghost-ipc explicit check + Try Again restore path unchanged", () => {
    expect(src).toContain("result.success === false"); // ghost-ipc guard kept
    expect(src).toContain("connectWizardPrevHtml = prevHtml"); // v1.6.5 hoist kept
    expect(src).toContain("Connection failed"); // failure UI kept
    expect(src).toContain("Try Again"); // restore button kept
    expect((src.match(/catch \(e\) \{[\s\S]{0,80}?showToast/g) || []).length).toBeGreaterThanOrEqual(2); // startGoogle/startMicrosoft outer catches still toast
  });
});
