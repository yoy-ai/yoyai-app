// a1-consent-write-requires-session.test.js
//
// ROW: A1 account:display-name-length-bound → sub-row `acc-signup-consent-write-requires-session`
// WHY (Charles, 2026-11-23 23:20, code read on origin/main 10321ed8b):
//   #4514 parks the consent in user_metadata at signup and flushes it ONLY inside
//   bootstrapProfileIfMissing() (account-manager.js:454), which on this tip is called from
//   exactly ONE place — the social/OAuth path at :437. signIn() (:254) and verifyMagicLink()
//   (:320) call _syncAfterAuth() only. So the email-confirm → verify → password sign-in path
//   still never writes gdpr_consent. That is the exact path the row was about.
//
//   Second gap, same row: with no session the whole beta upsert (:600+) is skipped, so
//   tier=beta / is_beta / phone / city / state / country are lost too. Consent was only the
//   symptom that got noticed.
//
//   Calling bootstrapProfileIfMissing() from _syncAfterAuth() is NOT the fix: it upserts
//   tier:"free" (:476) and would DOWNGRADE a beta row. Pinned below as a guard so nobody
//   "fixes" it that way.
//
// HARNESS HONESTY: these pins drive the REAL AccountManager class and the REAL signUpBeta /
// signIn / verifyMagicLink / bootstrapProfileIfMissing bodies. Only the network boundary
// (this.client) is stubbed — the alternative is a live Supabase round-trip plus waiting for a
// confirmation email, which is not a unit test. Every value asserted is read back off the
// object the production code produced, not inferred from the source text.

import { describe, it, expect, beforeEach } from "vitest";

const { AccountManager } = require("../../account/account-manager.js");

// ── the unique beta facts a no-session signup is currently throwing away ─────
const BETA_PROFILE = Object.freeze({
  firstName: "Ace",
  lastName: "Tester",
  phone: "+61400000000",
  city: "Sydney",
  state: "NSW",
  country: "AU",
  referralSource: "unit-test",
  emailConsent: true,
  gdprConsent: true,
});

// ── stub client: a Supabase that answered a signup with NO session ───────────
// (email-confirm mode: the row is created, /auth/v1/signup returns a user and a
//  null access_token. account-manager reads `this.client.accessToken` to branch.)
function makeNoSessionClient({ userMetadata = {} } = {}) {
  const upserts = [];
  const client = {
    accessToken: null,
    user: {
      id: "uuid-beta-1",
      email: "ace@example.test",
      user_metadata: { full_name: "Ace Tester", ...userMetadata },
    },
    signUp: async (emailArg, pwArg, nameArg, metaArg) => {
      client._sentMetadata = metaArg;
      // Supabase persists options.user_metadata onto the created user row at signup time;
      // after email confirmation the sign-in reads it back off client.user. Model that,
      // otherwise the flush under test can never see what signup parked.
      if (metaArg && typeof metaArg === "object") {
        Object.assign(client.user.user_metadata, metaArg);
      }
      return { user: client.user, session: null };
    },
    signIn: async () => ({ user: client.user, session: null }),
    verifyOtp: async () => ({ ok: true, email: client.user.email }),
    upsert: async (table, row) => {
      upserts.push({ table, row: { ...row } });
      return { ok: true };
    },
    updateUserProfile: async () => ({ ok: true }),
    signOut: async () => ({ ok: true }),
    getUser: async () => client.user,
    _upserts: upserts,
  };
  return client;
}

function makeManager(client) {
  const am = new AccountManager("/tmp/a1-consent-harness");
  am.client = client; // network boundary only — every method under test is the real one
  // keep _syncAfterAuth from reaching the network for profile/subscription reads
  am.loadProfile = async () => {
    am.profile = null;
  };
  am.loadSubscription = async () => {
    am.subscription = null;
  };
  am.loadFoundingMember = async () => {
    am.foundingMember = null;
  };
  am.prefillPersonalityFromProfile = async () => {};
  am.checkActivationGate = async () => ({ required: false });
  am.saveSession = () => {};
  return am;
}

// A beta member is marked by is_beta, NOT by tier: the live user_profiles tier_check rejects "beta" (measured
// 2026-12-08), so the flush must never write it. The paid tier stays whatever the row already has.
const betaRow = (client) => client._upserts.find((u) => u.table === "user_profiles" && u.row?.is_beta === true);

// tiny field assert with the staged upserts attached to the failure message
function assertField(obj, key, expected) {
  expect(
    obj[key],
    `parked meta.${key} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(obj[key])}. full meta=${JSON.stringify(obj)}`,
  ).toBe(expected);
}

describe("A1 signup consent write requires a session", () => {
  let client;
  let am;

  beforeEach(() => {
    client = makeNoSessionClient();
    am = makeManager(client);
  });

  // ── ASSERTION 1 (failing-first) ────────────────────────────────────────────
  // A signup that produced no session is NOT a completed signup. It must say so
  // with an explicit code the renderer can branch on, never a bare success:true.
  it("no-session signUpBeta returns an explicit EMAIL_CONFIRM_REQUIRED code, not a bare success", async () => {
    const result = await am.signUpBeta("ace@example.test", "pw-Str0ng!", BETA_PROFILE);

    // measured read-back of the real return value:
    expect(result.success, `signUpBeta returned ${JSON.stringify(result)}`).toBe(false); // no session — NOT a completed signup
    expect(
      result.code,
      `signUpBeta returned code=${JSON.stringify(result.code)} — must be EMAIL_CONFIRM_REQUIRED when accessToken is empty`,
    ).toBe("EMAIL_CONFIRM_REQUIRED");
    expect(result.needsEmailConfirm).toBe(true);
  });

  // ── ASSERTION 2 (failing-first) ────────────────────────────────────────────
  // A free-tier row for a beta signup is data loss. The beta facts must survive the
  // no-session branch: either written now, or carried in user_metadata for the
  // post-verify flush — but NOT dropped.
  it("no-session signUpBeta does not lose the beta tier and profile fields", async () => {
    await am.signUpBeta("ace@example.test", "pw-Str0ng!", BETA_PROFILE);

    // measured: the whole beta profile must be PARKED in user_metadata at signup time —
    // that is the only thing email-confirm mode lets us write.
    const meta = client._sentMetadata || {};
    expect(meta.is_beta_signup, `signUp was not offered the parked beta profile: meta=${JSON.stringify(meta)}`).toBe(
      true,
    );
    expect(meta.first_name).toBe("Ace");
    expect(meta.last_name).toBe("Tester");
    expect(meta.phone).toBe("+61400000000");
    assertField(meta, "city", "Sydney");
    assertField(meta, "state", "NSW");
    assertField(meta, "country", "AU");
    expect(meta.beta_referral_source).toBe("unit-test");
    expect(meta.gdpr_consent).toBe(true);
    expect(meta.gdpr_consent_at).toBeTruthy();

    // measured: on the FIRST session after confirm (the signIn path), the parked row must be
    // REPLAYED as a full beta upsert — is_beta:true and the profile facts, never a free-tier bootstrap.
    client.accessToken = "session-token-after-confirm";
    am.profile = null;
    await am.signIn("ace@example.test", "pw-Str0ng!");
    const replayed = betaRow(client);
    expect(
      replayed,
      `first-session flush staged no beta row. staged upserts=${JSON.stringify(client._upserts.map((u) => ({ table: u.table, keys: Object.keys(u.row || {}) })))}`,
    ).toBeTruthy();
    const r = replayed.row;
    expect(r.is_beta).toBe(true);
    expect(r.city).toBe("Sydney");
    expect(r.phone).toBe("+61400000000");
    expect(r.country).toBe("AU");
    expect(r.gdpr_consent).toBe(true);
    expect(r.gdpr_consent_at).toBeTruthy();
    expect(r.display_name).toBe("Ace Tester");

    // GUARD inside assertion 2 (measured 2026-12-08: live tier_check rejects "beta", and getTier() maps
    // "beta" to pro): the replay must write NO tier at all — neither "beta" (rejected by the DB) nor
    // "free" (a downgrade of a paying member). is_beta is the marker.
    expect(
      "tier" in r,
      `the flush wrote tier=${JSON.stringify(r.tier)} — the replay must leave the tier column alone`,
    ).toBe(false);
    expect(r.beta_joined_at).toBeTruthy();
    expect(r.activation_status).toBe("active");
  });

  // ── ASSERTION 3 (failing-first) ────────────────────────────────────────────
  // The flush must happen on the path the row was about: email-confirm → verify →
  // password sign-in. Today signIn() and verifyMagicLink() reach _syncAfterAuth()
  // which does NOT flush, so the consent parked in user_metadata is never persisted.
  it("signIn() flushes the consent parked in user_metadata", async () => {
    const c = makeNoSessionClient({
      userMetadata: { gdpr_consent: true, gdpr_consent_at: "2026-11-23T12:00:00.000Z", email_consent: true },
    });
    const m = makeManager(c);
    c.accessToken = "session-token-after-confirm";
    m.profile = null;

    await m.signIn("ace@example.test", "pw-Str0ng!");

    const write = c._upserts.find((u) => u.table === "user_profiles" && u.row?.gdpr_consent === true);
    expect(
      write,
      `signIn() staged no gdpr_consent write. staged upserts=${JSON.stringify(c._upserts.map((u) => ({ table: u.table, keys: Object.keys(u.row || {}) })))}`,
    ).toBeTruthy();
    expect(write.row.gdpr_consent_at).toBe("2026-11-23T12:00:00.000Z");
  });

  it("verifyMagicLink() flushes the consent parked in user_metadata", async () => {
    const c = makeNoSessionClient({
      userMetadata: { gdpr_consent: true, gdpr_consent_at: "2026-11-23T12:00:00.000Z" },
    });
    const m = makeManager(c);
    c.accessToken = "session-token-after-verify";
    m.profile = null;

    await m.verifyMagicLink("ace@example.test", "123456");

    const write = c._upserts.find((u) => u.table === "user_profiles" && u.row?.gdpr_consent === true);
    expect(
      write,
      `verifyMagicLink() staged no gdpr_consent write. staged upserts=${JSON.stringify(c._upserts.map((u) => ({ table: u.table, keys: Object.keys(u.row || {}) })))}`,
    ).toBeTruthy();
  });

  // ── GUARD (passes today — must keep passing) ───────────────────────────────
  // bootstrapProfileIfMissing() is NOT a legal fix for the above: it unconditionally
  // upserts tier:"free", which would silently downgrade a real beta member.
  it("GUARD: bootstrapProfileIfMissing() must not be adopted as the flush path (it hardcodes tier:free)", async () => {
    const c = makeNoSessionClient({ userMetadata: { gdpr_consent: true } });
    const m = makeManager(c);
    m.profile = null;

    await m.bootstrapProfileIfMissing();

    const write = c._upserts.find((u) => u.table === "user_profiles");
    expect(write, "bootstrapProfileIfMissing staged no write — the guard's premise changed, re-read it").toBeTruthy();
    // Recorded as measured fact, not an aspiration: this is why the fix must NOT reuse it.
    expect(write.row.tier).toBe("free");
  });
});
