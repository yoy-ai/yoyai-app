"use strict";
/**
 * Behaviour-lock tests — card button labels follow the user's language.
 *
 * WHY [2026-12-24]: every Telegram action card shipped English-only buttons
 * ("Reply" / "Always reply" / "Approve" / "Allow once" …). A user whose
 * personality.langPrimary is zh-HK / ja / es got a reply in their language but
 * had to read the BUTTONS in English — the one place they must understand.
 *
 * Locks:
 *   • English default is byte-identical to the old strings (no regression)
 *   • config.personality.langPrimary drives the labels (live read)
 *   • both card families (email reply card + consent card) use the labels
 *   • every shipped language has a complete, non-empty label set
 *   • unknown language → English fallback (never blank buttons)
 */

const path = require("path");
const os = require("os");
const fs = require("fs");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-card-labels-"));
process.env.YOY_DATA_DIR = TMP;

/** Write system/config.json into the sandbox data dir. */
function writeConfig(cfg) {
  const dir = path.join(TMP, "system");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(cfg));
}

/** Remove the sandbox config (so readConfig() returns {}). */
function clearConfig() {
  const f = path.join(TMP, "system", "config.json");
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

const { cardLabels, getCardLang, resolveLang, LABELS } = require("../../runtime/card-labels");
const rc = require("../../email/reply-card");
const tc = require("../../chatroom/telegram-consent");

/** Flatten inline_keyboard → array of button objects. */
function flat(kb) {
  return (kb.inline_keyboard || []).reduce((a, row) => a.concat(row), []);
}

describe("card labels — language resolution", () => {
  test("English default: labels are identical to the legacy strings", () => {
    clearConfig();
    const L = cardLabels("en");
    expect(L.reply).toBe("✍️ Reply");
    expect(L.alwaysReply).toBe("🔁 Always reply");
    expect(L.notNeeded).toBe("🚫 Not needed");
    expect(L.send).toBe("✅ Send");
    expect(L.discard).toBe("🗑 Discard");
    expect(L.approve).toBe("✅ Approve");
    expect(L.deny).toBe("❌ Deny");
    expect(L.alwaysAllow).toBe("✅ Always allow");
    expect(L.allowOnce).toBe("☑️ Allow once");
    expect(L.notNow).toBe("❌ Not now");
    expect(L.approved).toBe("✅ Approved");
    expect(L.denied).toBe("❌ Denied");
  });

  test("exact language codes resolve to themselves (all 23 shipped codes)", () => {
    const codes = [
      "ar",
      "de",
      "en",
      "es",
      "fil",
      "fr",
      "hi",
      "id",
      "it",
      "ja",
      "ko",
      "ms",
      "nl",
      "pl",
      "pt",
      "ru",
      "th",
      "tr",
      "uk",
      "vi",
      "zh-CN",
      "zh-HK",
      "zh-TW",
    ];
    for (const c of codes) expect(resolveLang(c)).toBe(c);
  });

  test("regional/base variants fall back correctly", () => {
    expect(resolveLang("zh-hk")).toBe("zh-HK"); // case-insensitive
    expect(resolveLang("en-AU")).toBe("en");
    expect(resolveLang("pt-BR")).toBe("pt");
    expect(resolveLang("ja-JP")).toBe("ja");
    expect(resolveLang("zh")).toBe("en"); // ambiguous bare zh → safe default
    expect(resolveLang("xx-YY")).toBe("en"); // unknown → English
    expect(resolveLang("")).toBe("en");
    expect(resolveLang(undefined)).toBe("en");
  });

  test("every language has all 12 labels, non-empty, and distinct from English", () => {
    const keys = Object.keys(LABELS.en);
    for (const [code, set] of Object.entries(LABELS)) {
      for (const k of keys) {
        expect(typeof set[k]).toBe("string");
        expect(set[k].length).toBeGreaterThan(0);
      }
      if (code !== "en") {
        // At least one label must differ from English (translated, not copied).
        expect(keys.some((k) => set[k] !== LABELS.en[k])).toBe(true);
      }
    }
  });
});

describe("card labels — config-driven (live read of personality.langPrimary)", () => {
  afterEach(() => clearConfig());

  test("zh-HK config → Cantonese labels, and getCardLang returns the code", () => {
    writeConfig({ personality: { langPrimary: "zh-HK" } });
    expect(getCardLang()).toBe("zh-HK");
    const L = cardLabels();
    expect(L.reply).toBe("✍️ 回覆");
    expect(L.send).toBe("✅ 發送");
    expect(L.discard).toBe("🗑 丟棄");
  });

  test("ja config → Japanese labels", () => {
    writeConfig({ personality: { langPrimary: "ja" } });
    const L = cardLabels();
    expect(L.reply).toBe("✍️ 返信");
    expect(L.approve).toBe("✅ 承認");
  });

  test("no config → English (never blank)", () => {
    clearConfig();
    const L = cardLabels();
    expect(L.reply).toBe("✍️ Reply");
    expect(L.approve).toBe("✅ Approve");
  });
});

describe("card labels — keyboards actually use them", () => {
  afterEach(() => clearConfig());

  test("email reply card: Reply / Not needed in zh-HK (no Always reply)", () => {
    writeConfig({ personality: { langPrimary: "zh-HK" } });
    const btns = flat(rc.buildEmailReplyKeyboard("abc123"));
    const texts = btns.map((b) => b.text);
    expect(texts).toContain("✍️ 回覆");
    // [Boss 2026-12-24] Always reply is NOT offered — meaning too ambiguous, not mature.
    expect(texts).not.toContain("🔁 以後自動回覆");
    expect(texts).toContain("🚫 唔需要回覆");
    // callback_data untouched — the verb letters are what the handler reads
    expect(btns.map((b) => b.callback_data)).toEqual(["yoye:r:abc123", "yoye:s:abc123"]);
  });

  test("email draft keyboard: Send / Discard in zh-HK", () => {
    writeConfig({ personality: { langPrimary: "zh-HK" } });
    const btns = flat(rc.buildDraftKeyboard("abc123"));
    // [Boss 2026-12-24] one draft at a time: Send / Not now, then Edit / Next.
    expect(btns.map((b) => b.text)).toEqual(["✅ 發送", "🗑 丟棄", "✏️ 改", "⏭ 下一個"]);
    expect(btns.map((b) => b.callback_data)).toEqual([
      "yoye:y:abc123",
      "yoye:x:abc123",
      "yoye:e:abc123",
      "yoye:n:abc123",
    ]);
  });

  test("consent card: Approve / Deny in zh-HK", () => {
    writeConfig({ personality: { langPrimary: "zh-HK" } });
    const btns = flat(tc.buildConsentKeyboard("abcd1234"));
    expect(btns.map((b) => b.text)).toEqual(["✅ 批准", "❌ 拒絕"]);
  });

  test("site consent card: Always allow / Allow once / Not now in zh-HK", () => {
    writeConfig({ personality: { langPrimary: "zh-HK" } });
    const btns = flat(tc.buildSiteConsentKeyboard("abcd1234"));
    expect(btns.map((b) => b.text)).toEqual(["✅ 永遠允許", "☑️ 只允許一次", "❌ 暫時唔好"]);
  });

  test("consent resolved keyboard: Approved / Denied in zh-HK", () => {
    writeConfig({ personality: { langPrimary: "zh-HK" } });
    expect(flat(tc.buildResolvedKeyboard(true))[0].text).toBe("✅ 已批准");
    expect(flat(tc.buildResolvedKeyboard(false))[0].text).toBe("❌ 已拒絕");
  });

  test("English default keeps the legacy labels (no regression)", () => {
    clearConfig();
    const btns = flat(rc.buildEmailReplyKeyboard("x1"));
    expect(btns.map((b) => b.text)).toEqual(["✍️ Reply", "🚫 Not needed"]);
    expect(flat(tc.buildConsentKeyboard("x1")).map((b) => b.text)).toEqual(["✅ Approve", "❌ Deny"]);
  });
});
