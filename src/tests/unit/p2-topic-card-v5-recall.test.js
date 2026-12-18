/**
 * [V6 P2 2026-11-09] Topic Card V5 + recall_original — the DCI index layer.
 *
 * Boss's requirement this locks down:
 *   1. A card must carry enough truth (goal/decisions/facts/artifacts/open
 *      threads/keywords) that the model can decide whether to fetch the
 *      original — not just "Boss → ACO, 壓縮".
 *   2. A card must carry a resolvable span so the original conversation can be
 *      read back on demand, which is what lets us keep FEWER full messages and
 *      a MUCH longer memory.
 *   3. Cards are text only — an image data-URI can never enter the index.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const hp = require("../../runtime/sdk/history-projection");
const cards = require("../../runtime/sdk/topic-card-v5");
const { recallOriginal, formatRecall } = require("../../runtime/sdk/recall-original");
const paths = require("../../runtime/paths");

const TOPIC = "t-card-v5";

function buildTopicStory() {
  return [
    {
      role: "user",
      ts: 1_700_000_000_000,
      timestamp: 1_700_000_000_000,
      content: "我哋要修 ACO 同 graduated summary，Boss 話 heavy 應該係 85% 唔係 59.5%",
    },
    {
      role: "assistant",
      ts: 1_700_000_060_000,
      timestamp: 1_700_000_060_000,
      content: "決定：改用 1M fallback，唔再寫死 200000",
    },
    {
      role: "user",
      ts: 1_700_000_120_000,
      timestamp: 1_700_000_120_000,
      content:
        "記住 B4 fold 要停，因為會覆寫 history.json，檔案在 /Users/macmini1/YOY/source/src/runtime/sdk/gs-history-compression.js",
    },
    {
      role: "assistant",
      ts: 1_700_000_180_000,
      timestamp: 1_700_000_180_000,
      content: "已改，測試 90/90 全綠，平均 310 tokens per message，覆蓋率提升 4.5 倍",
    },
    {
      role: "user",
      ts: 1_700_000_240_000,
      timestamp: 1_700_000_240_000,
      content: "仲有 recall_original 未做，下一步要接 tool，仲未完成",
    },
    { role: "assistant", ts: 1_700_000_300_000, timestamp: 1_700_000_300_000, content: "冇問題" },
  ];
}

describe("V6 P2 — Topic Card V5", () => {
  it("carries real substance, not just keywords (Boss: 卡要夠料)", () => {
    const card = cards.buildCard({ topicId: TOPIC, records: buildTopicStory(), startIndex: 0, endIndex: 5 });

    expect(card.v).toBe(5);
    expect(card.goal).toContain("ACO");
    expect(card.decisions.length).toBeGreaterThan(0);
    expect(card.decisions.join(" ")).toMatch(/1M fallback/);
    expect(card.facts.length).toBeGreaterThan(0);
    expect(card.facts.join(" ")).toMatch(/310/);
    expect(card.artifacts.join(" ")).toMatch(/gs-history-compression\.js/);
    expect(card.openThreads.join(" ")).toMatch(/recall_original/);
    expect(card.keywords.length).toBeGreaterThan(0);
  });

  it("is a hard-capped text block that always keeps the pointer", () => {
    const many = [];
    for (let i = 0; i < 200; i++) {
      many.push({
        role: i % 2 ? "assistant" : "user",
        ts: 1_700_000_000_000 + i * 1000,
        content: `決定 ${i}: 改用 model-${i}.js 因為 310 tokens，仲未完成下一步 recall`,
      });
    }
    const card = cards.buildCard({ topicId: TOPIC, records: many, startIndex: 0, endIndex: 199 });
    const text = cards.render(card);

    expect(text.length).toBeLessThanOrEqual(cards.CARD_LIMITS.MAX_CHARS);
    expect(text).toContain("[[CARD t-card-v5 #0-199");
    expect(text).toContain("recall_original(");
  });

  it("round-trips through render/parse", () => {
    const card = cards.buildCard({ topicId: TOPIC, records: buildTopicStory(), startIndex: 3, endIndex: 8 });
    const back = cards.parse(cards.render(card));
    expect(back).not.toBeNull();
    expect(back.topicId).toBe(TOPIC);
    expect(back.span.fromIndex).toBe(3);
    expect(back.span.toIndex).toBe(8);
    expect(back.span.count).toBe(6);
  });

  it("never lets binary into the index", () => {
    const b64 = "data:image/png;base64," + "A".repeat(4000);
    const card = cards.buildCard({
      topicId: TOPIC,
      records: [
        {
          role: "user",
          ts: 1_700_000_000_000,
          timestamp: 1_700_000_000_000,
          content: `睇下張圖 ${b64} 同埋決定改用 X`,
        },
        { role: "assistant", ts: 1_700_000_060_000, timestamp: 1_700_000_060_000, content: "收到" },
      ],
      startIndex: 0,
      endIndex: 1,
    });
    const text = cards.render(card);
    expect(text).not.toContain("AAAAAAAA");
    expect(text).not.toMatch(/base64,/);
    expect(text).toContain("[binary attachment omitted]");
  });
});

describe("V6 P2 — recall_original restores the real conversation", () => {
  let dataDir;
  let topicsRoot;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-recall-"));
    topicsRoot = paths.getPath("topics", dataDir);
    fs.mkdirSync(path.join(topicsRoot, TOPIC), { recursive: true });
    hp.appendToArchive(topicsRoot, TOPIC, buildTopicStory());
  });

  afterEach(() => {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  it("card span -> original messages, verbatim and complete", () => {
    const all = hp.readArchive(topicsRoot, TOPIC, {});
    expect(all.length).toBe(6);

    const card = cards.buildCard({ topicId: TOPIC, records: all, startIndex: 2, endIndex: 4 });
    const res = recallOriginal(topicsRoot, TOPIC, {
      fromIndex: card.span.fromIndex,
      toIndex: card.span.toIndex,
    });

    expect(res.ok).toBe(true);
    expect(res.count).toBe(3);
    expect(res.messages[0].text).toContain("B4 fold 要停");
    expect(res.messages[2].text).toContain("recall_original 未做");
    // Nothing invented, nothing summarised: exact original strings.
    expect(res.messages.map((m) => m.text)).toEqual(all.slice(2, 5).map((r) => r.text));
  });

  it("refuses a call with no span instead of dumping everything", () => {
    const res = recallOriginal(topicsRoot, TOPIC, {});
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/span/);
  });

  it("time-range recall works when only dates are known", () => {
    const res = recallOriginal(topicsRoot, TOPIC, { fromTs: 1_700_000_060_000, toTs: 1_700_000_180_000 });
    expect(res.ok).toBe(true);
    expect(res.count).toBe(3);
  });

  it("is budget-capped and says so (one card can point at 400 messages)", () => {
    const res = recallOriginal(topicsRoot, TOPIC, { fromIndex: 0, toIndex: 5, maxChars: 120 });
    expect(res.truncated).toBe(true);
    expect(res.chars).toBeLessThanOrEqual(120);
    expect(formatRecall(res, TOPIC)).toMatch(/truncated/);
  });
});
