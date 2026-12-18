import { describe, it, expect, afterEach } from "vitest";

const { AccountManager } = require("../../account/account-manager.js");

/**
 * W161 — HQ fleet is always Pro (Boss directive 2026-10-31).
 *
 * HQ agents (Alex/Brian/Fay/Eric/Grace/Hugo/David/Charles) run without a
 * Supabase login, so getTier() previously returned "free" for the whole
 * fleet — the Deep Task quota then metered HQ deep work against FREE tier
 * limits. Fix: getTier() returns "pro" when YOY_BUILD_CONFIG is set (env
 * present only in HQ builds via package.json start:* scripts). Standard
 * product (env absent) must stay byte-identical to legacy behaviour.
 */

/** Call getTier() against a stub `this` — no constructor, no electron, no network. */
const callGetTier = (state = {}) =>
  AccountManager.prototype.getTier.call({
    isLoggedIn: false,
    subscription: null,
    profile: null,
    ...state,
  });

const HQ_ENV = "yoy-brian.config.json";
let savedEnv;

describe("W161 — HQ fleet is always Pro", () => {
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.YOY_BUILD_CONFIG;
    else process.env.YOY_BUILD_CONFIG = savedEnv;
    savedEnv = undefined;
  });

  it("HQ build env → pro even when not logged in (the bug being fixed)", () => {
    savedEnv = process.env.YOY_BUILD_CONFIG;
    process.env.YOY_BUILD_CONFIG = HQ_ENV;
    expect(callGetTier({ isLoggedIn: false })).toBe("pro");
  });

  it("HQ build env → pro wins over an explicit free subscription", () => {
    savedEnv = process.env.YOY_BUILD_CONFIG;
    process.env.YOY_BUILD_CONFIG = HQ_ENV;
    expect(callGetTier({ isLoggedIn: true, subscription: { tier: "free" } })).toBe("pro");
  });

  it("env absent + not logged in → free (legacy, byte-identical)", () => {
    delete process.env.YOY_BUILD_CONFIG;
    expect(callGetTier({ isLoggedIn: false })).toBe("free");
  });

  it("env absent + free subscription → free (legacy)", () => {
    delete process.env.YOY_BUILD_CONFIG;
    expect(callGetTier({ isLoggedIn: true, subscription: { tier: "free" } })).toBe("free");
  });

  it("env absent + pro subscription → pro (legacy)", () => {
    delete process.env.YOY_BUILD_CONFIG;
    expect(callGetTier({ isLoggedIn: true, subscription: { tier: "pro" } })).toBe("pro");
  });

  it("env absent + beta → pro (legacy beta-treated-as-pro)", () => {
    delete process.env.YOY_BUILD_CONFIG;
    expect(callGetTier({ isLoggedIn: true, subscription: { tier: "beta" } })).toBe("pro");
  });
});
