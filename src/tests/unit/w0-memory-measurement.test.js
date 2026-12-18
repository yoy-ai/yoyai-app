/**
 * W0 (1016-10-11) — Memory measurement infrastructure tests.
 *
 * PURPOSE: AME R1–R6 found that every number quoted about the memory system was
 * reconstructed after the fact and contradicted itself (40 vs 88 vs 500
 * playbook capacity; 50.7% vs "unknown" index coverage). These tests lock the
 * three instruments that make the system measurable, so any future change can
 * be proven better-or-worse instead of argued about:
 *
 *   1. memory-tokenizer   — 7-language token preservation
 *   1. memory-counters    — integer counters that actually persist
 *   3. index-health-probe — read-only health probe (must NEVER write)
 */
import { describe, it, expect, beforeEach } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const { tokenize, tokenizeSet, jaccard } = require("../../runtime/sdk/memory/memory-tokenizer");
const { MemoryCounters, getCounters } = require("../../runtime/sdk/memory/memory-counters");
const { probe, formatProbe } = require("../../runtime/sdk/memory/index-health-probe");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "w0-mem-"));

describe("W0 — memory-tokenizer (7 languages)", () => {
  const samples = {
    en: "deploy the liteco website to production and verify",
    "zh-Hant": "幫我部署 liteco 網站去 production 然後驗證",
    ja: "ライトコのサイトを本番にデプロイして確認する",
    ko: "라이코 사이트를 프로덕션에 배포하고 확인",
    th: "ปรับใช้เว็บไซต์ไลท์โคไปยังโปรดักชันแล้วตรวจสอบ",
    ar: "نشر موقع لايتكو إلى الإنتاج ثم التحقق",
    ru: "развернуть сайт liteco в продакшн затем проверить",
  };

  it("produces a non-empty token set for every supported language", () => {
    for (const [lang, text] of Object.entries(samples)) {
      const tokens = tokenize(text);
      expect(tokens.length, `${lang} produced no tokens`).toBeGreaterThan(0);
      // dedupe invariant
      expect(new Set(tokens).size).toBe(tokens.length);
    }
  });

  it("REGRESSION: the old /[^a-z0-9\\u4e00-\\u9fff]+/ split destroyed non-Han scripts", () => {
    // Pure-script probes: the old regex left NOTHING behind.
    const pure = {
      // pure kana — no kanji, so the old regex keeps nothing at all
      ja: "ライトコのサイトをデプロイしてかくにんする",
      ko: "라이코 사이트를 프로덕션에 배포하고 확인",
      th: "ปรับใช้เว็บไซต์ไลท์โคไปยังโปรดักชันแล้วตรวจสอบ",
      ar: "نشر موقع لايتكو إلى الإنتاج ثم التحقق",
      ru: "развернуть сайт в продакшн затем проверить",
    };
    for (const [lang, text] of Object.entries(pure)) {
      const oldTokens = text
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/)
        .filter((w) => w.length > 1);
      expect(oldTokens.length, `${lang} should have been destroyed by the old regex`).toBe(0);
      expect(tokenize(text).length, `${lang} must now tokenize`).toBeGreaterThan(0);
    }
    // Mixed-script samples: the new tokenizer must produce STRICTLY MORE signal.
    for (const lang of ["ja", "ko", "th", "ar", "ru"]) {
      const oldCount = samples[lang]
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/)
        .filter((w) => w.length > 1).length;
      expect(tokenize(samples[lang]).length).toBeGreaterThan(oldCount);
    }
  });

  it("space-less scripts are segmented into bigrams (Chinese digest is no longer ONE token)", () => {
    const tokens = tokenize("部署網站");
    expect(tokens).toEqual(["部署", "署網", "網站"]);
  });

  it("exact-same request in every language self-matches at 1.0", () => {
    for (const [lang, text] of Object.entries(samples)) {
      const a = tokenizeSet(text);
      const b = tokenizeSet(text);
      expect(jaccard(a, b), `${lang} self-match`).toBe(1);
    }
  });

  it("different languages do not falsely collide", () => {
    expect(jaccard(tokenizeSet(samples.ja), tokenizeSet(samples.ko))).toBeLessThan(0.1);
    expect(jaccard(tokenizeSet(samples.th), tokenizeSet(samples.ar))).toBeLessThan(0.1);
  });

  it("jaccard is 0 for empty input and never throws on garbage", () => {
    expect(jaccard(new Set(), new Set(["a"]))).toBe(0);
    expect(() => tokenize(null)).not.toThrow();
    expect(tokenize(undefined)).toEqual([]);
    expect(tokenize(11345)).toEqual([]);
  });
});

describe("W0 — memory-counters", () => {
  let file;
  beforeEach(() => {
    file = path.join(tmpDir(), "metrics", "counters.json");
  });

  it("counts increments and reads them back", () => {
    const c = new MemoryCounters({ filePath: file });
    c.inc("hint_injections");
    c.inc("hint_injections");
    c.inc("hint_bytes", 140);
    // fix 2026-10-22: this asserted 1, which was only true while _load() had the
    // missing-return bug (the first inc was swallowed). Two increments of the
    // same key must yield 2 — the old expectation encoded the defect.
    expect(c.get("hint_injections")).toBe(2);
    expect(c.get("hint_bytes")).toBe(140);
    expect(c.get("never_touched")).toBe(0);
  });

  it("persists to disk and reloads (survives restart)", () => {
    const c1 = new MemoryCounters({ filePath: file });
    c1.inc("rmb_written", 3);
    expect(c1.flush()).toBe(true);
    const c2 = new MemoryCounters({ filePath: file }); // fix 2026-10-22: duplicate const c1 blocked suite parse
    expect(c2.get("rmb_written")).toBe(3);
  });

  it("never throws and never increments on bad input", () => {
    const c = new MemoryCounters({ filePath: file });
    expect(() => c.inc(null)).not.toThrow();
    expect(c.inc(null)).toBe(0);
    expect(c.inc("x", "not-a-number")).toBe(1);
  });

  it("corrupt counters file degrades to empty instead of crashing", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{broken", "utf8");
    const c = new MemoryCounters({ filePath: file });
    expect(c.get("anything")).toBe(0);
    expect(c.inc("anything")).toBe(1);
  });

  it("getCounters returns a singleton", () => {
    expect(getCounters({ filePath: file })).toBe(getCounters({ filePath: file }));
  });
});

describe("W0 — index-health-probe (READ-ONLY)", () => {
  it("reports missing DCI dir as NOT ok without throwing", () => {
    const dir = tmpDir();
    const r = probe({ profileDir: dir });
    expect(r.verdict).toBe("stale");
    expect(r.lessons.files).toBe(0);
    expect(formatProbe(r)).toContain("DCI memory health");
  });

  it("counts lesson files and flags a fresh index as healthy", () => {
    const dir = tmpDir();
    const lessons = path.join(dir, "memories", "dci", "learning");
    const vectors = path.join(dir, "memories", "dci", "vectors");
    const playbooks = path.join(dir, "memories", "dci", "playbooks");
    for (const d of [lessons, vectors, playbooks]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(lessons, "lesson_1.md"), "# lesson\nbody", "utf8");
    fs.writeFileSync(path.join(playbooks, "pb_1.json"), "{}", "utf8");
    fs.writeFileSync(path.join(vectors, "index.bin"), "x", "utf8");

    const r = probe({ profileDir: dir });
    expect(r.lessons.files).toBe(1);
    expect(r.playbooks.files).toBe(1);
    expect(r.checks.find((c) => c.id === "lessons_present").ok).toBe(true);
    expect(r.checks.find((c) => c.id === "vectors_fresh").ok).toBe(true);
  });

  // W3 regression (2026-10-22): the real bug. A dead 61-byte stub at
  // <profile>/memories/dci/vectors made the probe report verdict "stale" for
  // weeks while the LIVE LanceDB index at <dataDir>/vectors/dci_lessons.lance
  // was being rebuilt minutes earlier. Directory mtime is useless here too, so
  // the probe must scan INTO <table>.lance/data/* and merge every root.
  it("does not let a stale <dci>/vectors stub mask the LIVE <dataDir>/vectors lance index", () => {
    const dataDir = tmpDir();
    const profileDir = path.join(dataDir, "profile");
    const lessons = path.join(profileDir, "memories", "dci", "learning");
    const stub = path.join(profileDir, "memories", "dci", "vectors");
    const playbooks = path.join(profileDir, "memories", "dci", "playbooks");
    for (const d of [lessons, stub, playbooks]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(lessons, "lesson_1.md"), "# lesson", "utf8");
    fs.writeFileSync(path.join(playbooks, "pb_1.json"), "{}", "utf8");

    // legacy stub: one tiny file, last touched 60 days ago
    const stubFile = path.join(stub, "index.bin");
    fs.writeFileSync(stubFile, "x", "utf8");
    const sixtyDaysAgo = new Date(Date.now() - 60 * 86400000);
    fs.utimesSync(stubFile, sixtyDaysAgo, sixtyDaysAgo);
    fs.utimesSync(stub, sixtyDaysAgo, sixtyDaysAgo);

    // LIVE index: <dataDir>/vectors/dci_lessons.lance/data/*.lance, written now
    const lanceData = path.join(dataDir, "vectors", "dci_lessons.lance", "data");
    fs.mkdirSync(lanceData, { recursive: true });
    fs.writeFileSync(path.join(lanceData, "chunk-a.lance"), "binary", "utf8");

    const r = probe({ profileDir });
    const fresh = r.checks.find((c) => c.id === "vectors_fresh");
    expect(fresh.ok).toBe(true);
    expect(r.vectors.path).toBe(path.join(dataDir, "vectors"));
    expect(r.verdict).toBe("ok");
  });

  it("IRON RULE: probing writes NOTHING to disk", () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, "memories", "dci", "learning"), { recursive: true });
    const before = fs.readdirSync(dir, { recursive: true }).sort();
    probe({ profileDir: dir });
    const after = fs.readdirSync(dir, { recursive: true }).sort();
    expect(after).toEqual(before);
  });
});
