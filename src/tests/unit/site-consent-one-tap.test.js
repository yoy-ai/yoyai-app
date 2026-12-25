/**
 * PER-SITE one-tap consent — Always allow / Allow once / Not now.
 *
 * Boss directive (2026-12-13): approving use of the user's real browser profile
 * must be ONE TAP per website, and "Allow once" must not persist. Before this
 * change the per-site gate only emitted a TEXT hint ("ask the user ONCE") — the
 * agent had to type a question and parse a reply, and "once" was unreachable by tap.
 *
 * PINNED INVARIANTS
 *   1. A site prompt's callback_data parses to approve | once | deny.
 *   2. A site tap writes into site-consent-store (always / once / deny) and NEVER
 *      into the global grant file (that is the 2-scope browser-profile grant).
 *   3. "once" is refused on a GLOBAL prompt (no such button, no such grant shape).
 *   4. The global two-way keyboard stays byte-identical (pinned #3959 contract).
 *   5. The scope key is normalised through the store's own originKey, so the
 *      scope and the stored decision key can never diverge.
 */
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import os from "os";
import path from "path";
import fs from "fs";

// Hermetic: card labels read config.personality.langPrimary via readConfig(),
// which otherwise falls back to the REAL user data dir — a developer whose own
// language is zh-HK would flip the byte-identical keyboard assertions. Point it
// at an empty sandbox before the module is required.
const _CARD_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "siteconsent-ot-data-"));
process.env.YOY_DATA_DIR = _CARD_DATA;

const consent = require("../../chatroom/telegram-consent.js");
const store = require("../../tools/site-consent-store.js");

let tmpDir;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "siteconsent-ot-"));
  process.env.YOY_CONSENT_GRANTS_PATH = path.join(tmpDir, "grants.json");
  consent._resetPending();
  // ORDER MATTERS: _resetForTests() nulls the cached path, so it must run BEFORE
  // pinning the tmp path — otherwise every test writes into the REAL user store.
  store._resetForTests();
  store._setStorePathForTests(path.join(tmpDir, "site-consent.json"));
});

afterEach(() => {
  consent._resetPending();
  delete process.env.YOY_CONSENT_GRANTS_PATH;
  store._resetForTests();
});

function fakeSender() {
  const sent = [];
  return {
    sent,
    sendWithKeyboard: async (text, markup) => {
      sent.push({ text, markup });
      return { ok: true };
    },
  };
}

function fakeCbq(id, tag, chatId = "555") {
  return { id: "cbq1", data: `yoyc:${tag}:${id}`, message: { chat: { id: chatId }, message_id: 9 } };
}

describe("per-site consent — one-tap prompt", () => {
  test("keyboard offers Always allow / Allow once / Not now", () => {
    const kb = consent.buildSiteConsentKeyboard("abcd1234");
    const flat = kb.inline_keyboard.flat().map((b) => `${b.text}|${b.callback_data}`);
    expect(flat.length).toBe(3);
    expect(flat.some((s) => s.includes("Always allow") && s.includes(":a:abcd1234"))).toBe(true);
    expect(flat.some((s) => s.includes("Allow once") && s.includes(":o:abcd1234"))).toBe(true);
    expect(flat.some((s) => s.includes("Not now") && s.includes(":d:abcd1234"))).toBe(true);
  });

  test("global two-way keyboard stays byte-identical", () => {
    expect(JSON.stringify(consent.buildConsentKeyboard("x1"))).toBe(
      JSON.stringify({
        inline_keyboard: [
          [
            { text: "✅ Approve", callback_data: "yoyc:a:x1" },
            { text: "❌ Deny", callback_data: "yoyc:d:x1" },
          ],
        ],
      }),
    );
  });

  test("callback_data parses the once tag", () => {
    expect(consent.parseCallbackData("yoyc:o:abc")).toEqual({ action: "once", id: "abc" });
    expect(consent.parseCallbackData("yoyc:a:abc")).toEqual({ action: "approve", id: "abc" });
    expect(consent.parseCallbackData("yoyc:d:abc")).toEqual({ action: "deny", id: "abc" });
  });

  test("siteScope normalises the URL through the store's originKey", () => {
    expect(consent.siteScope("https://GitHub.com/some/path")).toBe("site:https://github.com");
    // Bare host and full URL MUST converge — one site, one key.
    expect(consent.siteScope("github.com")).toBe("site:https://github.com");
    expect(consent.isSiteScope("site:https://github.com")).toBe(true);
    expect(consent.isSiteScope("browser-real-profile")).toBe(false);
    expect(consent.siteKeyFromScope("site:https://github.com")).toBe("https://github.com");
  });

  test("sendSiteConsentPrompt creates a pending prompt scoped to the site", async () => {
    const sender = fakeSender();
    const r = await consent.sendSiteConsentPrompt(sender, {
      site: "https://github.com/login",
      question: "Read my issues?",
      chatId: "555",
    });
    expect(r.ok).toBe(true);
    expect(r.site).toBe("https://github.com");
    expect(r.scope).toBe("site:https://github.com");
    expect(sender.sent.length).toBe(1);
    expect(sender.sent[0].text).toContain("github.com");
    expect(consent.getPending(r.id).scope).toBe("site:https://github.com");
  });

  test("TAP 'Always allow' writes always into site-consent-store, not the global grant file", async () => {
    const sender = fakeSender();
    const r = await consent.sendSiteConsentPrompt(sender, { site: "github.com", chatId: "555" });
    const res = consent.handleCallbackQuery(fakeCbq(r.id, "a"), { expectedChatId: "555" });
    expect(res.ok).toBe(true);
    expect(res.action).toBe("always");
    expect(res.site).toBe("https://github.com");
    expect(store.getDecision("https://github.com/").decision).toBe("always");
    // The global scope grant must NOT be touched by a site tap.
    expect(consent.hasGrant(consent.SCOPES.BROWSER_REAL_PROFILE)).toBe(false);
    expect(consent.hasGrant("site:https://github.com")).toBe(false);
  });

  test("TAP 'Allow once' is allowed exactly once, then re-asks", async () => {
    const sender = fakeSender();
    const r = await consent.sendSiteConsentPrompt(sender, { site: "github.com", chatId: "555" });
    const res = consent.handleCallbackQuery(fakeCbq(r.id, "o"), { expectedChatId: "555" });
    expect(res.ok).toBe(true);
    expect(res.action).toBe("once");
    const first = store.checkConsent("https://github.com/repo");
    expect(first.allowed).toBe(true);
    expect(first.reason).toBe("once");
    const second = store.checkConsent("https://github.com/repo");
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe("needs-consent");
  });

  test("TAP 'Not now' records deny and blocks escalation", async () => {
    const sender = fakeSender();
    const r = await consent.sendSiteConsentPrompt(sender, { site: "github.com", chatId: "555" });
    const res = consent.handleCallbackQuery(fakeCbq(r.id, "d"), { expectedChatId: "555" });
    expect(res.ok).toBe(true);
    expect(res.action).toBe("deny");
    const chk = store.checkConsent("https://github.com/");
    expect(chk.allowed).toBe(false);
    expect(chk.reason).toBe("denied");
  });

  test("a resolved site prompt cannot be re-tapped", async () => {
    const sender = fakeSender();
    const r = await consent.sendSiteConsentPrompt(sender, { site: "github.com", chatId: "555" });
    consent.handleCallbackQuery(fakeCbq(r.id, "a"), { expectedChatId: "555" });
    const again = consent.handleCallbackQuery(fakeCbq(r.id, "o"), { expectedChatId: "555" });
    expect(again.ok).toBe(false);
    expect(["CONSENT_ALREADY_RESOLVED", "UNKNOWN_CONSENT"]).toContain(again.code);
  });

  test("'once' is refused on a GLOBAL prompt (no such grant shape)", async () => {
    const sender = fakeSender();
    const r = await consent.sendConsentPrompt(sender, {
      scope: consent.SCOPES.BROWSER_REAL_PROFILE,
      question: "Use real profile?",
      chatId: "555",
    });
    const res = consent.handleCallbackQuery(fakeCbq(r.id, "o"), { expectedChatId: "555" });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ONCE_NOT_SUPPORTED");
    expect(consent.hasGrant(consent.SCOPES.BROWSER_REAL_PROFILE)).toBe(false);
  });

  test("a foreign chat cannot approve a site prompt", async () => {
    const sender = fakeSender();
    const r = await consent.sendSiteConsentPrompt(sender, { site: "github.com", chatId: "555" });
    const res = consent.handleCallbackQuery(fakeCbq(r.id, "a", "999"), { expectedChatId: "555" });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("UNAUTHORISED_CALLBACK");
    expect(store.getDecision("https://github.com/").decision).toBe(null);
  });
});
