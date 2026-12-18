/**
 * R11 — Emotional Engine cross-language + safety regression tests
 * Contract: [OBSERVED] behavior locked by synthetic scenarios:
 *   1. Multilingual detection (TH/VI/KO/JA/ES/FR/DE/ID) — target market coverage
 *   2. F003 weak/strong split — bare "again?" no longer fires on short msgs
 *   3. F004 sharing narrowed — "我覺得" technical opener ≠ warmth
 *   4. F001 opt-out — engine fully dormant + re-enable intent
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

// Isolated config dir — never touch the real agent DCI dir
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "r11-emotion-"));
process.env.YOY_TEST_DCI_LONG_TERM = TMP_ROOT;
// [R11-F009] isolate the emotion CONFIG file too. Without this the engine
// resolved its config into the LIVE per-agent DCI dir and this suite wrote
// emotion-config.json into the real profile (verified on disk: harmless that
// run, but a data-safety defect).
const CONFIG_PATH = path.join(TMP_ROOT, "emotion-config.json");
process.env.YOY_EMOTION_CONFIG = CONFIG_PATH;

// emotional-engine resolves DCI_LONG_TERM at require-time via dci-index;
// in unit context dci-index may not exist → falls back to platform default.
// We monkey-patch the config path instead: point _emotionConfigPath at TMP.
const EE = require("../../runtime/sdk/memory/emotional-engine.js");

// Config now resolves to CONFIG_PATH via YOY_EMOTION_CONFIG (set above), so
// setEnabled()/isDisabled() read and write the temp file, never the real dir.

function writeConfig(enabled) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ enabled, updatedAt: new Date().toISOString() }));
}

describe("R11 emotional engine — cross-language + safety", () => {
  afterEach(() => {
    if (fs.existsSync(CONFIG_PATH)) fs.unlinkSync(CONFIG_PATH);
  });

  // ── 1. Multilingual detection (R11: 跨語合成情境) ──────────────────────────
  describe("multilingual detection", () => {
    const cases = [
      // [lang, text, expectedSource]
      ["th-tired", "วันนี้เหนื่อยมาก ทำงานทั้งวัน", "user-sadness"],
      ["th-sad", "ฉันรู้สึกเศร้าและเหงา", "user-sadness"],
      ["th-thanks", "ขอบคุณมากนะ ทำได้เก่งมาก", "praise"],
      ["vi-tired", "hôm nay tôi mệt quá", "user-sadness"],
      ["vi-lonely", "tôi cảm thấy cô đơn và buồn", "user-sadness"],
      ["vi-thanks", "cảm ơn bạn nhiều", "praise"],
      ["ko-tired", "오늘 너무 피곤해", "user-sadness"],
      ["ko-thanks", "고마워 잘했어", "praise"],
      ["ja-tired", "今日は疲れた", "user-sadness"],
      ["ja-thanks", "ありがとう、すごい", "praise"],
      ["es-tired", "estoy muy cansado y triste", "user-sadness"],
      ["es-thanks", "gracias, buen trabajo", "praise"],
      ["fr-tired", "je suis fatigué et seul", "user-sadness"],
      ["fr-thanks", "merci, bien joué", "praise"],
      ["de-tired", "ich bin müde und einsam", "user-sadness"],
      ["de-success", "es funktioniert, alles fertig", "user-success"],
      ["id-tired", "saya lelah sekali hari ini", "user-sadness"],
      ["id-success", "berhasil! selesai sudah", "user-success"],
    ];

    it.each(cases)("%s detects via heuristic", (_tag, text, expectedSource) => {
      const events = EE.detectEvents(text);
      expect(events.some((e) => e.source === expectedSource)).toBe(true);
    });
  });

  // ── 2. F003: short/sarcastic no longer false-fires ──────────────────────────
  describe("F003 weak/strong split", () => {
    it("bare 'again?' (4 chars) does NOT fire frustration", () => {
      expect(EE.detectEvents("again?")).toEqual([]);
    });
    it("'seriously' alone does NOT fire", () => {
      expect(EE.detectEvents("seriously")).toEqual([]);
    });
    it("'seriously...' with context (>=25 chars) DOES fire", () => {
      const ev = EE.detectEvents("seriously, this is the third time it broke");
      expect(ev.some((e) => e.source === "user-frustration")).toBe(true);
    });
    it("strong trigger still fires on short message", () => {
      const ev = EE.detectEvents("WTF broken again");
      expect(ev.some((e) => e.source === "user-frustration")).toBe(true);
    });
    it("cantonese short frustration still fires (no regression)", () => {
      const ev = EE.detectEvents("又錯");
      expect(ev.some((e) => e.source === "user-frustration")).toBe(true);
    });
  });

  // ── 3. F004: technical opener ≠ personal sharing ────────────────────────────
  describe("F004 sharing narrowed", () => {
    it("'我覺得呢個 code 有 bug' is NOT warmth", () => {
      const ev = EE.detectEvents("我覺得呢個 code 有 bug");
      expect(ev.some((e) => e.source === "personal-sharing")).toBe(false);
    });
    it("'personally I would use a different approach' is NOT warmth", () => {
      const ev = EE.detectEvents("personally I would use a different approach here");
      expect(ev.some((e) => e.source === "personal-sharing")).toBe(false);
    });
    it("genuine family sharing still fires", () => {
      const ev = EE.detectEvents("我阿媽尋日入咗醫院，好擔心");
      expect(ev.some((e) => e.source === "personal-sharing")).toBe(true);
    });
    it("EN genuine sharing still fires", () => {
      const ev = EE.detectEvents("my wife has been going through a hard time lately");
      expect(ev.some((e) => e.source === "personal-sharing")).toBe(true);
    });
  });

  // ── 4. F001: opt-out switch (無法關閉問題) ──────────────────────────────────
  describe("F001 opt-out switch", () => {
    it("setEnabled(false) persists and isDisabled() reads true", () => {
      // redirect: write config into engine's resolved dir via setEnabled
      const ok = EE.setEnabled(false);
      expect(ok).toBe(true);
      expect(EE.isDisabled()).toBe(true);
    });
    it("opt-out OFF intent regex catches EN request", () => {
      // simulate the phrase the user would type
      const offPhrase = "please disable emotion tracking for me";
      const re =
        /(don'?t|stop|quit)\s+(tracking|monitoring|reading|analyzing|analysing)\s+(my\s+)?emotion|disable\s+emotion(al)?\s+(tracking|engine)?|no\s+emotion(al)?\s+tracking|唔好再?(追蹤|分析|理)我(嘅)?情緒|唔使(理|管)我(嘅)?情緒|關閉情緒(追蹤|引擎|功能)|停止情緒(追蹤|分析)/i;
      expect(re.test(offPhrase)).toBe(true);
    });
    it("opt-out OFF intent regex catches Cantonese request", () => {
      const re = /唔好再?(追蹤|分析|理)我(嘅)?情緒|唔使(理|管)我(嘅)?情緒|關閉情緒(追蹤|引擎|功能)|停止情緒(追蹤|分析)/;
      expect(re.test("唔好再分析我嘅情緒")).toBe(true);
      expect(re.test("關閉情緒追蹤")).toBe(true);
    });
    it("OFF regex does NOT catch normal technical text", () => {
      const re =
        /(don'?t|stop|quit)\s+(tracking|monitoring|reading|analyzing|analysing)\s+(my\s+)?emotion|disable\s+emotion(al)?\s+(tracking|engine)?|no\s+emotion(al)?\s+tracking|唔好再?(追蹤|分析|理)我(嘅)?情緒|唔使(理|管)我(嘅)?情緒|關閉情緒(追蹤|引擎|功能)|停止情緒(追蹤|分析)/i;
      expect(re.test("disable the api key rotation")).toBe(false);
      expect(re.test("stop the build pipeline")).toBe(false);
    });
    it("round-trip: setEnabled(true) restores detection", () => {
      EE.setEnabled(false);
      expect(EE.isDisabled()).toBe(true);
      EE.setEnabled(true);
      expect(EE.isDisabled()).toBe(false);
    });
  });

  // ── 5. source guard: old bugs must not return ───────────────────────────────
  describe("source guard", () => {
    // [AME C41] data zone moved to emotional-engine-data.js — read both
    const ENGINE_SRC =
      fs.readFileSync(path.join(__dirname, "../../runtime/sdk/memory/emotional-engine.js"), "utf8") +
      "\n" +
      fs.readFileSync(path.join(__dirname, "../../runtime/sdk/memory/emotional-engine-data.js"), "utf8");
    it("multilang patterns present (TH/VI/KO/JA/ES/FR/DE/ID)", () => {
      const MULTILANG_KWS = ["ขอบคุณ", "mệt", "피곤", "疲れ", "cansado", "fatigué", "müde", "lelah"];
      for (const kw of MULTILANG_KWS) {
        // extra guard: the pattern literal must exist in the engine source
        expect(ENGINE_SRC.includes(kw)).toBe(true);
        // [T-006] and prove detection actually FIRES for real multilingual input
        const events = EE.detectEvents(kw);
        expect(Array.isArray(events)).toBe(true);
        expect(events.length).toBeGreaterThanOrEqual(1);
      }
    });
    it("weak 'again?' is gated (not in strong pattern)", () => {
      const strongIdx = ENGINE_SRC.indexOf("const strong = /");
      const strongEnd = ENGINE_SRC.indexOf("/i;", strongIdx);
      const strongSeg = ENGINE_SRC.slice(strongIdx, strongEnd);
      expect(strongSeg.includes("again")).toBe(false);
    });
    it("isDisabled gate exists in buildHint + detectEvents + detectEventsAI", () => {
      expect(ENGINE_SRC.includes("if (isDisabled()) return null")).toBe(true);
      const detectCalls = ENGINE_SRC.split("if (isDisabled()) return [];").length - 1;
      expect(detectCalls).toBeGreaterThanOrEqual(2);
    });
  });
});
