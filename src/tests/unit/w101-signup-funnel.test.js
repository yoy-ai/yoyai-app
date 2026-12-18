import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const {
  SignupFunnel,
  normaliseEmail,
  isTrigger,
  TRIGGERS,
  TRIGGER_VALUES,
  MESSAGES,
  FILE_NAME,
  STATE_VERSION,
} = require("../../account/signup-funnel.js");

// A fixed 32-char id so assertions never depend on this machine.
const MACHINE_ID = "abc123def456abc123def456abc12345";
const T0 = 1792480000000;
const DAY = 24 * 60 * 60 * 1000;
// The one happy-path address: every "this should work" assertion speaks about
// it, so it is spelled once. Changing it must move all of them at once.
const BOSS_EMAIL = "boss@example.com";

let dir;

function makeFunnel(opts = {}) {
  return new SignupFunnel({
    dir,
    machineId: MACHINE_ID,
    now: () => opts.now ?? T0,
    ...opts,
  });
}

// ── Single owners for idioms this suite used to hand-copy ──────────────────
// Before: the funnel source was read by an identical 4-line readFileSync block
// at 2 sites, the quiet ladder was hand-rolled at 4, the "funnel + one call"
// setup was repeated at 9, and the "never silent" invariant was re-asserted as
// a bare copy.length check at 10 sites. Now one owner each.
const FUNNEL_SRC = "src/account/signup-funnel.js";
const readFunnelSource = () => fs.readFileSync(path.join(process.cwd(), FUNNEL_SRC), "utf8");
const withOffer = (f, trigger) => {
  f.evaluateOffer(trigger);
  return f;
};
const withBind = (f, opts) => {
  f.bindEmail(BOSS_EMAIL, opts);
  return f;
};
const expectCopy = (owner, label) => expect(owner.copy.length, label).toBeGreaterThan(0);

// Record n declines (the quiet ladder); returns the funnel for chaining.
function declineTimes(f, n) {
  for (let i = 0; i < n; i++) f.recordDecline();
  return f;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-signup-funnel-"));
});

afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

// ── Layer 1: anonymous first, zero input ───────────────────────────────────

describe("W101 §3 — Layer 1 exists before anyone types anything", () => {
  it("starts anonymous with no email and no prompt", () => {
    const f = makeFunnel();
    const s = f.getState();
    expect(s.layer).toBe(1);
    expect(s.email).toBeNull();
    expect(s.bound).toBe(false);
    expect(s.emailVerified).toBe(false);
    expect(s.machineId).toBe(MACHINE_ID);
  });

  it("is usable immediately — no signup required to use the app", () => {
    expect(makeFunnel().getState().usable).toBe(true);
  });

  it("anchors identity on the machine id, not on an email", () => {
    const f = makeFunnel();
    expect(f.getMachineId()).toBe(MACHINE_ID);
    expect(f.getState().machineId).toBe(MACHINE_ID);
  });
});

// ── Invariant 1: registration is NEVER a wall ──────────────────────────────

describe("W101 §9.2 — registration is an offer, never a wall", () => {
  it("shouldBlock() is false in every reachable state", () => {
    const f = makeFunnel();
    expect(f.shouldBlock()).toBe(false); // fresh

    f.evaluateOffer(TRIGGERS.DEEP_TASK_LIMIT);
    expect(f.shouldBlock()).toBe(false); // offered

    declineTimes(f, 5);
    expect(f.shouldBlock()).toBe(false); // quiet / declined repeatedly

    f.bindEmail(BOSS_EMAIL);
    expect(f.shouldBlock()).toBe(false); // bound, unverified

    f.markVerified();
    expect(f.shouldBlock()).toBe(false); // verified
  });

  it("declining never removes usability", () => {
    const f = makeFunnel();
    const r = f.recordDecline();
    expect(r.usable).toBe(true);
    expect(f.getState().usable).toBe(true);
  });

  it("a quiet user is still usable and still told where to sign up", () => {
    const f = declineTimes(makeFunnel(), 5);
    expect(f.isQuiet()).toBe(true);
    const o = f.evaluateOffer(TRIGGERS.MEMORY_SAVE);
    expect(o.offer).toBe(false);
    expect(o.reason).toBe("quiet");
    expectCopy(o);
    expect(o.cta).toBe("open-account"); // a route still exists
  });
});

// ── Invariant 2: anti-retrial survives a new email ─────────────────────────

describe("W101 §3 — machine id is the anti-abuse anchor", () => {
  it("binding an email never mutates the machine id", () => {
    const f = makeFunnel();
    const before = f.getMachineId();
    const r = f.bindEmail(BOSS_EMAIL);
    expect(r.machineId).toBe(before);
    expect(f.getMachineId()).toBe(before);
    expect(f.getState().machineId).toBe(before);
  });

  it("a NEW email on the same machine keeps the SAME machine id", () => {
    // The whole point: re-downloading with a fresh address must not mint a
    // new identity, or the 14-day clock would reset forever.
    const f = makeFunnel();
    f.bindEmail("first@example.com");
    const id1 = f.getMachineId();

    const f2 = makeFunnel(); // same dir = same machine
    f2.bindEmail("second@example.com");
    const id2 = f2.getMachineId();

    expect(id2).toBe(id1);
    expect(id1).toBe(MACHINE_ID);
  });

  it("writes no trial or pricing state — that belongs to the gate", () => {
    const f = withBind(makeFunnel());
    const raw = fs.readFileSync(path.join(dir, FILE_NAME), "utf8");
    const parsed = JSON.parse(raw);
    expect(Object.keys(parsed).sort()).toEqual(
      [
        "acceptCount",
        "declineCount",
        "email",
        "emailVerified",
        "firstBoundAt",
        "lastBoundAt",
        "lastDeclinedAt",
        "lastOfferedAt",
        "offersShown",
        "provider",
        "version",
      ].sort(),
    );
    // No password is ever stored — this flow is OAuth / magic link only.
    expect(raw.toLowerCase()).not.toContain("password");
    expect(raw).not.toContain("trial");
    expect(parsed.version).toBe(STATE_VERSION);
  });
});

// ── Layer 2: email binding, unverified still works ─────────────────────────

describe("W101 §3 — Layer 2 binding (unverified still works)", () => {
  it("binds a normalised email and moves to layer 2", () => {
    const f = makeFunnel();
    const r = f.bindEmail("  Boss@Example.COM  ");
    expect(r.ok).toBe(true);
    expect(r.layer).toBe(2);
    expect(r.bound).toBe(true);

    const s = f.getState();
    expect(s.layer).toBe(2);
    expect(s.email).toBe(BOSS_EMAIL); // trimmed + lowercased
  });

  it("an UNVERIFIED email is usable ('unbound', not 'invalid')", () => {
    const f = withBind(makeFunnel(), { verified: false });
    const s = f.getState();
    expect(s.bound).toBe(true);
    expect(s.emailVerified).toBe(false);
    expect(s.usable).toBe(true);
    expectCopy(s);
  });

  it("markVerified() promotes the account", () => {
    const f = withBind(makeFunnel(), { provider: "google" });
    const r = f.markVerified({ now: T0 });
    expect(r.ok).toBe(true);
    expect(r.layer).toBe(2);
    expect(f.getState().emailVerified).toBe(true);
  });

  it("markVerified() before binding fails loudly, never silently", () => {
    const r = makeFunnel().markVerified();
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("not-bound");
    expectCopy(r);
  });

  it("rejects junk email without throwing or escalating", () => {
    const f = makeFunnel();
    for (const bad of ["", "   ", "nope", "a@b", "@example.com", "a@@b.com", "a b@c.com", null, 42]) {
      const r = f.bindEmail(bad);
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("invalid_email");
      expectCopy(r);
    }
    expect(f.getState().layer).toBe(1); // unchanged
  });

  it("records the provider for the one-click methods", () => {
    const f = withBind(makeFunnel(), { provider: "apple", verified: true });
    expect(f.getState().provider).toBe("apple");
  });

  it("offers exactly Google / Apple / magic link — nothing more", () => {
    const o = makeFunnel().evaluateOffer(TRIGGERS.MEMORY_SAVE);
    expect(o.methods).toEqual(["google", "apple", "magic-link"]);
  });

  it("asks for the account only — layer 2 feature list is explicit", () => {
    const keys = makeFunnel()
      .getLayer2Features()
      .map((x) => x.key);
    expect(keys).toEqual(["memory-permanent", "cross-device", "pro-trial", "follow-up"]);
  });
});

// ── Persistence: click the link, close, come back 3 days later ─────────────

describe("W101 — the offer survives a restart (lazy registration)", () => {
  it("persists the bound email across instances", () => {
    makeFunnel().bindEmail(BOSS_EMAIL, { verified: true });

    const revived = makeFunnel();
    const s = revived.getState();
    expect(s.layer).toBe(2);
    expect(s.email).toBe(BOSS_EMAIL);
    expect(s.emailVerified).toBe(true);
  });

  it("persists the cooldown so a restart does not restart the nagging", () => {
    const f = withOffer(makeFunnel(), TRIGGERS.MEMORY_SAVE);

    const revived = makeFunnel();
    const o = revived.evaluateOffer(TRIGGERS.MEMORY_SAVE);
    expect(o.offer).toBe(false);
    expect(o.reason).toBe("cooldown");
  });

  it("recovers from a corrupt state file instead of crashing", () => {
    fs.writeFileSync(path.join(dir, FILE_NAME), "{not json", "utf8");
    const f = makeFunnel();
    expect(f.getState().layer).toBe(1);
    expect(f.shouldBlock()).toBe(false);
  });
});

// ── Offer timing: only natural, user-initiated moments ─────────────────────

describe("W101 §3 — offer only at natural moments, never re-nag", () => {
  it("exposes exactly the four Bible moments", () => {
    expect(TRIGGER_VALUES).toEqual(["memory-save", "second-device", "deep-task-limit", "pro-trial"]);
  });

  it("rejects an invented trigger and still speaks", () => {
    const o = makeFunnel().evaluateOffer("carrier-pigeon");
    expect(o.offer).toBe(false);
    expect(o.reason).toBe("unknown-trigger");
    expectCopy(o);
  });

  it("offers at a real moment", () => {
    const o = makeFunnel().evaluateOffer(TRIGGERS.DEEP_TASK_LIMIT);
    expect(o.offer).toBe(true);
    expect(o.reason).toBe("natural-moment");
    expect(o.cta).toBe("sign-up");
  });

  it("cools down per trigger, not globally", () => {
    const f = makeFunnel();
    expect(f.evaluateOffer(TRIGGERS.MEMORY_SAVE).offer).toBe(true);
    expect(f.evaluateOffer(TRIGGERS.MEMORY_SAVE).offer).toBe(false);

    // A different natural moment is still allowed — it is a different reason.
    expect(f.evaluateOffer(TRIGGERS.SECOND_DEVICE).offer).toBe(true);
  });

  it("re-offers once the cooldown lapses", () => {
    let now = T0;
    const f = makeFunnel({ now: () => now }); // mutable clock, same wiring
    expect(f.evaluateOffer(TRIGGERS.MEMORY_SAVE).offer).toBe(true);
    now = T0 + DAY + 1;
    expect(f.evaluateOffer(TRIGGERS.MEMORY_SAVE).offer).toBe(true);
  });

  it("stops pitching after the decline cap (respect, not a wall)", () => {
    const f = declineTimes(makeFunnel(), 3);
    expect(f.isQuiet()).toBe(true);
    const o = f.evaluateOffer(TRIGGERS.SECOND_DEVICE);
    expect(o.offer).toBe(false);
    expect(o.reason).toBe("quiet");
  });

  it("never offers signup to someone already verified", () => {
    const f = withBind(makeFunnel(), { verified: true });
    const o = f.evaluateOffer(TRIGGERS.PRO_TRIAL);
    expect(o.offer).toBe(false);
    expect(o.reason).toBe("already-verified");
  });

  it("asks for verification (not signup) when bound-but-unverified", () => {
    const f = withBind(makeFunnel());
    const o = f.evaluateOffer(TRIGGERS.PRO_TRIAL);
    expect(o.offer).toBe(false);
    expect(o.reason).toBe("needs-verification");
    expect(o.cta).toBe("verify-email");
  });
});

// ── Invariant 4: never silent, on every single path ────────────────────────

describe("W101 §9.1 — never silent", () => {
  it("every evaluateOffer path returns a non-empty human sentence", () => {
    // One line per reachable state — the owners above do the building.
    const states = [
      () => makeFunnel(),
      () => withOffer(makeFunnel(), TRIGGERS.MEMORY_SAVE),
      () => declineTimes(makeFunnel(), 3),
      () => withBind(makeFunnel()),
      () => withBind(makeFunnel(), { verified: true }),
    ];

    const triggers = [...TRIGGER_VALUES, "nonsense", undefined, null];

    states.forEach((build, i) => {
      triggers.forEach((t) => {
        const f = build();
        const o = f.evaluateOffer(t);
        expect(typeof o.copy, `state ${i} trigger ${t}`).toBe("string");
        expectCopy(o, `state ${i} trigger ${t}`);
      });
    });
  });

  it("every message template is a real sentence", () => {
    for (const [k, v] of Object.entries(MESSAGES)) {
      if (typeof v === "string") expect(v.length, k).toBeGreaterThan(0);
      else for (const [t, s] of Object.entries(v)) expect(s.length, `${k}.${t}`).toBeGreaterThan(0);
    }
  });

  it("getState() always carries copy", () => {
    const fresh = makeFunnel();
    expectCopy(fresh.getState());
    fresh.bindEmail(BOSS_EMAIL);
    expectCopy(fresh.getState());
    fresh.markVerified();
    expectCopy(fresh.getState());
  });
});

// ── Invariant 5: fail-soft ─────────────────────────────────────────────────

describe("W101 — fail-soft under a read-only profile", () => {
  it.skipIf(process.platform === "win32")(
    // TODO(windows-variant): environment-dependent fixture (fs timing, tray, perms, app inventory, npm output) — needs Windows variant
    "never throws when the state cannot be persisted",
    () => {
      const f = makeFunnel({ dir: "/dev/null/nope" }); // unwritable on purpose
      expect(() => f.evaluateOffer(TRIGGERS.MEMORY_SAVE)).not.toThrow();
      expect(() => f.recordDecline()).not.toThrow();
      expect(() => f.bindEmail(BOSS_EMAIL)).not.toThrow();
      // Still usable, still layer-2 in memory, just flagged as memory-only.
      const r = f.bindEmail(BOSS_EMAIL);
      expect(r.ok).toBe(true);
      expect(r.reason).toBe("bound-memory-only");
      expectCopy(r);
    },
  );
});

// ── Helpers + source contract ─────────────────────────────────────────────

describe("W101 — helpers and source contract", () => {
  it("normaliseEmail trims and lowercases", () => {
    expect(normaliseEmail("  A@B.CO  ")).toBe("a@b.co");
  });

  it("normaliseEmail rejects malformed input", () => {
    for (const bad of ["", "a", "a@", "@b.co", "a@b", "a b@c.co", "a@@b.co", null, 7]) {
      expect(normaliseEmail(bad)).toBeNull();
    }
  });

  it("isTrigger guards the vocabulary", () => {
    expect(isTrigger(TRIGGERS.MEMORY_SAVE)).toBe(true);
    expect(isTrigger("signup")).toBe(false);
    expect(isTrigger(null)).toBe(false);
  });

  it("contains no price literals — pricing lives in plan-catalog (Bible §2)", () => {
    const src = readFunnelSource();
    expect(src).not.toMatch(/\$\s?\d/);
    expect(src).not.toMatch(/\b7\.90\b|\b29\.00\b|\b290\b/);
    expect(src).not.toContain("price_1");
  });

  it("does not import billing or pricing modules — layer separation (§9.6)", () => {
    const src = readFunnelSource();
    // The doc comment NAMES those modules to promise it will not touch them,
    // so assert on real requires rather than on prose.
    const requires = [...src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
    for (const forbidden of [
      "plan-catalog",
      "billing-manager",
      "referral-manager",
      "referral-payout",
      "entitlement-gate",
      "pricing-store",
      "stripe-manager",
    ]) {
      expect(
        requires.some((r) => r.includes(forbidden)),
        `must not require ${forbidden}`,
      ).toBe(false);
    }
    // Only identity + infra may be pulled in.
    // [AME 2026-11] ../runtime/util/atomic-write.js joined the list: the funnel now
    // persists its dismissal counter through the shared atomic writer instead of a
    // bare fs.writeFileSync (torn file on crash → funnel state lost). It is infra,
    // not billing/pricing, so the layer contract above is untouched.
    // [r185 2026-11-13] "electron" and "os" left the inventory with the drifted
    // dir-ladder: the funnel no longer opens Electron or reads the home dir itself,
    // it delegates to the account-wide owner. Asserting the shrunken list is
    // therefore stronger — reintroducing a local ladder would re-add both requires
    // and fail here.
    expect(requires.sort()).toEqual(
      ["./machine-identity.js", "../runtime/logger.js", "../runtime/util/atomic-write.js", "fs", "path"].sort(),
    );
    // …and pin that the delegation target is real (no local ladder grows back).
    expect(src).toContain("resolveAppDataDir(");
    expect(src).not.toMatch(/process\.platform\s*===\s*["']win32["']/);
  });
});
