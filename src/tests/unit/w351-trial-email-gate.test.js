import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-11-09T00:00:00Z");

/**
 * W351 — LAUNCH DECISION 2026-11-09 (Boss).
 *
 * The free tier is anonymous: download, run, no email, no account. The 14-day
 * PRO trial is NOT — it is granted only to an account whose email is verified.
 *
 * This suite pins that boundary so it cannot drift back to "everyone gets 14
 * days PRO silently", and equally pins that thin/headless account stubs keep
 * the legacy behaviour (otherwise every unrelated trial test would break).
 */
describe("W351 Pro trial requires a verified email", () => {
  function mkGate(accountManager, tier = "free") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w351-"));
    const counter = new DeepTaskCounter({
      storePath: path.join(dir, "ledger.json"),
      clock: () => T0,
    });
    // Copy descriptors WITHOUT invoking getters (one test deliberately supplies
    // an account object that throws when touched).
    const am = { getTier: () => tier };
    for (const k of Object.keys(accountManager)) {
      Object.defineProperty(am, k, Object.getOwnPropertyDescriptor(accountManager, k));
    }
    const gate = new EntitlementGate({
      counter,
      accountManager: am,
      mode: "enforce",
      clock: () => T0,
    });
    return { gate, counter };
  }

  it("refuses an anonymous machine — free stays free, no trial", () => {
    // A real AccountManager that has never signed in: client exists, user null.
    const { gate, counter } = mkGate({ client: { user: null }, isLoggedIn: false });
    const res = gate.startTrial({ now: T0 });
    expect(res.success).toBe(false);
    expect(res.reason).toBe("email_verification_required");
    expect(res.needsVerification).toBe(true);
    expect(res.started).toBe(false);
    // The ledger must be untouched: a refusal must not arm anything.
    expect(counter.getPromoTrialUntil()).toBe(null);
  });

  it("refuses a signed-in account whose email is still unconfirmed", () => {
    const { gate, counter } = mkGate({
      client: { user: { id: "u1", email: "a@b.com", email_confirmed_at: null } },
      isLoggedIn: true,
    });
    const res = gate.startTrial({ now: T0 });
    expect(res.success).toBe(false);
    expect(res.reason).toBe("email_verification_required");
    expect(counter.getPromoTrialUntil()).toBe(null);
  });

  it("grants the 14-day trial once the email is verified", () => {
    const { gate, counter } = mkGate({
      client: {
        user: {
          id: "u2",
          email: "v@b.com",
          email_confirmed_at: "2026-11-08T00:00:00Z",
        },
      },
      isLoggedIn: true,
    });
    const res = gate.startTrial({ now: T0 });
    expect(res.success).toBe(true);
    expect(res.started).toBe(true);
    expect(res.days).toBe(14);
    expect(counter.getPromoTrialUntil()).toBe(T0 + 14 * DAY);
  });

  it("prefers an explicit isEmailVerified() capability when the host offers one", () => {
    const { gate } = mkGate({ isEmailVerified: () => true });
    const res = gate.startTrial({ now: T0 });
    expect(res.success).toBe(true);
    expect(res.started).toBe(true);
  });

  it("keeps legacy behaviour for a thin account stub (no identity info)", () => {
    // Only getTier() — the shape used by existing trial contract tests and any
    // future headless host. We cannot resolve identity, so we do not invent a
    // refusal and break unrelated suites.
    const { gate } = mkGate({});
    const res = gate.startTrial({ now: T0 });
    expect(res.success).toBe(true);
    expect(res.started).toBe(true);
  });

  it("never downgrades a paying customer, and never throws on a broken account", () => {
    const proGate = mkGate({ client: { user: null }, isLoggedIn: false }, "pro").gate;
    const pro = proGate.startTrial({ now: T0 });
    expect(pro.success).toBe(true);
    expect(pro.alreadyPro).toBe(true);

    // A host whose account object explodes must refuse, not throw and not grant.
    const broken = mkGate({
      get client() {
        throw new Error("boom");
      },
    }).gate;
    const res = broken.startTrial({ now: T0 });
    expect(res.success).toBe(false);
    expect(res.reason).toBe("email_verification_required");
  });
});
