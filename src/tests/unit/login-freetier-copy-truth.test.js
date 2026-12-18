// login-freetier-copy-truth.test.js — the sign-up page must not invent or deny limits.
//
// WHY (2026-11-28, audit D1): the register form advertised "Free Tier — Basic Chat / Memory /
// 3 Projects / 5 Skills". Nothing in the app enforces project or skill caps (grep: no
// projectLimit / skillsLimit anywhere), so those numbers were invented — and they greeted
// every new user at the exact moment we ask them to register, while Boss's standing rule is
// that registration is never a gate.
//
// The first two proposed fixes were each wrong in a different direction:
//   - one re-labelled the tags ("Projects / Skills") but kept the gating list;
//   - one replaced them with "no limits" — false, because the app DOES cap deep tasks
//     (pro-heartbeat.js: FREE_DAILY_DEEP_TASK_LIMIT = 5).
// Copy that errs in either direction is the same defect: it describes a product we don't ship.
//
// INVARIANT: whatever limit the page states equals the limit the code enforces, and the page
// never claims a cap we don't have or denies one we do.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const LOGIN = readFileSync(join(ROOT, "src/renderer/login.html"), "utf8");
// User-visible text only: HTML comments are documentation for us, never shown to a user,
// and they legitimately quote the wrong copy they replaced.
const LOGIN_TEXT = LOGIN.replace(/<!--[\s\S]*?-->/g, " ");
const HEARTBEAT = readFileSync(join(ROOT, "src/account/pro-heartbeat.js"), "utf8");

// The one limit the product actually enforces.
const LIMIT = Number(HEARTBEAT.match(/FREE_DAILY_DEEP_TASK_LIMIT\s*=\s*(\d+)/)?.[1] ?? NaN);

describe("sign-up copy tells the truth about limits", () => {
  it("L0: the enforced free-tier limit exists and is a number", () => {
    expect(Number.isFinite(LIMIT), "FREE_DAILY_DEEP_TASK_LIMIT must be declared").toBe(true);
    expect(LIMIT).toBeGreaterThan(0);
  });

  it("L1: no invented feature caps on the register form", () => {
    for (const ghost of ["3 Projects", "5 Skills", "Basic Chat", "Free Tier"]) {
      expect(LOGIN_TEXT, `invented limit '${ghost}' must not appear`).not.toContain(ghost);
    }
  });

  it("L2: the page never claims 'no limits' while a limit is enforced", () => {
    // "no limits", "unlimited", "no caps" — all false for deep tasks.
    expect(LOGIN_TEXT).not.toMatch(/no limits|unlimited|no caps/i);
  });

  it("L3: if the page states a daily deep-task number it equals the enforced one", () => {
    const m = LOGIN_TEXT.match(/(\d+)\s*(?:deep tasks?|deep-task)/i);
    if (!m) return; // no number stated is also honest — L2 covers the over-claim
    expect(Number(m[1])).toBe(LIMIT);
  });

  it("L4: the page keeps saying an account is optional (never a gate)", () => {
    expect(LOGIN_TEXT).toMatch(/account is optional|never a gate|optional/i);
  });

  // [2026-12-12, Brian — Boss directive 12:51] The shipped default is early access (entitlements.isEarlyAccess()
  // is true unless YOY_EARLY_ACCESS=0), which enforces no limit and refuses trials (entitlement-gate.js
  // startTrial -> early_access_no_trials). So the sign-up page states no daily cap and sells no trial.
  // NOTE: vitest.config.js pins YOY_EARLY_ACCESS=0 for the paid-path suites, so this is pinned statically
  // on purpose. Revisit together with L2/L3 the day a limit is enforced again.
  it("L5: states no daily deep-task cap and sells no trial (early access is the shipped default)", () => {
    expect(LOGIN_TEXT).not.toMatch(/deep task/i);
    expect(LOGIN_TEXT).not.toMatch(/\d+\s+a day|per day|\/ ?day/i);
    expect(LOGIN_TEXT).not.toMatch(/Pro trial/i);
    expect(LOGIN_TEXT).toMatch(/free during early access/i);
  });
});
