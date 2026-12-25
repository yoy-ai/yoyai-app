// w-p2-send-credential-parity.test.js — [2026-12-22] P2 Reply→Draft→Send closure
//
// WHY THIS EXISTS:
//   approvalGateway.approveDraft() → _sendDraft() → the sendFn injected in
//   src/ipc/email-handlers.js. That sendFn read ONLY cfg.integrations.email
//   (provider/email/connected — NO password) while IMAP sync reads the app
//   password from the connector's encrypted store via the loadImapCredentials
//   bridge. Result: every approved draft died at SMTP auth.
//
// WHAT THIS GUARDS:
//   G1 sendFn resolves the password from loadImapCredentials (same store IMAP uses)
//   G2 host/port/secure come from the connector's smtpPreset when config has none
//   G3 mail payload is passed through unchanged
//   G4 no password anywhere → explicit, actionable error (never a silent auth fail)
const Module = require("module");
const origLoad = Module._load;

const captured = { transporter: null, sendFn: null, mailed: null };
const handlers = new Map();

const electronStub = {
  ipcMain: { handle: (c, fn) => handlers.set(c, fn), removeHandler: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
};

const CONFIG_NO_PW = {
  integrations: { email: { provider: "gmail", email: "user@example.com", connected: true } },
  connectors: {},
  emailMemory: { since: 30, autoSync: true, syncInterval: 15 },
};

function makeFakeProxy() {
  const fn = function () {};
  const p = new Proxy(fn, {
    get: (t, prop) => (prop === "then" ? undefined : p),
    apply: () => p,
    construct: () => p,
  });
  return p;
}

Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronStub;
  if (request === "nodemailer") {
    return {
      createTransport: (opts) => {
        captured.transporter = opts;
        return {
          sendMail: async (m) => {
            captured.mailed = m;
            return { messageId: "msg-p2-test" };
          },
        };
      },
    };
  }
  if (request === "../email/approval-gateway") {
    return {
      init: (opts) => {
        captured.sendFn = opts.sendFn;
      },
      submitDraft: () => ({ success: true }),
      approveDraft: () => ({ success: true }),
      rejectDraft: () => ({ success: true }),
      getQueuedDrafts: () => [],
      getDraftById: () => null,
    };
  }
  if (request === "./email-handlers-sync-oauth") {
    return { applyEmailSyncOAuthZone: () => {} };
  }
  if (request === "../main/approval-memory") {
    return { addApprovedTool: () => {}, removeApprovedTool: () => {} };
  }
  if (request === "../runtime/logger.js") {
    return { info: () => {}, warn: () => {}, error: () => {} };
  }
  // Generic fallback ONLY for requires issued from src/ipc/* — never for the
  // test's own require of ../../ipc/email-handlers (that would proxy the SUT).
  if (
    typeof request === "string" &&
    request.startsWith("../") &&
    parent &&
    typeof parent.filename === "string" &&
    parent.filename.includes("/src/ipc/")
  ) {
    return makeFakeProxy();
  }
  return origLoad.apply(Module, arguments);
};

function buildDeps(bridge) {
  return {
    loadConfig: () => CONFIG_NO_PW,
    saveConfig: () => {},
    DATA_DIR: "/tmp/yoy-p2-test",
    getDATA_DIR: () => "/tmp/yoy-p2-test",
    getPath: (...a) => ["/tmp/yoy-p2-test", ...a].join("/"),
    BrowserWindow: electronStub.BrowserWindow,
    path: require("path"),
    fs: require("fs"),
    fileAgent: {},
    gmailSync: {},
    gmailOAuth: {},
    detectProvider: () => null,
    listProviders: () => [],
    getProviderSettings: () => ({}),
    sessionTrustedTools: {},
    loadImapCredentials: bridge,
  };
}

function mount(bridge) {
  handlers.clear();
  captured.sendFn = null;
  captured.transporter = null;
  captured.mailed = null;
  const registerEmailHandlers = require("../../ipc/email-handlers");
  registerEmailHandlers(electronStub.ipcMain, buildDeps(bridge));
  const h = handlers.get("ai:get-email-summary");
  expect(typeof h).toBe("function");
  return h;
}

describe("P2 send credential parity — sendFn uses the connector store, not config", () => {
  test("G1 password comes from loadImapCredentials (the store IMAP uses)", async () => {
    const h = mount(() => ({
      credentials: { email: "user@example.com", password: "app-pw-from-store" },
      preset: { host: "imap.gmail.com", port: 993 },
      smtpPreset: { host: "smtp.gmail.com", port: 587, secure: false },
    }));
    await h({}, {});
    expect(typeof captured.sendFn).toBe("function");
    const res = await captured.sendFn({
      to: "someone@example.com",
      subject: "Re: test",
      body: "hello",
    });
    expect(res.success).toBe(true);
    expect(captured.transporter.auth.pass).toBe("app-pw-from-store");
    expect(captured.transporter.auth.user).toBe("user@example.com");
  });

  test("G2 smtp host/port/secure come from the connector smtpPreset", async () => {
    const h = mount(() => ({
      credentials: { email: "user@example.com", password: "app-pw-from-store" },
      preset: { host: "imap.gmail.com", port: 993 },
      smtpPreset: { host: "smtp.gmail.com", port: 587, secure: false },
    }));
    await h({}, {});
    await captured.sendFn({ to: "a@example.com", subject: "s", body: "b" });
    expect(captured.transporter.host).toBe("smtp.gmail.com");
    expect(captured.transporter.port).toBe(587);
    expect(captured.transporter.secure).toBe(false);
  });

  test("G3 mail payload is passed through unchanged", async () => {
    const h = mount(() => ({
      credentials: { email: "user@example.com", password: "app-pw-from-store" },
      smtpPreset: { host: "smtp.gmail.com", port: 587, secure: false },
    }));
    await h({}, {});
    await captured.sendFn({ to: "someone@example.com", subject: "Re: test", body: "hello" });
    expect(captured.mailed.to).toBe("someone@example.com");
    expect(captured.mailed.subject).toBe("Re: test");
    expect(captured.mailed.text).toBe("hello");
  });

  test("G4 no stored password and no config password → explicit actionable error", async () => {
    const h = mount(() => null);
    await h({}, {});
    expect(typeof captured.sendFn).toBe("function");
    const res = await captured.sendFn({ to: "x@example.com", subject: "s", body: "b" });
    expect(res.success).toBe(false);
    expect(String(res.error)).toMatch(/No email password stored/i);
  });
});
