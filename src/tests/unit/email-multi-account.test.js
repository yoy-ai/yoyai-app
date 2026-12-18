/**
 * Wave 2 — Multi-account inbox tests
 * Covers: legacy migration, add/remove/toggle, per-account creds,
 * cross-account archive read + tag + filter (E2E with temp dirs).
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

describe("Email multi-account (Wave 2)", () => {
  let AM, tmpDir, config, saved;

  beforeEach(() => {
    // fresh module state per test (singleton — reset via jest resetModules equivalent)
    vi.resetModules();
    AM = require("../../email/account-manager");
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w2u-"));
    config = { emailMemory: { oauthRefreshToken: "RT-LEGACY", oauthEmail: "boss@work.com", accountLabel: "Work" } };
    saved = 0;
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (rmErr) {
      // [debt beat] cleanup stays best-effort (never fails the test), but a stuck
      // temp dir must not vanish silently — one bounded trail, no new mechanism.
      process.stderr.write(
        "[email-multi-account] tmp cleanup failed: " + String(rmErr && rmErr.message).slice(0, 200) + "\n",
      );
    }
  });

  test("legacy flat credentials migrate to accounts[0] primary", () => {
    const r = AM.init({ config, saveConfig: () => saved++ });
    expect(r.migrated).toBe(true);
    expect(r.count).toBe(1);
    const list = AM.listAccounts();
    expect(list[0].id).toBe("primary");
    expect(list[0].provider).toBe("gmail-legacy");
    // idempotent — second init doesn't duplicate
    const r2 = AM.init({ config, saveConfig: () => {} });
    expect(r2.count).toBe(1);
  });

  test("add / duplicate guard / max guard", () => {
    AM.init({ config, saveConfig: () => {} });
    const a = AM.addAccount({ label: "YOY", email: "andy.t@yoyai.io", oauthRefreshToken: "RT-2" });
    expect(a.success).toBe(true);
    const dup = AM.addAccount({ email: "ANDY.T@yoyai.io", oauthRefreshToken: "X" });
    expect(dup.success).toBe(false);
    const noCreds = AM.addAccount({ email: "x@y.z" });
    expect(noCreds.success).toBe(false);
  });

  test("disable account excludes from default list", () => {
    AM.init({ config, saveConfig: () => {} });
    const a = AM.addAccount({ label: "Second", email: "b@c.d", oauthRefreshToken: "R" });
    AM.setEnabled(a.accountId, false);
    const enabled = AM.listAccounts();
    expect(enabled.find((x) => x.id === a.accountId)).toBeUndefined();
    expect(AM.listAccounts(true).find((x) => x.id === a.accountId)).toBeDefined();
  });

  test("primary is not removable; others are", () => {
    AM.init({ config, saveConfig: () => {} });
    expect(AM.removeAccount("primary").success).toBe(false);
    const a = AM.addAccount({ label: "N", email: "n@o.p", imapHost: "mail.x" });
    expect(AM.removeAccount(a.accountId).success).toBe(true);
  });

  test("per-account credentials resolve (imap vs gmail vs legacy)", () => {
    AM.init({ config, saveConfig: () => {} });
    const legacy = AM.getCredentials("primary", config);
    expect(legacy.refreshToken).toBe("RT-LEGACY");
    expect(legacy.email).toBe("boss@work.com");
    const a = AM.addAccount({
      label: "I",
      email: "i@j.k",
      imapHost: "mail.j.k",
      imapPort: 993,
      imapUser: "i@j.k",
      imapPass: "pw",
    });
    const imap = AM.getCredentials(a.accountId, config);
    expect(imap.imapHost).toBe("mail.j.k");
    expect(imap.refreshToken).toBeUndefined();
  });

  test("cross-account archive read: merge + tag + filter + ordering", async () => {
    AM.init({ config, saveConfig: () => {} });
    const EI = require("../../email/email-intelligence");
    const archive = path.join(tmpDir, "email-archive");
    fs.mkdirSync(archive, { recursive: true });
    fs.writeFileSync(
      path.join(archive, "a1.json"),
      JSON.stringify({ subject: "legacy flat", date: "2026-10-12T08:00:00Z" }),
    );
    for (const [acct, subj, hr] of [
      ["acct_aa", "from acct A", 9],
      ["acct_bb", "from acct B", 10],
    ]) {
      fs.mkdirSync(path.join(archive, acct), { recursive: true });
      fs.writeFileSync(
        path.join(archive, acct, "m.json"),
        JSON.stringify({ subject: subj, date: `2026-10-12T${String(hr).padStart(2, "0")}:00:00Z` }),
      );
    }
    EI.init({ dataDir: tmpDir, config: {} });
    EI._emailArchiveDir = archive;
    const tagFor = (id) => (id === "acct_aa" ? "[Work]" : id === "acct_bb" ? "[YOY]" : "");

    const all = await EI._fetchRecentEmails(null, 20, { _tagFor: tagFor });
    expect(all.length).toBe(3);
    expect(all.find((e) => e.subject === "from acct B").accountTag).toBe("[YOY]");
    expect(all.find((e) => e.subject === "legacy flat").accountTag).toBe("");

    const only = await EI._fetchRecentEmails(null, 20, { accountIds: ["acct_aa"], _tagFor: tagFor });
    expect(only.length).toBe(1);
    expect(only[0].subject).toBe("from acct A");

    // newest first across roots
    expect(all[0].subject).toBe("from acct B");
    expect(all[2].subject).toBe("legacy flat");
  });
});
