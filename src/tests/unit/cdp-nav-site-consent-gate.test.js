/**
 * WIRING GUARD — per-site consent actually gates the real-profile escalation.
 *
 * The store unit tests prove the permission logic. They do NOT prove the router
 * asks it. Without this file, a future refactor could delete the gate line and
 * every other test would stay green while the browser silently ran as the user
 * again — which is exactly the regression Boss's rule forbids.
 *
 * THREE invariants are pinned:
 *   1. cdp-nav's W30 escalation calls siteConsent.checkConsent(url) BEFORE it
 *      tears down the isolated browser / switches to the real profile.
 *   2. A blocked consent returns null (falls through to the wall report) and
 *      never reaches closeCDP().
 *   3. The wall outcome exposes a consentRequired ASK with the three options,
 *      so the agent offers "Always allow / Allow once / Not now" instead of
 *      dead-ending.
 *   4. The web-tools router defaults to "isolated", not "auto" (a default of
 *      "auto" silently used the user's real profile while the UI said
 *      "YOY Browser").
 */
const fs = require("fs");
const path = require("path");
import { describe, test, expect } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const NAV = fs.readFileSync(path.join(REPO, "src/tools/cdp-nav.js"), "utf8");
const WEB_TOOLS = fs.readFileSync(path.join(REPO, "src/tool-handlers/web-tools.js"), "utf8");

describe("cdp-nav — the escalation is gated, in the right order", () => {
  test("requires the consent store", () => {
    expect(NAV).toMatch(/const siteConsent = require\("\.\/site-consent-store"\)/);
  });

  test("calls checkConsent() BEFORE it marks the session escalated", () => {
    const consentAt = NAV.indexOf("siteConsent.checkConsent(url)");
    const escalateAt = NAV.indexOf('cdpState.set("_loginEscalated", true)');
    expect(consentAt).toBeGreaterThan(-1);
    expect(escalateAt).toBeGreaterThan(-1);
    expect(consentAt).toBeLessThan(escalateAt);
  });

  test("calls checkConsent() BEFORE it tears the isolated browser down", () => {
    const consentAt = NAV.indexOf("siteConsent.checkConsent(url)");
    const teardownAt = NAV.indexOf("await closeCDP()");
    expect(teardownAt).toBeGreaterThan(-1);
    expect(consentAt).toBeLessThan(teardownAt);
  });

  test("a refused consent returns null and skips the teardown (no profile touch)", () => {
    // The exact block: gate -> return null, with NO closeCDP between them.
    const block = NAV.slice(
      NAV.indexOf("const consent = siteConsent.checkConsent(url);"),
      NAV.indexOf('cdpState.set("_loginEscalated", true);'),
    );
    expect(block).toMatch(/if \(!consent\.allowed\)/);
    expect(block).toMatch(/return null;/);
    expect(block).not.toMatch(/closeCDP/);
    expect(block).not.toMatch(/set\("_profileModeOverride"/);
  });

  test("surfaces the three-way ASK when permission is missing or refused", () => {
    expect(NAV).toMatch(/consentRequired:/);
    expect(NAV).toMatch(/options: \["always", "once", "deny"\]/);
    // the ask must carry the origin so the grant is scoped to THAT site
    expect(NAV).toMatch(/site: consentStatus\.key/);
  });
});

describe("web-tools router — default must not be the real profile", () => {
  test("defaults browserMode to 'isolated'", () => {
    // [2026-12-24 re-anchor LANE-WORKFLOW] no pin = isolated (backend) — security.browserMode
    // is an allowance, not the routing default; the user lane needs control_user_browser.
    expect(WEB_TOOLS).toMatch(/const browserMode = _pin \|\| sec\.browserMode \|\| "isolated";/);
  });

  test("no longer defaults to 'auto' (auto cascades into the user's profile)", () => {
    expect(WEB_TOOLS).not.toMatch(/const browserMode = sec\.browserMode \|\| "auto";/);
  });
});
