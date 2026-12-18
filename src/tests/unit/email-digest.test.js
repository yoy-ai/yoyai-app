// Email Digest Engine (Wave 1) — unit tests
// Covers: defaults, persistence, briefing shaping, mute/VIP, degrade, arm/disarm

const os = require("os");
const path = require("path");
const fs = require("fs");

describe("Email Digest Engine (Wave 1)", () => {
  let engine;
  let dataDir;
  let cfgFile;
  const loadConfig = () => JSON.parse(fs.readFileSync(cfgFile));
  const saveConfig = (c) => fs.writeFileSync(cfgFile, JSON.stringify(c));

  const mockIntel = {
    async getSmartSummary() {
      return {
        success: true,
        counts: { urgent: 1, action: 1, business: 1, newsletter: 1 },
        emails: [
          { from: "a@urgent.com", subject: "URGENT thing", date: new Date(), classification: { category: "urgent" } },
          { from: "b@biz.com", subject: "Quote please", date: new Date(), classification: { category: "business" } },
          { from: "promo@shop.com", subject: "SALE", date: new Date(), classification: { category: "newsletter" } },
        ],
      };
    },
  };

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-test-"));
    cfgFile = path.join(dataDir, "config.json");
    fs.writeFileSync(cfgFile, "{}");
    const { DigestEngine } = require("../../email/digest-engine");
    engine = new DigestEngine({
      emailIntelligence: mockIntel,
      loadConfig,
      saveConfig,
      // Same wiring as prod (src/ipc/email-handlers.js): one connected account, so these
      // tests exercise the digest itself and not the no-account gate (row 195).
      listAccounts: () => [{ id: "a1", email: "boss@liteco.com.au", enabled: true }],
    });
  });

  afterEach(() => {
    engine.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  test("defaults: daily @ 08:00 with pushToChat", () => {
    const s = engine.getSettings();
    expect(s.frequency).toBe("daily");
    expect(s.timeOfDay).toBe("08:00");
    expect(s.pushToChat).toBe(true);
  });

  test("saveSettings persists to config and reloads", () => {
    engine.saveSettings({ frequency: "twice", timeOfDay: "07:30", vipSenders: ["boss@x.com"] });
    const s = engine.getSettings();
    expect(s.frequency).toBe("twice");
    expect(s.timeOfDay).toBe("07:30");
    expect(s.vipSenders).toContain("boss@x.com");
  });

  test("invalid frequency falls back to default", () => {
    engine.saveSettings({ frequency: "nonsense" });
    expect(engine.getSettings().frequency).toBe("daily");
  });

  test("generate shapes zh briefing with categories and senders", async () => {
    const r = await engine.generate(engine.getSettings());
    expect(r.success).toBe(true);
    expect(r.count).toBe(3);
    expect(r.briefing).toContain("Email 簡報");
    expect(r.briefing).toContain("🔴");
    expect(r.briefing).toContain("b@biz.com");
  });

  test("en language shapes english briefing", async () => {
    const r = await engine.generate({ ...engine.getSettings(), language: "en" });
    expect(r.briefing).toContain("Email Digest");
    expect(r.briefing).toContain("Urgent");
  });

  test("muted senders are filtered out", async () => {
    engine.saveSettings({ mutedSenders: ["promo@shop.com"] });
    const r = await engine.generate(engine.getSettings());
    expect(r.count).toBe(2);
    expect(r.briefing).not.toContain("promo@shop.com");
  });

  test("newsletters collapsed unless includeNewsletters", async () => {
    const r = await engine.generate(engine.getSettings());
    expect(r.briefing).not.toContain("Newsletter");
  });

  test("intelligence failure degrades gracefully", async () => {
    const failing = new (require("../../email/digest-engine").DigestEngine)({
      emailIntelligence: {
        async getSmartSummary() {
          return { success: false, error: "imap down" };
        },
      },
      loadConfig,
      saveConfig,
      // This test is about the intelligence layer failing WITH an account connected; without
      // a source the no-account gate returns success:true/skipped before intelligence runs.
      listAccounts: () => [{ id: "a1", email: "boss@liteco.com.au", enabled: true }],
    });
    const r = await failing.generate(failing.getSettings());
    expect(r.success).toBe(false);
    expect(r.error).toBe("imap down");
  });

  test("frequency off disarms the timer", () => {
    engine.saveSettings({ frequency: "off" });
    engine._reschedule();
    expect(engine._timer).toBeNull();
  });

  test("fire() notifies listeners with briefing", async () => {
    let got = null;
    engine.onDigest((txt) => {
      got = txt;
    });
    await engine.fire();
    expect(got).not.toBeNull();
    expect(got).toContain("Email 簡報");
  });

  // ── [FIX 2026-11-08 C772] persisted + cross-instance fired-slot de-dup ──

  test("C772: fired slot survives a NEW engine instance (restart survival)", () => {
    engine._firedStorePath = path.join(dataDir, "fired.json");
    engine._markFired("2026-11-08T08:00");
    const engine2 = new (require("../../email/digest-engine").DigestEngine)({
      emailIntelligence: mockIntel,
      loadConfig,
      saveConfig,
    });
    engine2._firedStorePath = engine._firedStorePath;
    expect(engine2._fired("2026-11-08T08:00")).toBe(true); // survived "restart"
    expect(engine2._fired("2026-11-09T08:00")).toBe(false); // fresh slot still fires
  });

  test("C772: second instance sees first instance's mark (dual-instance dedup)", () => {
    engine._firedStorePath = path.join(dataDir, "fired.json");
    const engine2 = new (require("../../email/digest-engine").DigestEngine)({
      emailIntelligence: mockIntel,
      loadConfig,
      saveConfig,
    });
    engine2._firedStorePath = engine._firedStorePath;
    engine._markFired("2026-11-08T08:00");
    expect(engine2._fired("2026-11-08T08:00")).toBe(true);
  });

  test("C772: concurrent marks merge, neither clobbers (read-merge-write)", () => {
    engine._firedStorePath = path.join(dataDir, "fired.json");
    const engine2 = new (require("../../email/digest-engine").DigestEngine)({
      emailIntelligence: mockIntel,
      loadConfig,
      saveConfig,
    });
    engine2._firedStorePath = engine._firedStorePath;
    engine._markFired("slot-A");
    engine2._markFired("slot-B");
    expect(engine._fired("slot-A")).toBe(true); // engine2's write kept slot-A
    expect(engine._fired("slot-B")).toBe(true);
  });

  test("C772: unwritable store degrades to memory-only, never throws", () => {
    engine._firedStorePath = path.join(dataDir, "no-such-dir", "fired.json");
    expect(() => engine._markFired("slot-X")).not.toThrow();
    expect(engine._fired("slot-X")).toBe(true); // memory fallback still dedups
  });

  test("C772: _tick at slot time skips fire when store already marked (simulated restart)", () => {
    const { vi } = global;
    const now = new Date(2026, 10, 8, 8, 0, 0); // local 08:00 — matches default slot
    vi.setSystemTime(now);
    try {
      engine._firedStorePath = path.join(dataDir, "fired.json");
      const dedupKey = now.toISOString().slice(0, 10) + "T08:00";
      engine._markFired(dedupKey); // "another instance already fired"
      let fired = 0;
      engine.onDigest(() => {
        fired++;
      });
      engine._tick();
      expect(fired).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("C772 control: unmarked slot at 08:00 still fires exactly once", async () => {
    const { vi } = global;
    const now = new Date(2026, 10, 8, 8, 0, 0);
    vi.setSystemTime(now);
    try {
      engine._firedStorePath = path.join(dataDir, "fired2.json");
      let fired = 0;
      engine.onDigest(() => {
        fired++;
      });
      engine._tick();
      await new Promise((r) => setImmediate(r)); // fire() resolves on microtask
      expect(fired).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
