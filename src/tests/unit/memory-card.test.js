/**
 * memory-card (m8 Phase 1) — visible memory cards, Option B.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The user could not see what YOY remembered or which lesson it used: recall
 * transparency was literally 0 and there was no way to flag a wrong lesson, so
 * contamination could only accumulate. Option B answers both with an expandable
 * card that carries a PATH, not content.
 *
 * The three wireframe rules are pinned here as tests so they cannot rot:
 *   1. metadata + path only (never lesson text)
 *   2. 2 KB payload cap, FAIL LOUD when exceeded
 *   3. 👎 writes an append-only feedback record a down-weight pass can consume
 */

const { describe, it, expect } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  MAX_CARD_PAYLOAD_BYTES,
  MAX_TITLE_CHARS,
  CardPayloadTooLarge,
  truncateTitle,
  cardFromMatch,
  buildCardPayload,
  collapsedLabel,
  recordFeedback,
  readFeedback,
  feedbackSummary,
} = require("../../runtime/sdk/memory/memory-card");

function tmpDir(prefix = "mc-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Fake stat so ageDays is deterministic. */
const fixedStat = (mtimeMs) => () => ({ mtimeMs });

describe("memory-card: truncateTitle", () => {
  it("collapses whitespace and keeps short titles intact", () => {
    expect(truncateTitle("  liteco   project   deploy ")).toBe("liteco project deploy");
  });

  it("hard-truncates long auto-generated titles with an ellipsis", () => {
    const long = "Failure: error (high) — " + "x".repeat(200);
    const out = truncateTitle(long);
    expect(out.length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
    expect(out.endsWith("…")).toBe(true);
  });

  it("never returns an empty label", () => {
    expect(truncateTitle("")).toBe("(untitled)");
    expect(truncateTitle(null)).toBe("(untitled)");
    expect(truncateTitle(undefined)).toBe("(untitled)");
  });
});

describe("memory-card: cardFromMatch", () => {
  const now = 1792676800000;

  it("builds metadata only — no lesson body ever reaches the card", () => {
    const card = cardFromMatch(
      {
        id: "pb-7f3a",
        score: 0.7712,
        requestDigest: "liteco project 網站部署",
        steps: ["read_file", "shell_exec"],
        file: "/data/profile/memories/dci/playbooks/pb-7f3a.json",
        // A malicious/oversized body must be ignored entirely.
        content: "SECRET FULL LESSON BODY ".repeat(500),
      },
      { baseDir: "/data/profile/memories/dci/playbooks", nowMs: now, statFile: fixedStat(now - 92 * 86400000) },
    );

    expect(card.title).toBe("liteco project 網站部署");
    expect(card.score).toBe(0.77);
    expect(card.ageDays).toBe(92);
    expect(card.path).toBe("pb-7f3a.json"); // relative to baseDir
    expect(card.kind).toBe("playbook");
    expect(JSON.stringify(card)).not.toContain("SECRET");
  });

  it("keeps an absolute path when it lives outside baseDir", () => {
    const card = cardFromMatch(
      { score: 0.5, file: "/elsewhere/lesson.md", requestDigest: "x" },
      { baseDir: "/data/playbooks", nowMs: now, statFile: fixedStat(now) },
    );
    expect(card.path).toBe("/elsewhere/lesson.md");
  });

  it("degrades gracefully when the file cannot be stat'ed", () => {
    const card = cardFromMatch(
      { score: 0.4, file: "/gone.json", requestDigest: "gone" },
      { nowMs: now, statFile: () => null },
    );
    expect(card.ageDays).toBeNull();
  });

  it("tolerates a completely empty match", () => {
    const card = cardFromMatch({}, { nowMs: now, statFile: () => null });
    expect(card.title).toBe("(untitled)");
    expect(card.score).toBe(0);
    expect(card.path).toBe("");
  });
});

describe("memory-card: buildCardPayload", () => {
  const now = 1792676800000;

  it("reports count and maxScore so the collapsed row can render in one line", () => {
    const payload = buildCardPayload(
      [
        { score: 0.71, requestDigest: "a", file: "/d/a.json" },
        { score: 0.77, requestDigest: "b", file: "/d/b.json" },
      ],
      { nowMs: now, statFile: fixedStat(now) },
    );
    expect(payload.count).toBe(2);
    expect(payload.maxScore).toBe(0.77);
    expect(payload.hits.length).toBe(2);
    expect(payload.bytes).toBeLessThan(MAX_CARD_PAYLOAD_BYTES);
  });

  it("handles zero matches without throwing", () => {
    const payload = buildCardPayload([], { nowMs: now });
    expect(payload.count).toBe(0);
    expect(payload.hits).toEqual([]);
    expect(payload.maxScore).toBe(0);
    expect(collapsedLabel(payload)).toBe("");
  });

  it("stays under 2 KB for a realistic 5-hit payload", () => {
    const matches = Array.from({ length: 5 }, (_, i) => ({
      score: 0.7 + i / 100,
      requestDigest: "liteco pure marble 首頁結構同部署流程 review " + i,
      file: `/data/profile/memories/dci/playbooks/pb-${i}.json`,
    }));
    const payload = buildCardPayload(matches, { nowMs: now, statFile: fixedStat(now - 86400000) });
    expect(payload.bytes).toBeLessThan(MAX_CARD_PAYLOAD_BYTES);
  });

  it("FAILS LOUD when the payload would exceed the cap (rule 2)", () => {
    // Titles are truncated, so the only way to blow the budget is many hits.
    const matches = Array.from({ length: 60 }, (_, i) => ({
      score: 0.5,
      requestDigest: "a very long auto generated title number " + i + " ".padEnd(60, "z"),
      file: `/data/profile/memories/dci/playbooks/pb-${i}.json`,
    }));
    let err = null;
    try {
      buildCardPayload(matches, { nowMs: now, statFile: fixedStat(now) });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CardPayloadTooLarge);
    expect(err.code).toBe("CARD_PAYLOAD_TOO_LARGE");
    expect(err.bytes).toBeGreaterThan(MAX_CARD_PAYLOAD_BYTES);
    expect(err.cap).toBe(2048);
  });
});

describe("memory-card: collapsedLabel", () => {
  it("renders the one-line summary exactly as the wireframe shows", () => {
    expect(collapsedLabel({ count: 2, maxScore: 0.77, hits: [] })).toBe("🧠 記憶 2 條 · 最高信心 0.77");
  });

  it("returns an empty string with nothing to show", () => {
    expect(collapsedLabel({ count: 0, maxScore: 0, hits: [] })).toBe("");
    expect(collapsedLabel()).toBe("");
  });
});

describe("memory-card: recordFeedback", () => {
  it("writes an append-only jsonl record (rule 3)", () => {
    const dir = tmpDir();
    const res = recordFeedback(
      { lessonKey: "lesson_1785", verdict: "bad", reason: "irrelevant to the task", agent: "DavidParker" },
      { profileDir: dir, nowMs: 1792676800000 },
    );
    expect(res.ok).toBe(true);
    expect(res.written).toBe(true);

    const rows = readFeedback({ profileDir: dir });
    expect(rows.length).toBe(1);
    expect(rows[0].target).toBe("lesson_1785");
    expect(rows[0].verdict).toBe("bad");
    expect(rows[0].reason).toBe("irrelevant to the task");
    expect(rows[0].agent).toBe("DavidParker");
  });

  it("appends rather than overwriting — the log is monotonic", () => {
    const dir = tmpDir();
    recordFeedback({ lessonKey: "a", verdict: "bad" }, { profileDir: dir });
    recordFeedback({ lessonKey: "b", verdict: "good" }, { profileDir: dir });
    recordFeedback({ lessonKey: "a", verdict: "bad" }, { profileDir: dir });
    expect(readFeedback({ profileDir: dir }).length).toBe(3);
  });

  it("increments the counter when one is supplied, and survives one that throws", () => {
    const dir = tmpDir();
    const incs = [];
    recordFeedback({ lessonKey: "a", verdict: "bad" }, { profileDir: dir, counters: { inc: (k) => incs.push(k) } });
    expect(incs).toEqual(["memory_feedback_bad"]);

    const res = recordFeedback(
      { lessonKey: "b", verdict: "good" },
      {
        profileDir: dir,
        counters: {
          inc: () => {
            throw new Error("counters down");
          },
        },
      },
    );
    expect(res.ok).toBe(true); // a broken counter must never block the write
    expect(res.written).toBe(true);
  });

  it("rejects invalid verdicts and missing targets instead of writing junk", () => {
    const dir = tmpDir();
    expect(recordFeedback({ lessonKey: "a", verdict: "maybe" }, { profileDir: dir }).ok).toBe(false);
    expect(recordFeedback({ verdict: "bad" }, { profileDir: dir }).ok).toBe(false);
    expect(readFeedback({ profileDir: dir })).toEqual([]);
  });

  it("caps the reason so one user note cannot bloat the log", () => {
    const dir = tmpDir();
    recordFeedback({ lessonKey: "a", verdict: "bad", reason: "x".repeat(999) }, { profileDir: dir });
    expect(readFeedback({ profileDir: dir })[0].reason.length).toBe(200);
  });

  it("accepts playbookId as the target too", () => {
    const dir = tmpDir();
    const res = recordFeedback({ playbookId: "pb-7f3a", verdict: "good" }, { profileDir: dir });
    expect(res.ok).toBe(true);
    expect(readFeedback({ profileDir: dir })[0].target).toBe("pb-7f3a");
  });
});

describe("memory-card: readFeedback / feedbackSummary", () => {
  it("returns [] for a missing log and never throws", () => {
    expect(readFeedback({ profileDir: tmpDir() })).toEqual([]);
    expect(readFeedback({})).toEqual([]);
  });

  it("skips corrupt lines instead of losing the whole log", () => {
    const dir = tmpDir();
    const file = path.join(dir, "memories", "dci", "metrics", "feedback.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"target":"a","verdict":"bad"}\nNOT JSON\n{"target":"b","verdict":"good"}\n', "utf8");
    const rows = readFeedback({ profileDir: dir });
    expect(rows.length).toBe(2);
    expect(rows[0].target).toBe("a");
  });

  it("aggregates per-target so a down-weight pass knows what to demote", () => {
    const dir = tmpDir();
    recordFeedback({ lessonKey: "bad-one", verdict: "bad" }, { profileDir: dir });
    recordFeedback({ lessonKey: "bad-one", verdict: "bad" }, { profileDir: dir });
    recordFeedback({ lessonKey: "mixed", verdict: "bad" }, { profileDir: dir });
    recordFeedback({ lessonKey: "mixed", verdict: "good" }, { profileDir: dir });

    const summary = feedbackSummary({ profileDir: dir });
    expect(summary[0]).toEqual({ target: "bad-one", good: 0, bad: 2 });
    const mixed = summary.find((s) => s.target === "mixed");
    expect(mixed).toEqual({ target: "mixed", good: 1, bad: 1 });
  });
});
