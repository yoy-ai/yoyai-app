/**
 * login-classifier-auth-patterns.test.js — P4-1b auth-form classifier fix
 *
 * BUG CONTEXT (Boss-reported, 2026-11-05):
 *   YOY filled username + token on WordPress login pages but NEVER clicked
 *   the blue Login button. Root cause chain:
 *     1. WP login button id = "wp-submit" → /submit/i matched
 *        IRREVERSIBLE_PATTERNS → classifyClickRisk returned "irreversible"
 *     2. web_agent_click hard-blocked irreversible without force=true
 *     3. System-prompt HITL line "STOP before: ... Submit ..." made the LLM
 *        self-censor login clicks too
 *   Result: endless "filled but frozen" login flows.
 *
 * FIX:
 *   - AUTH_FORM_PATTERNS whitelist checked BEFORE irreversible (login/
 *     sign-in/wp-submit/register are routine WRITE actions)
 *   - Bare /submit|confirm|complete/ demoted from irreversible; only
 *     commercial/final submit phrases stay irreversible
 *   - \bsubmit\b added to WRITE_PATTERNS as catch-all
 *
 * Run: npx vitest run src/tests/unit/login-classifier-auth-patterns.test.js
 */

const path = require("path");
const pf = require(path.join(__dirname, "../../tools/browser-privacy-filter.js"));
const fs = require("fs");

describe("P4-1b login classifier fix — classifyClickRisk", () => {
  // ── The Boss-reported regression case ──
  test("WP login button (wp-submit) must be WRITE, never irreversible", () => {
    expect(pf.classifyClickRisk("Log In")).toBe("write");
    expect(pf.classifyClickRisk("wp-submit")).toBe("write");
    expect(pf.classifyClickRisk("Submit")).toBe("write");
  });

  test("auth form actions are routine WRITE", () => {
    expect(pf.classifyClickRisk("Sign in")).toBe("write");
    expect(pf.classifyClickRisk("Log in")).toBe("write");
    expect(pf.classifyClickRisk("LOGIN")).toBe("write");
    expect(pf.classifyClickRisk("Sign Up")).toBe("write");
    expect(pf.classifyClickRisk("Register")).toBe("write");
    expect(pf.classifyClickRisk("Authenticate")).toBe("write");
    expect(pf.classifyClickRisk("Remember Me")).toBe("read");
  });

  test("commercial/final submits stay IRREVERSIBLE", () => {
    expect(pf.classifyClickRisk("Buy Now")).toBe("irreversible");
    expect(pf.classifyClickRisk("Confirm Order")).toBe("irreversible");
    expect(pf.classifyClickRisk("Submit Payment")).toBe("irreversible");
    expect(pf.classifyClickRisk("Submit order")).toBe("irreversible");
    expect(pf.classifyClickRisk("Place order")).toBe("irreversible");
    expect(pf.classifyClickRisk("Submit booking")).toBe("irreversible");
    expect(pf.classifyClickRisk("Pay Now")).toBe("irreversible");
    expect(pf.classifyClickRisk("Send money")).toBe("irreversible");
    expect(pf.classifyClickRisk("Delete account")).toBe("irreversible");
    expect(pf.classifyClickRisk("Cancel subscription")).toBe("irreversible");
    expect(pf.classifyClickRisk("Finalise")).toBe("irreversible");
  });

  test("write patterns still classify normally", () => {
    expect(pf.classifyClickRisk("Add to cart")).toBe("write");
    expect(pf.classifyClickRisk("Select option")).toBe("write");
    expect(pf.classifyClickRisk("Save draft")).toBe("read");
  });
});

describe("P4-1b HITL prompt line updated", () => {
  const promptFile = path.join(__dirname, "../../runtime/sdk/context-prompt-family.js");
  const src = fs.readFileSync(promptFile, "utf8");

  test("prompt no longer tells the LLM to stop before bare Submit", () => {
    expect(src).not.toContain("STOP before: Buy, Book, Pay, Submit, Delete.");
  });

  test("prompt clarifies routine form submits are WRITE actions", () => {
    expect(src).toContain("Routine form submits (login, sign-in, wp-submit, contact form) are normal WRITE actions");
  });
});

describe("P4-1b tool docstring consistency", () => {
  const toolFile = path.join(__dirname, "../../tools/web-browser-agent-tools.js");
  const src = fs.readFileSync(toolFile, "utf8");

  test("docstring documents auth-form non-blocking behaviour", () => {
    expect(src).toContain("login / sign-in / wp-submit buttons are routine WRITE actions");
  });
});
