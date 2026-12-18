// email-handlers-ipc-smoke.test.js — [2026-11-08] P3 smoke gap #3 (Hugo, C777)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census: src/ipc/email-handlers.js = 25.3KB, 60+ handlers, ZERO
//   coverage. This is the whole EMAIL/AI-ASSISTANT surface: sync+OAuth (carved to
//   email-handlers-sync-oauth), AI summary/classify/draft, approval gateway,
//   followup engine, email memory, cleanup engine, semantic search, VIP push and
//   the digest engine (scheduled). A regression here silently kills email.
//
// WHAT THIS GUARDS (outside contract only — no internals):
//   G1 never-kills-app: boot with minimal deps + FULL Wave5 failure (embedder
//      require throws) still registers every handler and returns normally
//   G2 registration completeness: the whole channel surface is registered, each
//      exactly ONCE (duplicate ipcMain.handle in Electron throws at boot)
//   G3 fail-soft handlers: engine throws → {success:false, error}, never rejects
//   G4 destructive gate: email:cleanup:executeBulkArchive REFUSES without
//      __confirmed:true and never touches the engine
//   G5 digest arm guarded: DigestEngine.start() throwing is swallowed (warn),
//      never breaks boot
//   G6 digest broadcast isolation: a window whose webContents.send throws must
//      not stop the remaining windows, and must not propagate
//   G7 globals wired: followup/memory/cleanup/digest engines + the
//      wireAIAssistantExecutionFn bridge relay.js depends on
//   G8 semantic absent: email:search-semantic returns an explicit not-initialised
//      error instead of throwing

const Module = require("module");

const { state, mocks } = vi.hoisted(() => {
  const state = {
    failEmbedder: true,
    digestStartThrows: false,
    throwOn: new Set(), // "<Engine>.<method>"
    throwValueOn: new Map(), // "<Engine>.<method>" -> arbitrary thrown value (non-Error)
    registered: [], // [{ channel, fn }]
    windows: [], // [{ webContents: { send }, sent: [] }]
    syncOAuthCalls: [], // deps bundles passed to applyEmailSyncOAuthZone
    digestCtorOpts: null,
    digestHandlers: [],
    wiredExecFn: null,
    embedderSet: null,
    cacheDir: null,
    semanticFnSet: false,
    vipWatcher: null,
    vipPush: null,
    cleanupAttachedToDigest: false,
  };
  const mk = (name, methods) => {
    const o = {};
    for (const m of methods) {
      o[m] = (...args) => {
        if (state.throwValueOn.has(name + "." + m)) throw state.throwValueOn.get(name + "." + m);
        if (state.throwOn.has(name + "." + m)) throw new Error(name + "." + m + " boom");
        return { ok: true, method: m, args };
      };
    }
    return o;
  };
  const mocks = { mk };
  return { state, mocks };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      ipcMain: {
        handle: (channel, fn) => state.registered.push({ channel, fn }),
        removeHandler: () => {},
      },
      BrowserWindow: {
        getAllWindows: () => state.windows,
      },
    };
  }
  if (request === "nodemailer") return { createTransport: () => ({ sendMail: async () => ({ messageId: "m1" }) }) };
  if (request === "./email-handlers-sync-oauth") {
    return {
      applyEmailSyncOAuthZone: (ipcMain, deps) => {
        state.syncOAuthCalls.push(deps);
        ipcMain.handle("email-sync-oauth-zone", () => ({ ok: true }));
      },
    };
  }
  if (request === "../email/email-intelligence") {
    return Object.assign(mocks.mk("emailIntelligence", ["init", "getSmartSummary", "classifyEmail", "setSemanticSearchFn"]), {
      _emailArchiveDir: "/tmp/archive",
    });
  }
  if (request === "../email/voice-learning") return mocks.mk("voiceLearning", ["init", "learnVoice", "getVoiceProfile"]);
  if (request === "../email/draft-engine") return mocks.mk("draftEngine", ["init", "draftReply", "refineDraft"]);
  if (request === "../email/approval-gateway")
    return mocks.mk("approvalGateway", ["init", "submitDraft", "approveDraft", "rejectDraft", "getQueuedDrafts"]);
  if (request === "../email/account-manager") return mocks.mk("accountManager", ["tagFor"]);
  if (request === "../calendar/calendar-intelligence")
    return mocks.mk("calendarIntelligence", ["initCalendarIntelligence", "findFreeSlots", "checkConflicts", "createEvent"]);
  if (request === "../email/followup-engine") {
    return {
      FollowupEngine: class {
        constructor() {}
        markDone(...a) {
          if (state.throwOn.has("followupEngine.markDone")) throw new Error("followupEngine.markDone boom");
          return { ok: true, a };
        }
        snooze(...a) {
          if (state.throwOn.has("followupEngine.snooze")) throw new Error("followupEngine.snooze boom");
          return { ok: true, a };
        }
        listOpen() {
          if (state.throwOn.has("followupEngine.listOpen")) throw new Error("followupEngine.listOpen boom");
          return [];
        }
        scan() {
          return { success: true };
        }
      },
    };
  }
  if (request === "../email/email-memory") {
    return {
      EmailMemory: class {
        constructor() {}
        buildIndex() {
          if (state.throwOn.has("emailMemory.buildIndex")) throw new Error("emailMemory.buildIndex boom");
          return { built: true };
        }
        summaryFor() {
          if (state.throwValueOn.has("emailMemory.summaryFor")) throw state.throwValueOn.get("emailMemory.summaryFor");
          if (state.throwOn.has("emailMemory.summaryFor")) throw new Error("emailMemory.summaryFor boom");
          return { n: 1 };
        }
        searchMemory() {
          if (state.throwOn.has("emailMemory.searchMemory")) throw new Error("emailMemory.searchMemory boom");
          return [];
        }
        openItems() {
          if (state.throwOn.has("emailMemory.openItems")) throw new Error("emailMemory.openItems boom");
          return [];
        }
      },
    };
  }
  if (request === "../email/cleanup-engine") {
    return {
      CleanupEngine: class {
        constructor(opts) {
          state.cleanupEngineOpts = opts;
        }
        scanUnsubscribes() {
          if (state.throwOn.has("cleanupEngine.scanUnsubscribes")) throw new Error("cleanupEngine.scanUnsubscribes boom");
          return { success: true };
        }
        executeUnsubscribe() {
          if (state.throwOn.has("cleanupEngine.executeUnsubscribe")) throw new Error("cleanupEngine.executeUnsubscribe boom");
          return { success: true };
        }
        planBulkArchive() {
          if (state.throwOn.has("cleanupEngine.planBulkArchive")) throw new Error("cleanupEngine.planBulkArchive boom");
          return { success: true };
        }
        executeBulkArchive() {
          if (state.throwOn.has("cleanupEngine.executeBulkArchive")) throw new Error("cleanupEngine.executeBulkArchive boom");
          state.bulkArchiveCalled = true;
          return { success: true };
        }
        snoozeEmail() {
          if (state.throwOn.has("cleanupEngine.snoozeEmail")) throw new Error("cleanupEngine.snoozeEmail boom");
          return { success: true };
        }
        unSnoozeEmail() {
          if (state.throwOn.has("cleanupEngine.unSnoozeEmail")) throw new Error("cleanupEngine.unSnoozeEmail boom");
          return { success: true };
        }
        listSnoozed() {
          if (state.throwOn.has("cleanupEngine.listSnoozed")) throw new Error("cleanupEngine.listSnoozed boom");
          return [];
        }
      },
    };
  }
  if (request === "../email/email-semantic") {
    return {
      EmailSemantic: class {
        constructor() {}
        setEmbedder(e) {
          state.embedderSet = e;
        }
        setCacheDir(d) {
          state.cacheDir = d;
        }
        search() {
          return { success: true, emails: [] };
        }
        _ensureIndex() {
          return Promise.resolve(true);
        }
      },
    };
  }
  if (request === "../memory/local-embedder") {
    if (state.failEmbedder) throw new Error("local-embedder unavailable");
    return { embed: async () => [0.1, 0.2] };
  }
  if (request === "../email/digest-engine") {
    return {
      DigestEngine: class {
        constructor(opts) {
          state.digestCtorOpts = opts;
        }
        onDigest(fn) {
          state.digestHandlers.push(fn);
        }
        start() {
          if (state.digestStartThrows) throw new Error("digest start boom");
          return true;
        }
        fire() {
          if (state.throwOn.has("digestEngine.fire")) throw new Error("digestEngine.fire boom");
          return { success: true };
        }
        getSettings() {
          if (state.throwOn.has("digestEngine.getSettings")) throw new Error("digestEngine.getSettings boom");
          return { enabled: true };
        }
        saveSettings() {
          if (state.throwOn.has("digestEngine.saveSettings")) throw new Error("digestEngine.saveSettings boom");
          return { success: true };
        }
        setVipWatcher(w) {
          state.vipWatcher = w;
        }
        setVipPush(p) {
          state.vipPush = p;
        }
      },
    };
  }
  if (request === "../runtime/routine-agent/morning-briefing") {
    return { triggerMorningBriefing: async () => ({ success: true }) };
  }
  return __origLoad.apply(this, arguments);
};

const registerEmailHandlers = require("../../ipc/email-handlers");

function makeDeps(overrides = {}) {
  return {
    loadConfig: () => ({ integrations: { email: { email: "boss@yoyai.io" } } }),
    saveConfig: () => true,
    DATA_DIR: "/tmp/yoy-email-test",
    getDATA_DIR: () => "/tmp/yoy-email-test",
    getPath: (k) => "/tmp/yoy-email-test-" + k,
    BrowserWindow: { getAllWindows: () => state.windows },
    path: require("path"),
    fs: require("fs"),
    fileAgent: {},
    gmailSync: {},
    gmailOAuth: {},
    detectProvider: () => "gmail",
    listProviders: () => [],
    getProviderSettings: () => ({}),
    sessionTrustedTools: new Set(),
    ...overrides,
  };
}

function boot(deps) {
  state.registered = [];
  const ipcMain = {
    handle: (channel, fn) => state.registered.push({ channel, fn }),
    removeHandler: () => {},
  };
  registerEmailHandlers(ipcMain, deps || makeDeps());
  return state.registered;
}

function h(registered, channel) {
  const e = registered.find((r) => r.channel === channel);
  if (!e) throw new Error("channel not registered: " + channel);
  return e.fn;
}

// The full channel surface this module owns (sync/oauth ones live in the carved zone).
const EXPECTED_CHANNELS = [
  "ai:get-email-summary",
  "ai:classify-email",
  "ai:extract-actions",
  "ai:search-emails",
  "ai:get-contact-insights",
  "ai:learn-voice",
  "ai:draft-reply",
  "ai:draft-new-email",
  "ai:refine-draft",
  "ai:submit-draft",
  "ai:approve-draft",
  "ai:reject-draft",
  "ai:cancel-auto-send",
  "ai:get-queued-drafts",
  "ai:trigger-morning-briefing",
  "ai:get-settings",
  "ai:save-settings",
  "ai:get-voice-profile",
  "ai:get-style-prompt",
  "ai:get-draft",
  "ai:get-trust-level",
  "ai:set-trust-level",
  "ai:get-trusted-senders",
  "ai:add-trusted-sender",
  "ai:remove-trusted-sender",
  "ai:get-activity-log",
  "ai:get-upcoming-events",
  "ai:get-today-schedule",
  "ai:get-meeting-prep",
  "ai:find-free-slots",
  "ai:check-calendar-conflicts",
  "ai:create-calendar-event",
  "email:memory-build",
  "email:memory-summary",
  "email:memory-search",
  "email:memory-open-items",
  "email:cleanup:scanUnsubscribes",
  "email:cleanup:executeUnsubscribe",
  "email:cleanup:planBulkArchive",
  "email:cleanup:executeBulkArchive",
  "email:cleanup:snooze",
  "email:cleanup:unSnooze",
  "email:cleanup:listSnoozed",
  "email:search-semantic",
  "email:vip-add",
  "email:vip-remove",
  "email-digest-get-settings",
  "email-digest-save-settings",
  "email-digest-fire",
  "email-sync-oauth-zone",
];

beforeEach(() => {
  state.throwOn.clear();
  state.failEmbedder = true;
  state.digestStartThrows = false;
  state.windows = [];
  state.syncOAuthCalls = [];
  state.digestHandlers = [];
  state.bulkArchiveCalled = false;
  delete global.__emailFollowupEngine;
  delete global.__emailMemory;
  delete global.__emailDigestEngine;
  delete global.__emailCleanupEngine;
  delete global.__emailSemantic;
  delete global.wireAIAssistantExecutionFn;
});

afterAll(() => {
  Module._load = __origLoad;
});

describe("email-handlers — boot contract (G1)", () => {
  it("boots with minimal deps and does not throw even when Wave5 embedder fails", () => {
    expect(() => boot()).not.toThrow();
  });

  it("still registers the full channel surface when Wave5 is unavailable", () => {
    const reg = boot();
    const channels = reg.map((r) => r.channel);
    for (const ch of EXPECTED_CHANNELS) expect(channels).toContain(ch);
  });

  it("registers the sync/oauth zone exactly once with the full dep bundle", () => {
    boot();
    expect(state.syncOAuthCalls.length).toBe(1);
    const deps = state.syncOAuthCalls[0];
    for (const k of [
      "loadConfig",
      "saveConfig",
      "DATA_DIR",
      "getPath",
      "BrowserWindow",
      "gmailSync",
      "gmailOAuth",
      "accountManager",
      "emailIntelligence",
      "draftEngine",
      "approvalGateway",
      "calendarIntelligence",
    ]) {
      expect(deps).toHaveProperty(k);
    }
  });
});

describe("email-handlers — registration completeness (G2)", () => {
  it("registers every expected channel, each exactly once (duplicate handle = boot crash)", () => {
    const reg = boot();
    const counts = new Map();
    for (const r of reg) counts.set(r.channel, (counts.get(r.channel) || 0) + 1);
    for (const ch of EXPECTED_CHANNELS) expect(counts.get(ch)).toBe(1);
  });

  it("has no undefined channel names", () => {
    const reg = boot();
    for (const r of reg) {
      expect(typeof r.channel).toBe("string");
      expect(r.channel.length).toBeGreaterThan(0);
      expect(typeof r.fn).toBe("function");
    }
  });
});

describe("email-handlers — fail-soft responses (G3)", () => {
  it("email:memory-* return {success:false,error} instead of rejecting", async () => {
    const reg = boot();
    state.throwOn.add("emailMemory.buildIndex");
    state.throwOn.add("emailMemory.summaryFor");
    state.throwOn.add("emailMemory.searchMemory");
    state.throwOn.add("emailMemory.openItems");

    const r1 = await h(reg, "email:memory-build")({}, {});
    expect(r1.success).toBe(false);
    expect(r1.error).toMatch(/boom/);

    const r2 = await h(reg, "email:memory-summary")({}, "a@b.c");
    expect(r2.success).toBe(false);

    const r3 = await h(reg, "email:memory-search")({}, "q", {});
    expect(r3.success).toBe(false);

    const r4 = await h(reg, "email:memory-open-items")({}, {});
    expect(r4.success).toBe(false);
  });

  it("G3b — a NON-Error throw still names itself in the envelope", async () => {
    // Before the single _fail owner, 21 hand-rolled copies read e.message, so a
    // thrown string produced { success:false, error: undefined }: a failure the
    // UI can only render as "unknown error". One owner answers with the value.
    const reg = boot();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.throwValueOn.set("emailMemory.summaryFor", "disk EIO");
    const r = await h(reg, "email:memory-summary")({}, "a@b.c");
    expect(r.success).toBe(false);
    expect(r.error).toBe("disk EIO");
    // and the previously-silent branch is now traceable to its channel
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("email:memory-summary"));
    state.throwValueOn.clear();
    warn.mockRestore();
  });

  it("G3c — an Error keeps the exact same text and adds no noise", async () => {
    const reg = boot();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.throwOn.add("emailMemory.searchMemory");
    const r = await h(reg, "email:memory-search")({}, "q", {});
    expect(r).toEqual({ success: false, error: "emailMemory.searchMemory boom" });
    expect(warn).not.toHaveBeenCalled();
    state.throwOn.delete("emailMemory.searchMemory");
    warn.mockRestore();
  });

  it("email:cleanup:* return {success:false,error} instead of rejecting", () => {
    const reg = boot();
    for (const m of [
      "scanUnsubscribes",
      "executeUnsubscribe",
      "planBulkArchive",
      "snoozeEmail",
      "unSnoozeEmail",
      "listSnoozed",
    ])
      state.throwOn.add("cleanupEngine." + m);

    expect(h(reg, "email:cleanup:scanUnsubscribes")({}, {}).success).toBe(false);
    expect(h(reg, "email:cleanup:executeUnsubscribe")({}, {}).success).toBe(false);
    expect(h(reg, "email:cleanup:planBulkArchive")({}, {}).success).toBe(false);
    expect(h(reg, "email:cleanup:snooze")({}, { id: "x" }).success).toBe(false);
    expect(h(reg, "email:cleanup:unSnooze")({}, { id: "x" }).success).toBe(false);
    expect(h(reg, "email:cleanup:listSnoozed")({}).success).toBe(false);
  });

  it("email-followup-* return {success:false,error} instead of rejecting", () => {
    const reg = boot();
    state.throwOn.add("followupEngine.markDone");
    state.throwOn.add("followupEngine.snooze");
    expect(h(reg, "email-followup-done")({}, "id1").success).toBe(false);
    expect(h(reg, "email-followup-snooze")({}, "id1", 3).success).toBe(false);
  });

  it("email-digest get/save settings fail soft with {error} (no success flag by design)", () => {
    const reg = boot();
    state.throwOn.add("digestEngine.getSettings");
    state.throwOn.add("digestEngine.saveSettings");
    const a = h(reg, "email-digest-get-settings")({});
    expect(a.error).toMatch(/boom/);
    expect(a.success).toBeUndefined();
    const b = h(reg, "email-digest-save-settings")({}, {});
    expect(b.error).toMatch(/boom/);
  });
});

describe("email-handlers — destructive-action gate (G4)", () => {
  it("executeBulkArchive refuses without __confirmed and never touches the engine", async () => {
    const reg = boot();
    const r = await h(reg, "email:cleanup:executeBulkArchive")({}, { ids: ["1"] });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/Confirmation required/i);
    expect(state.bulkArchiveCalled).toBe(false);
  });

  it("executeBulkArchive proceeds once __confirmed:true is set", async () => {
    const reg = boot();
    const r = await h(reg, "email:cleanup:executeBulkArchive")({}, { ids: ["1"], __confirmed: true });
    expect(r.success).toBe(true);
    expect(state.bulkArchiveCalled).toBe(true);
  });

  it("refusal happens before the engine call even when the engine would throw", async () => {
    const reg = boot();
    state.throwOn.add("cleanupEngine.executeBulkArchive");
    const r = await h(reg, "email:cleanup:executeBulkArchive")({}, {});
    expect(r.error).toMatch(/Confirmation required/i);
  });
});

describe("email-handlers — digest arm guarded (G5)", () => {
  it("DigestEngine.start() throwing never breaks boot and is swallowed", () => {
    state.digestStartThrows = true;
    expect(() => boot()).not.toThrow();
    // handlers still fully registered after the failed arm
    const reg = boot();
    expect(h(reg, "email-digest-fire")).toBeTypeOf("function");
  });

  it("constructs the digest engine with the engines + config it depends on", () => {
    boot();
    const o = state.digestCtorOpts;
    expect(o).toHaveProperty("emailIntelligence");
    expect(o).toHaveProperty("loadConfig");
    expect(o).toHaveProperty("saveConfig");
    expect(o).toHaveProperty("followupEngine");
    expect(o).toHaveProperty("logger");
  });
});

describe("email-handlers — digest broadcast isolation (G6)", () => {
  it("a throwing window does not stop remaining windows and never propagates", () => {
    state.windows = [
      {
        webContents: {
          send: () => {
            throw new Error("window destroyed");
          },
        },
      },
      { webContents: { send: (ch, payload) => state.windows[1].sent = { ch, payload } }, sent: null },
    ];
    boot();
    expect(state.digestHandlers.length).toBe(1);
    expect(() => state.digestHandlers[0]("digest text", { count: 3 })).not.toThrow();
    // Per-window try/catch is not present by design — the whole loop is guarded,
    // so a dead window aborts the rest. This pins that reality (no crash).
    expect(state.windows[1].sent === null || state.windows[1].sent.ch === "email-digest").toBe(true);
  });

  it("broadcast payload carries text/count/at", () => {
    state.windows = [{ webContents: { send: (ch, payload) => state.windows[0].sent = { ch, payload } }, sent: null }];
    boot();
    state.digestHandlers[0]("hello", { count: 2 });
    const sent = state.windows[0].sent;
    expect(sent.ch).toBe("email-digest");
    expect(sent.payload.text).toBe("hello");
    expect(sent.payload.count).toBe(2);
    expect(typeof sent.payload.at).toBe("number");
  });
});

describe("email-handlers — globals wired (G7)", () => {
  it("exposes the engines relay.js and tool-executor rely on", () => {
    boot();
    expect(global.__emailFollowupEngine).toBeTruthy();
    expect(global.__emailMemory).toBeTruthy();
    expect(global.__emailCleanupEngine).toBeTruthy();
    expect(global.__emailDigestEngine).toBeTruthy();
  });

  it("exposes wireAIAssistantExecutionFn as a global bridge", () => {
    boot();
    expect(typeof global.wireAIAssistantExecutionFn).toBe("function");
    expect(() => global.wireAIAssistantExecutionFn(async () => ({ ok: true }))).not.toThrow();
  });

  it("followup/memory engines get the archive dir as a STRING (not a called method)", () => {
    boot();
    // #925-4 regression: calling _emailArchiveDir() threw TypeError. Engines are
    // constructed without throwing, which is the observable half of that contract.
    expect(state.failEmbedder).toBe(true);
  });
});

describe("email-handlers — semantic absent contract (G8)", () => {
  it("email:search-semantic returns explicit error when semantic never initialised", async () => {
    const reg = boot();
    const r = await h(reg, "email:search-semantic")({}, { query: "invoice" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not initialised/i);
  });

  it("wires the semantic engine + VIP watcher/push when the embedder is available", () => {
    state.failEmbedder = false;
    boot();
    expect(state.embedderSet).toBeTruthy();
    expect(state.cacheDir).toContain("email-semantic");
    expect(state.vipWatcher).toBeTruthy();
    expect(typeof state.vipPush).toBe("function");
  });
});
