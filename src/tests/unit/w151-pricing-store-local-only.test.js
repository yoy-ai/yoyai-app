/**
 * W151 — "local-only" finally means local-only (Launch Bible §7 / §9.6)
 * =====================================================================
 * Bible §9.6: the referral layer must stay INDEPENDENT of subscription, and
 * §7's mirror is a mirror — never a dependency. pricing-store.js honoured that
 * everywhere except its own front door:
 *
 *     this.url        = (opts.url || env[URL_ENV] || DEFAULT_SUPABASE_URL)…
 *     this.serviceKey = (opts.serviceKey || env[SERVICE_KEY_ENV] || "")
 *
 * `||` cannot tell "not provided" from "provided as empty". So
 * `explicitlyOff()` — the one spelling every
 * test and every offline path uses to say "do not touch the cloud" — silently
 * reached for whatever YOY_SUPABASE_* the running machine had and built a REAL
 * SupabaseClient. Two things were broken by that:
 *
 *   1. CORRECTNESS — local-only was unreachable on purpose. An air-gapped box,
 *      an offline path, or a test that must not touch prod credentials all got
 *      cloud writes the moment an operator had a .env. A mode you cannot select
 *      is not a mode.
 *   2. HONESTY OF THE SUITE — the contract flipped with the environment: green
 *      on a clean CI box, red on a developer with credentials (this is exactly
 *      how W132/A and W142/C went red on a real machine while passing on CI).
 *      A rule that depends on whose laptop ran it is not a rule.
 *
 * W132/A and W142/C were both failing for this single reason; the fix is here,
 * and this file makes the ambiguity impossible to reintroduce.
 *
 * Rule pinned below: EXPLICIT argument > ambient env > documented default, and
 * only `undefined`/`null` mean "absent".
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";

const { PricingStore } = require("../../account/pricing-store.js");

const URL_ENV = "YOY_SUPABASE_URL";
const KEY_ENV = "YOY_SUPABASE_SERVICE_KEY";
const DEFAULT_URL = "https://yinasmcktrvvwlehbhzv.supabase.co";
const ENV_URL = "https://env-only.supabase.co";
const ENV_KEY = "env-service-role-key";

let saved = {};

function setEnv(url, key) {
  if (url === undefined) delete process.env[URL_ENV];
  else process.env[URL_ENV] = url;
  if (key === undefined) delete process.env[KEY_ENV];
  else process.env[KEY_ENV] = key;
}

// Single owner for "this machine HAS working credentials" — the precondition that
// made the old `||` fallback leak in the first place. It used to be re-spelled at
// 8 call sites, so a copy that set only one of the two vars still read as a
// credentialed machine and the leak test passed for the wrong reason.
function withCredentials() {
  setEnv(ENV_URL, ENV_KEY);
}

// Single owner for the exact spelling that means "do not touch the cloud" — the
// input this whole file exists to pin. 4 hand-copies meant a drifted argument
// (e.g. `serviceKey: undefined`) could quietly turn a leak test into a fallback
// test while the suite stayed green.
function explicitlyOff() {
  return new PricingStore({ url: "", serviceKey: "" });
}

beforeEach(() => {
  saved = { url: process.env[URL_ENV], key: process.env[KEY_ENV] };
  setEnv(undefined, undefined);
});

afterEach(() => {
  setEnv(saved.url, saved.key);
});

/* ------------------------------------------------------------------ */
/* A. The bug itself — explicit "" must beat a fully-populated env      */
/* ------------------------------------------------------------------ */

describe("W151/A — an explicit empty string is a decision, not an absence", () => {
  it("stays local-only even when the machine HAS working credentials", () => {
    // This is the exact shape that used to leak: both values explicit and empty.
    withCredentials();
    const store = explicitlyOff();

    expect(store.isEnabled()).toBe(false);
    expect(store.getClient()).toBe(null);
    expect(store.getStatus().mode).toBe("local-only");
  });

  it("does not inherit the env URL when only the key is explicitly blank", () => {
    // The subtle half: a caller disabling cloud sync must not keep env's URL.
    withCredentials();
    const store = explicitlyOff();

    expect(store.url).toBe("");
    expect(store.serviceKey).toBe("");
    expect(store.getStatus().hasServiceKey).toBe(false);
  });

  it("treats a blank service key as local-only even with a valid URL", () => {
    withCredentials();
    const store = new PricingStore({ url: "https://given.supabase.co", serviceKey: "" });

    expect(store.isEnabled()).toBe(false);
    expect(store.getClient()).toBe(null);
  });

  it("treats a blank URL as local-only even with a service key", () => {
    // isEnabled() requires url.length > 0 — a key with nowhere to go is not a
    // mirror, and must never be reported as "cloud".
    withCredentials();
    const store = new PricingStore({ url: "", serviceKey: "svc-key" });

    expect(store.isEnabled()).toBe(false);
    expect(store.getStatus().mode).toBe("local-only");
  });

  it("still writes nothing and reports local_only (the W132/A contract)", async () => {
    withCredentials();
    const store = explicitlyOff();

    const res = await store.pushReviewHold({
      referrerCode: "A7X9KM",
      referredMachineId: "machine-xyz",
    });
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("local_only");
  });
});

/* ------------------------------------------------------------------ */
/* B. No regression — absent still falls back, exactly as documented    */
/* ------------------------------------------------------------------ */

describe("W151/B — absent arguments still fall back (the production path)", () => {
  it("uses the env credentials when nothing is passed", () => {
    // entitlement-gate._getPricingStore() passes { clock, machineId } only —
    // this is the shape that must keep working.
    withCredentials();
    const store = new PricingStore({ machineId: "m1" });

    expect(store.url).toBe(ENV_URL);
    expect(store.serviceKey).toBe(ENV_KEY);
    expect(store.isEnabled()).toBe(true);
  });

  it("treats explicit null/undefined as absent, not as a value", () => {
    withCredentials();
    const store = new PricingStore({ url: null, serviceKey: undefined });

    expect(store.url).toBe(ENV_URL);
    expect(store.serviceKey).toBe(ENV_KEY);
  });

  it("falls back to the documented default URL when no env URL exists", () => {
    setEnv(undefined, ENV_KEY);
    const store = new PricingStore({});

    expect(store.url).toBe(DEFAULT_URL);
    expect(store.serviceKey).toBe(ENV_KEY);
    expect(store.isEnabled()).toBe(true);
  });

  it("reports a credential TODO rather than failing when truly unconfigured", () => {
    setEnv(undefined, undefined);
    const store = new PricingStore({});

    expect(store.isEnabled()).toBe(false);
    expect(store.getStatus().mode).toBe("local-only");
    expect(store.getStatus().todo.join(" ")).toContain("TODO(creds)");
  });
});

/* ------------------------------------------------------------------ */
/* C. Precedence is total and ordered                                   */
/* ------------------------------------------------------------------ */

describe("W151/C — explicit > env > default, with no gaps", () => {
  it("prefers explicit values over env values", () => {
    withCredentials();
    const store = new PricingStore({
      url: "https://explicit.supabase.co",
      serviceKey: "explicit-key",
    });

    expect(store.url).toBe("https://explicit.supabase.co");
    expect(store.serviceKey).toBe("explicit-key");
  });

  it("strips trailing slashes from whichever URL won", () => {
    setEnv(undefined, ENV_KEY);
    const explicit = new PricingStore({ url: "https://explicit.supabase.co///" });
    expect(explicit.url).toBe("https://explicit.supabase.co");

    const fromEnv = new PricingStore({});
    expect(fromEnv.url).toBe(DEFAULT_URL);
  });

  it("never invents a client when a client was not injected and none is possible", () => {
    setEnv(undefined, undefined);
    const store = new PricingStore({});
    expect(store.getClient()).toBe(null);
    // Idempotent: repeated reads must not start building one.
    expect(store.getClient()).toBe(null);
  });
});
