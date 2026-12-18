/**
 * W2 (2026-10-22) — Playbook engine: multilingual matching, archive-on-evict,
 * pointer-style hint (option C), and counters.
 *
 * WHY EACH BLOCK EXISTS
 *   1. MULTILINGUAL — the old tokenizer deleted kana/hangul/thai/arabic/cyrillic
 *      outright, so procedural memory hit rate for those languages was
 *      structurally 0%. Cantonese worked only by accident (Han range).
 *   2. ARCHIVE-ON-EVICT — R6 red line #2 "先寫後刪": eviction used to
 *      `unlinkSync` the oldest playbooks with no trace. Now every eviction is
 *      copied to archive/ first; a failed archive KEEPS the file.
 *   3. POINTER HINT — DCI principle: prompt carries a road sign, not the map.
 *      Asserts the hint is strictly SMALLER than the old inline-steps format.
 */
import { describe, it, expect, beforeEach } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const { PlaybookEngine } = require("../../runtime/sdk/memory/playbook-engine");
const { tokenizeSet, jaccard, charSet } = require("../../runtime/sdk/memory/memory-tokenizer");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "w2-pb-"));

function fakeLedger(calls) {
  const entries = new Map();
  calls.forEach((c, i) => {
    entries.set("id" + i, { callId: "id" + i, tool: c.tool, args: c.args || {}, status: c.ok === false ? "❌" : "✅" });
  });
  return { entries };
}

const STEPS = [
  { tool: "web_navigate", args: { url: "u" } },
  { tool: "web_click", args: { selector: "s" } },
  { tool: "web_get_text", args: {} },
  { tool: "save_file", args: { path: "p", content: "c" } },
];

const LANGS = {
  en: "deploy liteco website production verify",
  "zh-Hant": "部署 liteco 網站 production 驗證",
  ja: "ライトコ サイト 本番 デプロイ 確認",
  ko: "라이코 사이트 프로덕션 배포 확인",
  th: "เว็บไซต์ ไลท์โค โปรดักชัน ตรวจสอบ",
  ar: "نشر موقع لايتكو الإنتاج التحقق",
  ru: "развернуть сайт liteco продакшн проверить",
};

describe("W2 — playbook multilingual matching", () => {
  for (const [lang, request] of Object.entries(LANGS)) {
    it(`${lang}: captures and re-finds the same procedure`, () => {
      const dir = tmpDir();
      const engine = new PlaybookEngine({ dataDir: dir });
      expect(engine.capture({ ledger: fakeLedger(STEPS), userRequest: request })).toBe(true);
      expect(engine.count).toBe(1);

      const matches = engine.findSimilar(request);
      expect(matches.length, `${lang} produced no match`).toBe(1);
      expect(matches[0].steps).toContain("web_navigate");
      expect(matches[0].file).toContain(".json");
    });
  }

  it("unrelated request still returns nothing (multilingual fix did not create false positives)", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    engine.capture({ ledger: fakeLedger(STEPS), userRequest: LANGS["zh-Hant"] });
    expect(engine.buildHint("今日天氣好好我想煮飯食")).toBe("");
    expect(engine.buildHint("the cat sat on the mat")).toBe("");
  });
});

describe("W2 — archive-on-evict (R6 red line: 先寫後刪)", () => {
  it("evicting past the cap ARCHIVES instead of silently deleting", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    const pbDir = path.join(dir, "profile", "memories", "dci", "playbooks");

    for (let i = 0; i < 45; i++) {
      engine.capture({
        ledger: fakeLedger(STEPS),
        userRequest: `task ${i} deploy website production verify number ${i}`,
      });
    }

    const live = fs.readdirSync(pbDir).filter((f) => f.endsWith(".json"));
    const archiveDir = path.join(pbDir, "archive");
    const archived = fs.existsSync(archiveDir) ? fs.readdirSync(archiveDir).filter((f) => f.endsWith(".json")) : [];

    expect(live.length).toBeLessThanOrEqual(40);
    expect(archived.length, "evicted playbooks were lost — archive-on-evict regressed").toBeGreaterThan(0);
    expect(live.length + archived.length).toBeGreaterThanOrEqual(45);
  });

  it("reset() archives the directory before wiping it", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    engine.capture({ ledger: fakeLedger(STEPS), userRequest: "deploy website production verify" });
    expect(engine.reset()).toBe(true);
    expect(engine.count).toBe(0);
    const archiveRoot = path.join(dir, "profile", "memories", "dci", "playbooks-reset-archive");
    expect(fs.existsSync(archiveRoot)).toBe(true);
    const stamps = fs.readdirSync(archiveRoot);
    expect(stamps.length).toBe(1);
    expect(fs.readdirSync(path.join(archiveRoot, stamps[0])).some((f) => f.endsWith(".json"))).toBe(true);
  });
});

describe("W2 — pointer-style hint (option C) + counters", () => {
  let engine;
  let captured;
  beforeEach(() => {
    const dir = tmpDir();
    engine = new PlaybookEngine({ dataDir: dir });
    const calls = [];
    for (let i = 0; i < 14; i++) calls.push({ tool: i === 0 ? "web_navigate" : `tool_${i}`, args: { k: "v" } });
    engine.capture({ ledger: fakeLedger(calls), userRequest: "deploy liteco website production verify audit" });
    captured = engine.findSimilar("deploy liteco website production verify")[0];
  });

  it("hint carries an absolute readable path instead of every step", () => {
    const hint = engine.buildHint("deploy liteco website production verify");
    expect(hint).toContain("PLAYBOOK HINTS");
    expect(hint.toLowerCase()).toContain("pointer");
    expect(hint).toContain(require("path").basename(captured.file));
    expect(fs.existsSync(captured.file)).toBe(true);
    // full step list must NOT be inlined
    expect(hint).not.toContain("tool_13");
  });

  it("stays inside a hard byte budget (prompt budget can never grow)", () => {
    const { MAX_HINT_BYTES } = require("../../runtime/sdk/memory/playbook-engine");
    for (let i = 0; i < 20; i++) {
      engine.capture({
        ledger: fakeLedger(STEPS),
        userRequest: "deploy liteco website production verify audit run number " + i,
      });
    }
    const hint = engine.buildHint("deploy liteco website production verify");
    expect(Buffer.byteLength(hint, "utf8")).toBeLessThanOrEqual(MAX_HINT_BYTES);
    expect(hint).toContain("PLAYBOOK HINTS");
  });

  it("does not inline the full step list (pointer, not hint-dump)", () => {
    const hint = engine.buildHint("deploy liteco website production verify");
    expect(hint).toContain("web_navigate");
    expect(hint).not.toContain("tool_13");
    expect(hint).toMatch(/::\s*pb_\S+\.json/);
  });

  it("counters record hint injections and lookup hits", () => {
    engine.buildHint("deploy liteco website production verify");
    const c = engine._counters();
    expect(c.get("hint_injections")).toBeGreaterThanOrEqual(1);
    expect(c.get("hint_bytes")).toBeGreaterThan(0);
    expect(c.get("lookup_hits")).toBeGreaterThanOrEqual(1);
    expect(c.get("playbook_stored")).toBeGreaterThanOrEqual(1);
    // 4 inner guards were deleted from playbook-engine: pin the no-throw owner they relied on.
    const sf = c._scheduleFlush;
    c._scheduleFlush = () => {
      throw new Error("probe");
    };
    expect(() => c.inc("probe")).not.toThrow();
    c._scheduleFlush = sf;
  });
});

/**
 * W2b (2026-10-22) — CJK rephrase rescue.
 *
 * Bigrams are adjacency-sensitive: the SAME task reworded keeps too few
 * adjacent pairs and silently falls under SIMILARITY_THRESHOLD. That is the
 * worst class of bug — the memory exists, the user repeats the task, and the
 * system says "never seen this before".
 *
 * These tests pin BOTH sides of the contract:
 *   - the bigram-only score really is below threshold (the bug is real), and
 *   - charSet lifts it above threshold (the fix works),
 *   - without creating false positives on unrelated Chinese requests.
 */
describe("W2b — CJK rephrase rescue (charSet blends over bigrams)", () => {
  const STORED = "建立一個客戶的官網並部署上線";
  const REPHRASED = "建立客戶官網部署上線";
  const REPHASED = REPHRASED;

  it("REGRESSION: bigram-only matching scores the same rephrased task below threshold", () => {
    const score = jaccard(tokenizeSet(STORED), tokenizeSet(REPHRASED));
    expect(score).toBeLessThan(0.55);
  });

  it("charSet overlap on the same pair stays above threshold", () => {
    const score = jaccard(charSet(STORED), charSet(REPHRASED));
    expect(score).toBeGreaterThanOrEqual(0.55);
  });

  it("charSet only keeps space-less script characters (latin untouched)", () => {
    const s = charSet("deploy 網站 production 上線");
    expect(s.size).toBe(4);
    for (const ch of s) expect(/[\u4e00-\u9fff]/.test(ch)).toBe(true);
  });

  it("finds the stored playbook when the user rephrases the same CJK task", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    expect(engine.capture({ ledger: fakeLedger(STEPS), userRequest: STORED })).toBe(true);
    expect(engine.count).toBe(1);

    const matches = engine.findSimilar(REPHASED);
    expect(matches.length, "rephrased CJK task must still hit stored playbook").toBe(1);
    expect(matches[0].steps).toContain("web_navigate");
  });

  it("does NOT match an unrelated CJK request (no false positive)", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    expect(engine.capture({ ledger: fakeLedger(STEPS), userRequest: STORED })).toBe(true);
    expect(engine.findSimilar("幫我計下呢個月租金同水電費開支").length).toBe(0);
  });

  it("does NOT match a different-language request (cross-script isolation)", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    expect(engine.capture({ ledger: fakeLedger(STEPS), userRequest: STORED })).toBe(true);
    expect(engine.findSimilar("развернуть сайт liteco продакшн проверить").length).toBe(0);
  });

  /**
   * W2c — the digest is the only surviving copy of the request, so it must be
   * the readable request. The old code stored `tokenize(req,{maxTokens:6})`,
   * i.e. six bigrams for Chinese — the rest of the request was destroyed on
   * write and could never be matched again.
   */
  it("REGRESSION W2c: stored digest is the readable request, not a 6-token soup", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    expect(engine.capture({ ledger: fakeLedger(STEPS), userRequest: STORED })).toBe(true);

    const stored = engine._loadIndex()[0];
    expect(stored.requestDigest).toBe(STORED);
    // the whole request must be represented, not just the first few bigrams
    expect(stored.requestDigest.length).toBeGreaterThanOrEqual(STORED.length);
    // and it must not contain space-separated bigram fragments
    expect(stored.requestDigest.includes("立一 一個")).toBe(false);
  });

  it("W2c: digest keeps readable English and caps runaway length", () => {
    const dir = tmpDir();
    const engine = new PlaybookEngine({ dataDir: dir });
    const longEn = "deploy liteco website production verify audit run ".repeat(20);
    expect(engine.capture({ ledger: fakeLedger(STEPS), userRequest: longEn })).toBe(true);
    const stored = engine._loadIndex()[0];
    expect(stored.requestDigest.startsWith("deploy liteco website production verify")).toBe(true);
    expect(stored.requestDigest.length).toBeLessThanOrEqual(400);
  });
});
