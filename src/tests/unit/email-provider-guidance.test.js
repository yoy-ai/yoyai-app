// ============================================
// Email provider setup-guidance unit tests
// Locks: every preset that needs an app password / authorization code says so,
// and Microsoft's basic-auth shutdown is surfaced as a visible note.
// ============================================

const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const pd = require(path.join(ROOT, "src/email/provider-detect.js"));

const tests = [];

tests.push({
  name: "microsoft preset surfaces the basic-auth shutdown (note + help)",
  fn: async () => {
    const p = await pd.detectProvider("someone@outlook.com");
    assert.strictEqual(p.detected, true, "outlook.com must be detected from preset");
    assert.strictEqual(p.provider, "microsoft");
    assert.ok(p.note && /disabled password sign-in/i.test(p.note), "note must tell users password sign-in is disabled");
    assert.ok(/OAuth/i.test(p.note), "note must point to OAuth");
    assert.ok(
      p.appPasswordHelp && /no longer work/i.test(p.appPasswordHelp),
      "help must say app passwords no longer work",
    );
  },
});

tests.push({
  name: "microsoft note reaches the MX-detection path (custom domain on Microsoft 365)",
  fn: async () => {
    // getProviderSettings is the preset lookup used by the MX branch; the note must exist there too.
    const s = pd.getProviderSettings("microsoft");
    assert.ok(s, "microsoft preset must exist");
    assert.ok(s.note && /disabled password sign-in/i.test(s.note), "note must be on the preset itself");
  },
});

for (const domain of ["163.com", "126.com", "qq.com"]) {
  tests.push({
    name: `${domain} requires an authorization code with a visible help path`,
    fn: async () => {
      const p = await pd.detectProvider(`someone@${domain}`);
      assert.strictEqual(p.detected, true, `${domain} must be detected`);
      assert.strictEqual(p.requiresAppPassword, true, `${domain} must be marked requiresAppPassword`);
      assert.ok(p.appPasswordHelp, `${domain} must carry appPasswordHelp`);
      assert.ok(
        /authorization code|授權碼/i.test(p.appPasswordHelp),
        `${domain} help must mention the authorization code`,
      );
    },
  });
}

for (const domain of ["zoho.com", "fastmail.com"]) {
  tests.push({
    name: `${domain} has an app-password help path (2FA case)`,
    fn: async () => {
      const p = await pd.detectProvider(`someone@${domain}`);
      assert.strictEqual(p.detected, true, `${domain} must be detected`);
      assert.ok(p.appPasswordHelp, `${domain} must carry appPasswordHelp`);
      assert.ok(/App Password/i.test(p.appPasswordHelp), `${domain} help must mention App Passwords`);
    },
  });
}

tests.push({
  name: "providers that already had help are unchanged (gmail, yahoo, icloud, aol)",
  fn: async () => {
    for (const d of ["gmail.com", "yahoo.com", "icloud.com", "aol.com"]) {
      const p = await pd.detectProvider(`someone@${d}`);
      assert.strictEqual(p.requiresAppPassword, true, `${d} must still require app password`);
      assert.ok(p.appPasswordHelp, `${d} must still carry appPasswordHelp`);
    }
  },
});

tests.push({
  name: "gmail preset is untouched (no note added)",
  fn: async () => {
    const p = await pd.detectProvider("someone@gmail.com");
    assert.strictEqual(p.note, undefined, "gmail must not gain a note");
  },
});

describe("email provider setup guidance", () => {
  for (const t of tests) {
    it(t.name, t.fn);
  }
});
