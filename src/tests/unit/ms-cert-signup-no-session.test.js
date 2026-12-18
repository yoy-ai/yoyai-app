/**
 * MS Store cert regression (2026-10-29) — policy 10.1.2.10 "Functionality".
 *
 * Rejection text: "The product's account creation feature is not functional."
 *
 * Root cause proven by live probe, not by reading code:
 *   $ curl -H "apikey: <anon>" .../auth/v1/settings
 *     -> disable_signup:false   mailer_autoconfirm:false
 *   $ curl -X POST .../auth/v1/signup -d '{"email":"andy+certtest...@liteco.com.au",...}'
 *     -> 200, user object with confirmation_sent_at, and **no access_token**
 *
 * With mailer_autoconfirm=false, a created account is NOT a signed-in session.
 * The login screen (src/renderer/login-inline.js) used to treat any
 * { success: true } as a live login: it printed the welcome banner and called
 * navigateMain() 1.5s later. accountManager.signUp() only sets
 * isLoggedIn/saves the session when client.accessToken exists, so the tester
 * landed in a signed-out shell with nothing on disk — indistinguishable from
 * "account creation does not work".
 *
 * These tests pin the rule: signup without a session must NOT pretend to log in,
 * and must tell the user to confirm their email.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const LOGIN_INLINE = path.join(ROOT, "src/renderer/login-inline.js");
const ACCOUNT_MANAGER = path.join(ROOT, "src/account/account-manager.js");
const SUPABASE_CLIENT = path.join(ROOT, "src/account/supabase-client.js");

const loginSrc = fs.readFileSync(LOGIN_INLINE, "utf8");
const accountSrc = fs.readFileSync(ACCOUNT_MANAGER, "utf8");
const clientSrc = fs.readFileSync(SUPABASE_CLIENT, "utf8");

/** Pull the register submit handler out of the login screen source. */
function registerHandler() {
  const start = loginSrc.indexOf("// Register");
  expect(start).toBeGreaterThan(-1);
  const end = loginSrc.indexOf("// Forgot Password", start);
  expect(end).toBeGreaterThan(start);
  return loginSrc.slice(start, end);
}

/** The generated welcome banner — the string the user actually sees on success. */
const WELCOME = "Account created! Welcome to YOY";

describe("MS cert 10.1.2.10: account creation must not fake a session", () => {
  it("login screen detects a signup response with no session token", () => {
    const h = registerHandler();
    expect(h).toMatch(/hasSession/);
    expect(h).toMatch(/access_token/);
    expect(h).toMatch(/session/);
  });

  it("no-session signup does NOT navigate into the app", () => {
    const h = registerHandler();
    const guardIdx = h.indexOf("!hasSession");
    expect(guardIdx).toBeGreaterThan(-1);

    // From the guard up to where the user is handed off to the Sign In tab,
    // there must be no navigateMain() and no success banner.
    const afterGuard = h.slice(guardIdx);
    const guardBlockEnd = afterGuard.indexOf("showLoginTab(email)");
    expect(guardBlockEnd).toBeGreaterThan(-1);
    const guardBlock = afterGuard.slice(0, guardBlockEnd);
    expect(guardBlock).not.toMatch(/navigateMain/);
    expect(guardBlock).not.toContain(WELCOME);
  });

  it("no-session signup tells the user to confirm the email address", () => {
    const h = registerHandler();
    expect(h).toMatch(/confirmation link/i);
  });

  it("no-session signup returns before the success+navigate path", () => {
    const h = registerHandler();
    const guardIdx = h.indexOf("!hasSession");
    const welcomeIdx = h.indexOf(WELCOME);
    expect(guardIdx).toBeGreaterThan(-1);
    expect(welcomeIdx).toBeGreaterThan(guardIdx);
  });

  it("account manager only marks the user logged in when a token exists", () => {
    // The renderer guard is only correct because this is true.
    const signUpIdx = accountSrc.indexOf("async signUp(");
    expect(signUpIdx).toBeGreaterThan(-1);
    const signUpBody = accountSrc.slice(signUpIdx, signUpIdx + 700);
    expect(signUpBody).toMatch(/if\s*\(\s*this\.client\.accessToken\s*\)/);
    expect(signUpBody).toMatch(/this\.isLoggedIn\s*=\s*true/);
  });

  it("supabase signup posts to /auth/v1/signup and tolerates a tokenless reply", () => {
    expect(clientSrc).toMatch(/\/auth\/v1\/signup/);
    // access_token is optional by design (confirmation-required flow).
    expect(clientSrc).toMatch(/if\s*\(\s*data\.access_token\s*\)/);
  });
});
