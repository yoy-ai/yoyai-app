// [re-anchor 2026-11-12 — PR #1792 chat-web re-stamp] deploy/chat-web/index.html touched (build id 78a1381687 re-stamp + sw.js, no DOM/hook change). Pin assertions re-verified green (161/161) in this change; no assertion change required.

/**
 * SET-06 guard — Settings ▸ AI Assistant tab (email/calendar intelligence).
 *
 * Locks three real defects fixed this pass, each with a test that fails on the
 * pre-fix code:
 *
 *   D1  `disconnectAIEmail()` called `YOY.oauthDisconnect()`, a method that
 *       does not exist on the flat YOY bridge (that name only ever lived on
 *       window.electronAPI.emailMemory / YOY.emailMemory). The call threw a
 *       TypeError, so tokens were never revoked, `aiSaveSettings({email:
 *       {disconnected:true}})` never ran, and the card never hid. The
 *       "disconnect" silently did nothing while telling the user it errored.
 *   D2  `#ai-email-trust-section` ships with style="display:none" in
 *       index.html ("hidden until email connected") but no code ever turned it
 *       back on — the four trust-level controls, trusted-sender list, voice
 *       learning and activity log were unreachable even with email connected.
 *   D3  `disconnectAICalendar()` only wrote cfg.aiAssistant.calendar.disconnected
 *       — a flag no backend module reads — so calendar credentials survived a
 *       button that promised "remove calendar access".
 *
 * Plus a bridge-parity test: every `YOY.<fn>(...)` the tab calls must exist on
 * the real preload bridge, so the next rename in preload.js fails here instead
 * of silently no-oping a settings control.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";
import Module from "module";
import { JSDOM } from "jsdom";

const ROOT = process.cwd();
const TAB_REL = "src/renderer/js/ai-assistant-tab.js";
/** Single owner for "read a repo file as utf8" — ROOT joining happens here only. */
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const TAB_SRC = readSrc(TAB_REL);
const HTML = readSrc("src/renderer/index.html");

/** Real markup for just the AI Assistant settings panel. */
function aiTabMarkup() {
  const anchor = HTML.indexOf('id="content-ai-assistant"');
  if (anchor < 0) throw new Error("content-ai-assistant panel missing from index.html");
  const divStart = HTML.lastIndexOf("<div", anchor);
  const endComment = "<!-- /content-ai-assistant -->";
  const end = HTML.indexOf(endComment, anchor);
  if (end < 0) throw new Error("/content-ai-assistant marker missing from index.html");
  return HTML.slice(divStart, end + endComment.length);
}

/**
 * Boot the tab script in a fresh jsdom with a stubbed bridge.
 * @param {object} opts
 * @param {boolean} opts.emailConnected
 * @param {Array}   opts.integrations  result of YOY.listIntegrations()
 */
function bootTab({ emailConnected = true, integrations = [], confirmAnswer = true } = {}) {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'>" + aiTabMarkup() + "</div></body></html>");
  const calls = [];
  const YOY = {
    getConfig: async () => ({
      integrations: { email: { connected: emailConnected }, calendar: { connected: false } },
      connectors: {},
    }),
    aiGetSettings: async () => ({ success: true, settings: {} }),
    aiSaveSettings: async (s) => {
      calls.push({ fn: "aiSaveSettings", arg: s });
      return { success: true };
    },
    aiGetTrustLevel: async () => ({ success: true, level: "draft-only", totalApprovedSends: 0 }),
    aiSetTrustLevel: async (l) => {
      calls.push({ fn: "aiSetTrustLevel", arg: l });
      return { success: true };
    },
    aiGetTrustedSenders: async () => ({ success: true, senders: [{ email: "a@b.com" }] }),
    aiAddTrustedSender: async () => ({ success: true }),
    aiRemoveTrustedSender: async () => ({ success: true }),
    aiGetVoiceProfile: async () => ({ success: true, profile: null }),
    aiLearnVoice: async () => ({ success: true, sampleCount: 1 }),
    aiGetActivityLog: async () => ({ success: true, stats: {} }),
    onAiAssistantEvent: () => {},
    listIntegrations: async () => integrations,
    disconnectIntegration: async (id) => {
      calls.push({ fn: "disconnectIntegration", arg: id });
      return { success: true };
    },
    emailMemory: {
      oauthDisconnect: async () => {
        calls.push({ fn: "oauthDisconnect" });
        return { success: true };
      },
    },
    // deliberately absent: oauthDisconnect (the pre-fix call site)
  };

  const sandbox = {
    document: dom.window.document,
    window: dom.window,
    YOY,
    console,
    setTimeout,
    clearTimeout,
    parseInt,
    _yoyConfirm: async () => confirmAnswer,
    _showModal: () => {},
    loadProactiveTasks: undefined,
  };
  dom.window.YOY = YOY;
  dom.window._yoyConfirm = sandbox._yoyConfirm;
  vm.createContext(sandbox);
  vm.runInContext(TAB_SRC, sandbox, { filename: TAB_REL });
  return { dom, doc: dom.window.document, sandbox, calls, YOY };
}

const el = (doc, id) => doc.getElementById(id);

/** Single owner for "read a panel element's inline display". Ten call sites used
 *  to hand-spell `el(doc, id).style.display`; one drifted copy would compare a
 *  different element and still pass. */
const displayOf = (doc, id) => el(doc, id).style.display;

/** Single owner for "which bridge fns the tab called, in order". */
const calledFns = (calls) => calls.map((c) => c.fn);

/** Single owner for "capture the tab's bounded failure trail from a booted
 *  sandbox". A throwing console is a real failure mode (devtools closed), so
 *  `onWarn` lets a test model that instead of re-spelling the harness. */
function captureTrail(sandbox, onWarn) {
  const lines = [];
  sandbox.console = Object.assign({}, console, {
    warn: (...a) => {
      lines.push(a.join(" "));
      if (onWarn) onWarn();
    },
  });
  return { lines, text: () => lines.join("\n") };
}

/** Single owner for the "email CTA must not route to Channels" pin. The two
 *  quote dialects were hand-spelled at four sites, so missing one left half the
 *  markup unguarded while the suite stayed green. */
function expectNoChannelsRoute(text, label) {
  expect(text, label).not.toContain("showTab('channels')");
  expect(text, label).not.toContain('showTab("channels")');
}

describe("SET-06 AI Assistant tab — trust section reachability (D2)", () => {
  it("reveals #ai-email-trust-section when email is connected", async () => {
    const { doc, sandbox } = bootTab({ emailConnected: true });
    expect(displayOf(doc, "ai-email-trust-section")).toBe("none");
    await sandbox.loadAIAssistantTab();
    expect(displayOf(doc, "ai-email-intelligence-card")).toBe("block");
    expect(displayOf(doc, "ai-email-trust-section")).toBe("block");
  });

  it("keeps the trust section hidden when email is not connected", async () => {
    const { doc, sandbox } = bootTab({ emailConnected: false });
    await sandbox.loadAIAssistantTab();
    expect(displayOf(doc, "ai-email-trust-section")).toBe("none");
    expect(displayOf(doc, "ai-email-intelligence-card")).toBe("none");
  });
});

describe("SET-06 AI Assistant tab — email disconnect (D1)", () => {
  it("revokes via the emailMemory bridge, saves the flag, and tears the cards down", async () => {
    const { doc, sandbox, calls } = bootTab({ emailConnected: true });
    await sandbox.loadAIAssistantTab();
    expect(displayOf(doc, "ai-email-trust-section")).toBe("block");

    await sandbox.disconnectAIEmail();

    expect(calledFns(calls)).toContain("oauthDisconnect");
    const save = calls.find((c) => c.fn === "aiSaveSettings");
    expect(save?.arg?.email?.disconnected).toBe(true);
    expect(displayOf(doc, "ai-email-intelligence-card")).toBe("none");
    expect(displayOf(doc, "ai-email-trust-section")).toBe("none");
    expect(displayOf(doc, "ai-onboarding-banner")).toBe("block");
  });

  it("refuses to claim success when the bridge is missing (no silent no-op)", async () => {
    const { sandbox, calls } = bootTab({ emailConnected: true });
    sandbox.YOY.emailMemory = undefined;
    await sandbox.disconnectAIEmail();
    expect(calledFns(calls)).not.toContain("aiSaveSettings");
  });

  it("does nothing when the user cancels the confirm", async () => {
    const { sandbox, calls } = bootTab({ emailConnected: true, confirmAnswer: false });
    await sandbox.disconnectAIEmail();
    expect(calls).toHaveLength(0);
  });
});

describe("SET-06 AI Assistant tab — calendar disconnect (D3)", () => {
  it("disconnects the real calendar connectors, not just a dead config flag", async () => {
    const { doc, sandbox, calls } = bootTab({
      emailConnected: true,
      integrations: [
        { id: "google-calendar", connected: true },
        { id: "gmail", connected: true },
        { id: "caldav", connected: false },
      ],
    });
    await sandbox.disconnectAICalendar();

    const revoked = calls.filter((c) => c.fn === "disconnectIntegration").map((c) => c.arg);
    expect(revoked).toEqual(["google-calendar"]); // gmail is not a calendar, caldav not connected
    expect(calls.some((c) => c.fn === "aiSaveSettings")).toBe(true);
    expect(displayOf(doc, "ai-calendar-intelligence-card")).toBe("none");
  });

  it("does not throw when the integration bridge is unavailable", async () => {
    const { sandbox } = bootTab({ emailConnected: true });
    sandbox.YOY.listIntegrations = undefined;
    sandbox.YOY.disconnectIntegration = undefined;
    await expect(sandbox.disconnectAICalendar()).resolves.toBeUndefined();
  });
});

describe("SET-06 AI Assistant tab — preload bridge parity", () => {
  it("every YOY.<method> the tab calls exists on the real bridge", () => {
    const used = new Set();
    for (const m of TAB_SRC.matchAll(/YOY\s*\??\.\s*([a-zA-Z_$][\w$]*)\s*\(/g)) used.add(m[1]);
    expect(used.size).toBeGreaterThan(5);

    const bridges = loadRealPreloadBridge();
    const YOY = bridges.YOY || {};
    const missing = [...used].filter((fn) => typeof YOY[fn] !== "function");
    expect(missing, "bridge methods the tab calls but preload does not expose: " + missing.join(", ")).toEqual([]);
  });
});

/** Load src/preload.js with a stub `electron` and return every exposed bridge. */
function loadRealPreloadBridge() {
  const exposed = {};
  const stub = {
    contextBridge: { exposeInMainWorld: (key, obj) => (exposed[key] = obj) },
    ipcRenderer: { invoke: async () => ({ success: true }), send: () => {}, on: () => {}, removeListener: () => {} },
    webUtils: { getPathForFile: () => "" },
    shell: { openExternal: async () => {} },
  };

  const FILENAME = "\0electron-stub";
  const PRELOAD = path.join(ROOT, "src", "preload.js");
  // A warm cache entry means preload.js never re-runs exposeInMainWorld, so the
  // parity assertion below would report "bridge does not expose X" for every
  // method. Bust the entry BEFORE the require; the finally block re-busts.
  delete require.cache[PRELOAD];
  const origResolve = Module._resolveFilename;
  const prevCache = require.cache[FILENAME];
  Module._resolveFilename = function (request, ...rest) {
    if (request === "electron") return FILENAME;
    return origResolve.call(this, request, ...rest);
  };
  require.cache[FILENAME] = { id: FILENAME, filename: FILENAME, loaded: true, exports: stub };
  const cwd = process.cwd();
  try {
    process.chdir(path.dirname(PRELOAD));
    require(PRELOAD);
  } finally {
    process.chdir(cwd);
    Module._resolveFilename = origResolve;
    delete require.cache[PRELOAD];
    if (prevCache) require.cache[FILENAME] = prevCache;
    else delete require.cache[FILENAME];
  }
  return exposed;
}

// ─────────────────────────────────────────────────────────────────────────────
// W1109 — bounded failure trail (silent-catch sweep)
// ─────────────────────────────────────────────────────────────────────────────
describe("W1109 AI Assistant tab — bounded failure trail", () => {
  const CODES = [
    "ai_assistant_proactive_tasks",
    "ai_assistant_approval_check",
    "ai_assistant_set_trust",
    "ai_assistant_learn_voice",
    "ai_assistant_add_sender",
    "ai_assistant_remove_sender",
    "ai_assistant_activity_log",
    "ai_assistant_disconnect_email",
    "ai_assistant_disconnect_calendar",
  ];

  it("wires every previously-silent catch site through logError (source pin)", () => {
    for (const code of CODES) {
      expect(TAB_SRC, "missing failure code: " + code).toContain('logError("' + code + '",');
    }
    // No bare `catch {…}` / `catch (e) { }` may survive in the tab.
    expect(TAB_SRC).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
  });

  it("dedupes by code and reports name/code only — never err.message", () => {
    const { sandbox } = bootTab({ emailConnected: true });
    const { lines } = captureTrail(sandbox);

    const err = new TypeError("EACCES /Users/boss/secret/token-abc");
    err.code = "EACCES";
    sandbox.logError("pin_dedupe", err);
    sandbox.logError("pin_dedupe", err);
    sandbox.logError("pin_dedupe", err);

    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("pin_dedupe");
    expect(lines[0]).toContain("TypeError");
    expect(lines[0]).toContain("EACCES");
    expect(lines[0]).not.toContain("/Users/boss/secret");
    expect(lines[0]).not.toContain("token-abc");
  });

  it("caps distinct codes and never throws when the console itself throws", () => {
    const { sandbox } = bootTab({ emailConnected: true });
    const { lines: seen } = captureTrail(sandbox, () => {
      throw new Error("devtools closed");
    });

    expect(() => sandbox.logError("pin_boom", new Error("x"))).not.toThrow();
    for (let i = 0; i < 20; i += 1) sandbox.logError("pin_cap_" + i, new Error("x"));
    // first code + at most 11 more distinct codes; the throwing console is
    // counted by the guard, so the process must still be alive here.
    expect(seen.length).toBeLessThanOrEqual(12);
  });

  it("routes a real failing bridge call into the trail", async () => {
    const { sandbox, YOY } = bootTab({ emailConnected: true });
    const { text } = captureTrail(sandbox);
    YOY.aiSetTrustLevel = async () => {
      throw Object.assign(new TypeError("boom /Users/boss/secret"), { code: "EIO" });
    };

    await sandbox.setTrustLevel("draft-only");

    expect(text()).toContain("ai_assistant_set_trust");
    expect(text()).toContain("TypeError");
    expect(text()).not.toContain("/Users/boss/secret");
  });
});

/**
 * SET-06b guard — email CTA routing (2026-11-11 fix, PR #1754).
 *
 * The AI Assistant tab's email CTA used to call showTab('channels') — the
 * Telegram/WhatsApp surface — which is a dead end for email setup: the Gmail
 * connect flow lives under Extensions ▸ "Email, Calendar & Cloud Drive".
 * These pins lock the routing so a future refactor can't quietly send the user
 * back to the Channels dead end (guard-drift re-anchor for src/renderer/
 * index.html touched in the same change).
 */
describe("SET-06b AI Assistant email CTA routes to the email connect flow", () => {
  const UTILS_SRC = readSrc("src/renderer/js/ui-utilities.js");
  const AI_TAB_SRC = readSrc(TAB_REL);
  const panel = aiTabMarkup();

  it("no AI Assistant email CTA points at the Channels tab any more", () => {
    expectNoChannelsRoute(panel, "AI Assistant panel markup");
  });

  it("every email CTA in the panel calls goToEmailConnect()", () => {
    const ctas =
      panel.match(
        /<a\b[^>]*data-i18n="asst_connect_your_email"[^>]*>|<button\b[^>]*data-i18n="asst_connect_your_email"[^>]*>/g,
      ) || [];
    // inline link + the secondary "unlock" button
    expect(ctas.length).toBeGreaterThanOrEqual(2);
    for (const tag of ctas) {
      expect(tag).toContain("goToEmailConnect()");
      expectNoChannelsRoute(tag, "email CTA: " + tag);
    }
  });

  it("goToEmailConnect exists on the page and opens the working email wizard", () => {
    expect(UTILS_SRC).toContain("function goToEmailConnect()");
    expect(UTILS_SRC).toContain("window.goToEmailConnect = goToEmailConnect;");
    const body = UTILS_SRC.slice(UTILS_SRC.indexOf("function goToEmailConnect()"));
    const fn = body.slice(0, body.indexOf("window.goToEmailConnect"));
    expectNoChannelsRoute(fn, "goToEmailConnect body");
    // 2026-12-19: the old target — the Extensions "Gmail" row — runs a Google
    // OAuth that only grants identity scopes and can never read mail, so it
    // showed "connected" over an empty mailbox. The CTA must now open the email
    // wizard (App Password → IMAP/SMTP), which works for every provider.
    expect(fn).toContain("renderEmailWizardStep1");
    expect(fn).not.toContain(".ext-native-row");
    // and must never point users back at the identity-only OAuth button
    expect(fn).not.toMatch(/startGoogleOAuthFlow|oauth\.connect/);
  });

  it("the last-loaded CTA and the AI-tab copy agree (no dead-end override)", () => {
    // ui-utilities.js is the LAST script to define window.goToEmailConnect, so
    // whatever it says is what the button does. Both copies must open the wizard.
    const tab = AI_TAB_SRC.slice(AI_TAB_SRC.indexOf("window.goToEmailConnect"));
    expect(tab).toContain("renderEmailWizardStep1");
  });

  it("email-connected is read from every truth source the wizard writes to", () => {
    const body = AI_TAB_SRC.slice(0, AI_TAB_SRC.indexOf("function _applySettingsToUI"));
    // wizard persists here (auto-detected + manual IMAP paths)
    expect(body).toContain("cfg?.connectors?.email?.connected");
    // legacy location kept for older configs
    expect(body).toContain("cfg?.integrations?.email?.connected");
    // what the proactive digest actually reads — UI and digest must agree
    expect(body).toContain("emailAccountsList(");
  });
});
