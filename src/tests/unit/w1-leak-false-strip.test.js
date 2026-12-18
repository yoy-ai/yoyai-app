/**
 * W1 (2026-10-22) — Leak stripping must not eat the user's own markdown.
 *
 * CONTEXT: AME R6 flagged the intended-但-dangerous "L2 stripHeaderBlocks()"
 * idea: if any sanitizer strips generic `## ` header blocks, 299 of 773 real
 * chat messages (38.68%) and 138 of 1,207 memory files (11.4%) would lose
 * content — a worse bug than the leak it was meant to fix. Verdict: only
 * EXACT marker strings may be stripped.
 *
 * This suite is the FORGETTING test for that boundary:
 *   1. every internal marker is still removed (regression on the fix)
 *   2. user markdown, prose, code fences and `##` headings SURVIVE untouched
 *   3. against the real corpus on this machine (when present): 0 false strips
 *
 * Corpus path differs per machine; when absent the corpus case reports skip
 * rather than failing CI on a fresh checkout.
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  LEAK_OPEN,
  MEMORY_HEADER_PREFIXES,
  hasLeak,
  stripMemoryMarkers,
  stripLeaks,
} = require("../../runtime/leak-markers");

const OPEN = "[[INTERNAL-MEMORY-CONTEXT]]";
const CLOSE = "[[/INTERNAL-MEMORY-CONTEXT]]";

describe("W1 — internal markers are still stripped", () => {
  it("removes a paired memory block and keeps the answer", () => {
    const src = `答覆如下。\n${OPEN}\n📌 RELEVANT FACTS:\n• x\n${CLOSE}\n完。`;
    const out = stripMemoryMarkers(src);
    expect(out).toContain("答覆如下。");
    expect(out).toContain("完。");
    expect(out).not.toContain(LEAK_OPEN);
  });

  it("removes an orphan open marker and everything after it", () => {
    const src = `頭段\n${OPEN}\n📌 RELEVANT FACTS:\n• leak`;
    expect(stripMemoryMarkers(src)).toBe("頭段\n");
  });

  it("removes the inbound banner and think frames", () => {
    expect(stripMemoryMarkers("[SYSTEM-INJECTED INTERNAL CONTEXT — x]hello")).toContain("hello");
    expect(stripMemoryMarkers("前__YOY_THINK__inner__/YOY_THINK__後")).toBe("前後");
  });

  it("hasLeak detects every registered marker", () => {
    expect(hasLeak(`${OPEN} x`)).toBe(true);
    expect(hasLeak(CLOSE)).toBe(true);
    expect(hasLeak("__YOY_THINK__ x")).toBe(true);
    for (const p of MEMORY_HEADER_PREFIXES) {
      expect(hasLeak(p + " something")).toBe(true);
    }
    expect(hasLeak("just a normal answer")).toBe(false);
  });
});

describe("W1 — FALSE-STRIP BOUNDARY (user content must survive)", () => {
  const userContent = [
    "## 我的計劃\n第一步：買料\n第二步：施工",
    "## Section A\ncontent\n## Section B\nmore content",
    "呢個係答案：\n```js\nconst x = 1; // ## not a header\n```\n完",
    "RELEVANT FACTS 呢個字我哋自己講嘅（無冒號）",
    "KNOWLEDGE BASE PREVIEWS 係一個功能名",
    "# 一級標題\n\n內文 ## 行內井號",
    "RELATED SESSIONS (same topic) — 用戶自己打嘅一句話",
  ];

  for (const [i, text] of userContent.entries()) {
    it(`case ${i + 1}: user markdown survives byte-for-byte`, () => {
      expect(stripLeaks(text)).toBe(text);
      expect(stripMemoryMarkers(text)).toBe(text);
    });
  }

  it("a lesson doc DISCUSSING the markers is not destroyed", () => {
    const doc = "Lesson: 用戶見到 [[INTERNAL-MEMORY-CONTEXT]] 呢個字，要 strip。";
    // Runtime save path strips unconditionally — but a lone mention with no
    // block body must not swallow the whole document.
    const out = stripMemoryMarkers(doc);
    expect(out).toContain("Lesson:");
    expect(out.length).toBeGreaterThan(10);
  });
});

describe("W1 — real corpus false-strip audit (0 tolerance)", () => {
  const candidates = [
    path.join(os.homedir(), "YOY", "DavidParker", "topics"),
    path.join(os.homedir(), "Library", "Application Support", "yoyai", "topics"),
  ];
  // [beat 2026-11-16] A topics DIRECTORY is not a corpus. This used to treat
  // `fs.existsSync(topicsDir)` as "there is a corpus to audit", so on a host where
  // the dir exists but holds no history.json (this machine included) the audit ran
  // over ZERO messages and hard-failed `expect(checked).toBeGreaterThan(0)` instead
  // of skipping — the opposite of the contract documented at the top of this file.
  // Since leak-markers.js is in the affected set of every PR that touches it, that
  // one proxy made a whole PR class unmergeable. Also: `.find()` probed only the
  // FIRST existing candidate, silently ignoring the second. One owner now decides
  // "is there a corpus": the enumerated history.json files.
  const histories = candidates.flatMap((dir) => {
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(dir, d.name, "history.json"))
      .filter((f) => fs.existsSync(f));
  });

  it("real chat messages keep their markdown (false-strip rate 0)", () => {
    if (histories.length === 0) return; // fresh checkout / no corpus on this machine

    let checked = 0;
    let falseStrips = 0;
    const samples = [];

    for (const file of histories) {
      let data;
      try {
        data = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      const messages = Array.isArray(data) ? data : data.messages || [];
      for (const m of messages) {
        // [2026-11-03] history.json stores the body under `text`; this audit only
        // ever read `content`, so every real message counted as "not a string"
        // and the corpus check silently measured ZERO messages (it went red the
        // day the last empty corpus did). Read both shapes.
        const content = typeof m === "string" ? m : m && (typeof m.text === "string" ? m.text : m.content);
        if (typeof content !== "string" || content.length < 20) continue;
        // Only audit messages with NO internal marker — stripping those must be a no-op.
        if (hasLeak(content)) continue;
        checked++;
        const out = stripMemoryMarkers(content);
        if (out !== content) {
          falseStrips++;
          if (samples.length < 3) samples.push(content.slice(0, 120));
        }
      }
    }

    expect(checked).toBeGreaterThan(0);
    expect(falseStrips, `false strips detected, e.g.: ${samples.join(" | ")}`).toBe(0);
  });
});
