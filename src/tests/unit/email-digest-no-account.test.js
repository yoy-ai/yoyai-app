// Email Digest — no connected account must not look like "checked, mailbox empty"
// Launch-backlog row 195. RED before the fix, GREEN after.
//
// Contract under test:
//   - With NO connected email account, the digest must NOT push a briefing to chat.
//   - generate() still resolves (callers keep their shape) but reports `skipped`
//     with an honest reason instead of a briefing that reads as "mailbox checked".
//   - With an account connected, behaviour is unchanged (still emits the briefing).
//   - WITHOUT a working account source the account is NOT confirmed, so the digest is
//     skipped too (it must never claim "no new emails" it did not verify).

const os = require("os");
const path = require("path");
const fs = require("fs");

const MOD = "../../email/digest-engine";

function mkEngine(DigestEngine, overrides) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-noacct-"));
  const cfgFile = path.join(dataDir, "config.json");
  fs.writeFileSync(cfgFile, "{}");
  const loadConfig = () => JSON.parse(fs.readFileSync(cfgFile));
  const saveConfig = (c) => fs.writeFileSync(cfgFile, JSON.stringify(c));
  const mk = (o) => {
    const e = new DigestEngine({ loadConfig, saveConfig, ...o });
    e._firedStorePath = path.join(dataDir, "fired.json");
    return e;
  };
  const engine = mk(overrides);
  return {
    engine,
    mk,
    cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }),
  };
}

const emptyIntel = {
  async getSmartSummary() {
    return { success: true, counts: {}, emails: [] };
  },
};
const oneMailIntel = {
  async getSmartSummary() {
    return {
      success: true,
      counts: { business: 1 },
      emails: [
        { from: "b@biz.com", subject: "Quote please", date: new Date(), classification: { category: "business" } },
      ],
    };
  },
};
const capture = (engine) => {
  const state = { pushed: null, results: [] };
  engine.onDigest((txt) => {
    state.pushed = txt;
  });
  state.fire = async () => {
    const r = await engine.fire();
    state.results.push(r);
    return r;
  };
  return state;
};

describe("Email digest — no connected account (row 195)", () => {
  let DigestEngine;
  let ctx;

  beforeEach(() => {
    vi.resetModules();
    ({ DigestEngine } = require(MOD));
  });

  afterEach(() => {
    if (ctx) {
      ctx.engine.stop();
      ctx.cleanup();
      ctx = null;
    }
  });

  // ── the fix: no connected account ⇒ no chat push, honest "skipped" result ──

  test("no connected account + empty archive: no chat push, result says skipped / no-account", async () => {
    ctx = mkEngine(DigestEngine, { emailIntelligence: emptyIntel, listAccounts: () => [] });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).toBeNull(); // nothing must reach chat
    expect(r.success).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe("no-account");
    expect(r.count).toBe(0);
    expect(r.briefing).toBeUndefined();
  });

  test("no connected account: generate() does not even read the archive", async () => {
    let calls = 0;
    ctx = mkEngine(DigestEngine, {
      listAccounts: () => [],
      emailIntelligence: {
        async getSmartSummary() {
          calls++;
          return { success: true, counts: {}, emails: [] };
        },
      },
    });

    await ctx.engine.fire();

    expect(calls).toBe(0);
  });

  test("all accounts disabled counts as not connected", async () => {
    ctx = mkEngine(DigestEngine, {
      emailIntelligence: emptyIntel,
      listAccounts: () => [{ id: "a1", email: "x@y.com", enabled: false }],
    });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).toBeNull();
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe("no-account");
  });

  test("a stale archive must not be reported as a digest when no account is connected", async () => {
    // Emails left in the local archive from an account the user has since removed.
    ctx = mkEngine(DigestEngine, { emailIntelligence: oneMailIntel, listAccounts: () => [] });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).toBeNull();
    expect(r.skipped).toBe(true);
  });

  test("repeated fires while no account is connected never push (not just the first)", async () => {
    ctx = mkEngine(DigestEngine, { emailIntelligence: emptyIntel, listAccounts: () => [] });
    const s = capture(ctx.engine);

    for (let i = 0; i < 3; i++) await s.fire();

    expect(s.pushed).toBeNull();
    expect(s.results.every((r) => r.skipped === true && r.reason === "no-account")).toBe(true);
  });

  test("connecting an account afterwards resumes normal digests", async () => {
    let accounts = [];
    ctx = mkEngine(DigestEngine, { emailIntelligence: oneMailIntel, listAccounts: () => accounts });
    const s = capture(ctx.engine);

    const before = await s.fire();

    expect(before.skipped).toBe(true);
    expect(s.pushed).toBeNull(); // first fire: nothing reached chat

    accounts = [{ id: "boss@liteco.com.au", email: "boss@liteco.com.au", enabled: true }];
    const after = await s.fire();

    expect(after.success).toBe(true);
    expect(after.skipped).toBeUndefined();
    expect(after.count).toBe(1);
    expect(s.pushed).toContain("b@biz.com"); // resumed: the real briefing reaches chat
  });

  test("WITHOUT an account source the digest is skipped (account not confirmed)", async () => {
    ctx = mkEngine(DigestEngine, { emailIntelligence: emptyIntel });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).toBeNull();
    expect(r.success).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe("no-account");
  });

  test("a throwing account source is skipped and the digest never crashes", async () => {
    ctx = mkEngine(DigestEngine, {
      emailIntelligence: oneMailIntel,
      listAccounts: () => {
        throw new Error("EmailAccountManager not initialised");
      },
    });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).toBeNull();
    expect(r.success).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe("no-account");
  });

  test("a non-array account list is skipped", async () => {
    ctx = mkEngine(DigestEngine, {
      emailIntelligence: oneMailIntel,
      listAccounts: () => "not-a-list",
    });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).toBeNull();
    expect(r.success).toBe(true);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe("no-account");
  });

  // ── controls: an account that IS connected behaves exactly as before ──

  test("CONTROL — account connected + empty archive: still pushes the (true) empty briefing", async () => {
    ctx = mkEngine(DigestEngine, {
      emailIntelligence: emptyIntel,
      listAccounts: () => [{ id: "a1", email: "boss@liteco.com.au", enabled: true }],
    });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).not.toBeNull();
    expect(s.pushed).toContain("冇新郵件");
    expect(r.success).toBe(true);
    expect(r.count).toBe(0);
    expect(r.skipped).toBeUndefined();
  });

  test("CONTROL — account connected + mail present: unchanged briefing", async () => {
    ctx = mkEngine(DigestEngine, {
      emailIntelligence: oneMailIntel,
      listAccounts: () => [{ id: "a1", email: "boss@liteco.com.au", enabled: true }],
    });
    const s = capture(ctx.engine);

    const r = await s.fire();

    expect(s.pushed).not.toBeNull();
    expect(s.pushed).toContain("b@biz.com");
    expect(r.count).toBe(1);
    expect(r.skipped).toBeUndefined();
  });
});
