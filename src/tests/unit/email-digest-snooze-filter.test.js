// Email Digest — snoozed emails must stay hidden even when no sender is muted
//
// Contract under test:
//   - A snoozed email is removed from the digest regardless of mutedSenders.
//     (Before the fix the snooze filter was nested inside `if (mutedSenders.length)`,
//      so a user who muted nobody had a non-functional Snooze.)
//   - The real DigestEngine is wired to the real CleanupEngine the same way the app
//     does it: `digest.cleanup = cleanupEngine`. Both halves of that must exist.

const os = require("os");
const path = require("path");
const fs = require("fs");

const DIGEST_MOD = "../../email/digest-engine";
const CLEANUP_MOD = "../../email/cleanup-engine";
const HANDLERS_PATH = path.join(__dirname, "..", "..", "ipc", "email-handlers.js");

let DigestEngine;
let CleanupEngine;
let handlersSrc;

beforeAll(() => {
  ({ DigestEngine } = require(DIGEST_MOD));
  ({ CleanupEngine } = require(CLEANUP_MOD));
  handlersSrc = fs.readFileSync(HANDLERS_PATH, "utf8");
});

function mkEngine(overrides) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-snooze-"));
  const cfgFile = path.join(dataDir, "config.json");
  fs.writeFileSync(cfgFile, "{}");
  const loadConfig = () => JSON.parse(fs.readFileSync(cfgFile));
  const saveConfig = (c) => fs.writeFileSync(cfgFile, JSON.stringify(c));
  const e = new DigestEngine({
    loadConfig,
    saveConfig,
    listAccounts: () => [{ id: "a1", email: "me@example.com", enabled: true }],
    ...overrides,
  });
  e._firedStorePath = path.join(dataDir, "fired.json");
  return { engine: e, cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

const SNOOZED_ID = "snoozed-1";
const OTHER_ID = "other-1";

function intelWithTwoEmails() {
  return {
    async getSmartSummary() {
      return {
        success: true,
        counts: { total: 2 },
        emails: [
          { gmailId: SNOOZED_ID, from: "news@shop.example", subject: "SALE 50% off", date: new Date().toISOString() },
          { gmailId: OTHER_ID, from: "bob@client.example", subject: "Contract signed", date: new Date().toISOString() },
        ],
      };
    },
  };
}

function mkCleanup() {
  return new CleanupEngine({
    logger: { info() {}, warn() {}, error() {} },
    intelligence: {
      async search() {
        return { success: true, emails: [] };
      },
    },
    snoozeFile: path.join(os.tmpdir(), `digest-snooze-cleanup-${process.pid}-${Date.now()}-${Math.random()}.json`),
  });
}

describe("Email Digest — snooze filter independent of muted senders", () => {
  test("RED-1: snoozed email is dropped when mutedSenders is EMPTY (the real-world default)", async () => {
    const { engine, cleanup } = mkEngine({ emailIntelligence: intelWithTwoEmails() });
    const cl = mkCleanup();
    cl.snoozeEmail(SNOOZED_ID, new Date(Date.now() + 7 * 86400000).toISOString(), {
      subject: "SALE 50% off",
      from: "news@shop.example",
    });
    engine.cleanup = cl;
    try {
      engine.saveSettings({ mutedSenders: [] }); // nobody muted
      const r = await engine.generate();
      expect(r.emails.map((e) => e.gmailId)).toEqual([OTHER_ID]);
    } finally {
      cleanup();
    }
  });

  test("control: snoozed email is dropped when mutedSenders is NON-empty (this already worked)", async () => {
    const { engine, cleanup } = mkEngine({ emailIntelligence: intelWithTwoEmails() });
    const cl = mkCleanup();
    cl.snoozeEmail(SNOOZED_ID, new Date(Date.now() + 7 * 86400000).toISOString(), {});
    engine.cleanup = cl;
    try {
      engine.saveSettings({ mutedSenders: ["nobody@nowhere.example"] });
      const r = await engine.generate();
      expect(r.emails.map((e) => e.gmailId)).toEqual([OTHER_ID]);
    } finally {
      cleanup();
    }
  });

  test("control: an expired snooze does NOT hide the email", async () => {
    const { engine, cleanup } = mkEngine({ emailIntelligence: intelWithTwoEmails() });
    const cl = mkCleanup();
    cl.snoozeEmail(SNOOZED_ID, new Date(Date.now() - 1000).toISOString(), {});
    engine.cleanup = cl;
    try {
      engine.saveSettings({ mutedSenders: [] });
      const r = await engine.generate();
      expect(r.emails.map((e) => e.gmailId).sort()).toEqual([OTHER_ID, SNOOZED_ID].sort());
    } finally {
      cleanup();
    }
  });

  test("control: no cleanup engine attached -> nothing is filtered (behaviour unchanged)", async () => {
    const { engine, cleanup } = mkEngine({ emailIntelligence: intelWithTwoEmails() });
    try {
      engine.saveSettings({ mutedSenders: [] });
      const r = await engine.generate();
      expect(r.emails).toHaveLength(2);
    } finally {
      cleanup();
    }
  });

  test("wiring: the IPC handler assigns the real CleanupEngine into the digest's cleanup slot", () => {
    // The live assignment (not a comment): must target the constructed digestEngine.
    expect(handlersSrc).toMatch(/^\s*digestEngine\.cleanup\s*=\s*cleanupEngine;/m);
    // And the dead early attach (which ran before construction) must be gone.
    expect(handlersSrc).not.toMatch(
      /if \(global\.__emailDigestEngine\) global\.__emailDigestEngine\.cleanup = cleanupEngine/,
    );
  });

  test("RED-2 (wiring order): cleanup is attached AFTER the digest engine is constructed", () => {
    const constructIdx = handlersSrc.indexOf("const digestEngine = new DigestEngine(");
    const attachMatch = handlersSrc.match(/^\s*digestEngine\.cleanup\s*=\s*cleanupEngine;/m);
    expect(constructIdx).toBeGreaterThan(-1);
    expect(attachMatch).not.toBeNull();
    const attachIdx = handlersSrc.indexOf(attachMatch[0]);
    // First-boot contract: construction happens before the attach, otherwise the
    // attach is a no-op and `digestEngine.cleanup` stays undefined for the whole
    // first process lifetime (the C777 block only re-arms VIP, not cleanup).
    expect(constructIdx).toBeLessThan(attachIdx);
  });
});
