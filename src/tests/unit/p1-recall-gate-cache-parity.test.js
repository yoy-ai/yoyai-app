// ══ [P1] Recall gate + prompt cache parity tests ═══════════════════════════
// P1-A: shouldRecall() — paste guard, question/keyword escape hatches (multilingual).
// P1-B: cache-hit fast path must produce the SAME dynamic sections as the full
//       path (the P0-1b regression this wave fixed).

// vitest globals mode (vitest.config: globals: true) — no import needed
// [P3-197+u264 2026-11-04] Pin union: the u264 seam split lifted the run body out
// of agent.js / agent-run-inner.js into run-inner-*.js, stream-*.js and friends.
// Pins must read the whole pipeline or they fail on code that merely moved.
const _sdkNames = [
  "agent.js",
  "agent-run-inner.js",
  "run-inner-catch-cascade.js",
  "run-inner-catch-tail.js",
  "run-inner-exhausted-error.js",
  "run-inner-post-response.js",
  "run-inner-prepare-step.js",
  "run-inner-provider-reset-task-card.js",
  "run-inner-request-preamble.js",
  "run-inner-stop-when.js",
  "run-inner-stream-success.js",
  "stream-delta-consume.js",
  "stream-timers-consume.js",
  "stream-leak-guard.js",
  "recall-orchestrator.js",
  "token-accounting.js",
  "lesson-search.js",
  "memory-recall.js",
  "completion-gate.js",
  "abort-gate.js",
  "turn-resume.js",
  "task-card-gate.js",
  "progress-watchdog.js",
  "dci-mem-block.js",
  "system-prompt-assembly.js",
  "secret-masking.js",
  "stream-error-normalizer.js",
  "output-limit-truncation.js",
];
const _sdkRead = require("node:fs").readFileSync;
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(require("node:path").join(__dirname, "../../runtime/sdk", f), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const path = require("path");
const fs = require("fs");
const os = require("os");

const { isTrivialMessage, shouldRecall } = require("../../runtime/sdk/trivial-detector.js");

describe("[P1-A] shouldRecall — recall-worthiness gate", () => {
  it("trivial greetings skip recall", () => {
    for (const m of ["hi", "ok", "收到", "明白", "こんにちは"]) {
      const r = shouldRecall(m);
      expect(r.recall).toBe(false);
      expect(r.reason).toBe("trivial");
    }
  });

  it("questions always recall (multilingual)", () => {
    expect(shouldRecall("what did we discuss last time?").recall).toBe(true);
    expect(shouldRecall("你記得我部車係咩顏色嗎？").recall).toBe(true);
    expect(shouldRecall("前回の内容は？").recall).toBe(true);
  });

  it("memory-signal keywords recall without question marks", () => {
    expect(shouldRecall("之前講過嘅嘢").recall).toBe(true);
    expect(shouldRecall("remember my airport pickup is 5am").recall).toBe(true);
    expect(shouldRecall("上次提到嘅供應商").reason).toBe("keyword");
  });

  it("long pasted content with no question/keyword skips recall", () => {
    const paste = "幫我總結以下內容 " + "截".repeat(1200); // CJK paste, no ? no keyword
    const r = shouldRecall(paste);
    expect(r.recall).toBe(false);
    expect(r.reason).toBe("paste");
    const pasteEn = "summarize the following document " + "x".repeat(900);
    expect(shouldRecall(pasteEn).reason).toBe("paste");
  });

  it("long paste WITH a memory keyword still recalls", () => {
    const paste = "remember: " + "x".repeat(1500);
    expect(shouldRecall(paste).recall).toBe(true);
  });

  it("short neutral chat recalls by default (safe side)", () => {
    expect(shouldRecall("please continue").recall).toBe(true);
    expect(shouldRecall("跟住落嚟做乜").recall).toBe(true);
  });

  it("empty/null safe", () => {
    expect(shouldRecall("").recall).toBe(false);
    expect(shouldRecall(null).recall).toBe(false);
    expect(shouldRecall(undefined).recall).toBe(false);
  });
});

describe("[P1-A] isTrivialMessage — regression (unchanged behaviour)", () => {
  it("still filters the 26-language phrase list", () => {
    expect(isTrivialMessage("hello")).toBe(true);
    expect(isTrivialMessage("早晨")).toBe(true);
    expect(isTrivialMessage("ありがとう")).toBe(true);
    expect(isTrivialMessage("what is the budget for Q3?")).toBe(false);
    expect(isTrivialMessage("幫我查下機票價格")).toBe(false);
  });
});

describe("[P1-B] shared dynamic section builders", () => {
  const ctx = require("../../runtime/sdk/context.js");

  it("module exports the builders", () => {
    expect(typeof ctx._hdrSection).toBe("function");
    expect(typeof ctx._relationshipSection).toBe("function");
    expect(typeof ctx._emotionalSection).toBe("function");
    expect(typeof ctx._projectSection).toBe("function");
    expect(typeof ctx._missionSection).toBe("function");
    expect(typeof ctx._dailySections).toBe("function");
    expect(typeof ctx._recentFilesSection).toBe("function");
  });

  it("_hdrSection contains date, user, model", () => {
    const s = ctx._hdrSection("zai-coding", "glm-5.3", "Boss");
    expect(s).toContain("CURRENT DATE/TIME:");
    expect(s).toContain("USER: Boss");
    expect(s).toContain("ACTIVE MODEL: zai-coding/glm-5.3");
  });

  it("_dailySections returns array (even when dir missing)", () => {
    const out = ctx._dailySections("/nonexistent-dir-xyz", { daily: 2000 });
    expect(Array.isArray(out)).toBe(true);
    expect(out.length).toBe(0);
  });

  it("_projectSection / _missionSection null-safe on missing dir", () => {
    expect(ctx._projectSection("/nonexistent-dir-xyz", null, null)).toBeNull();
    expect(ctx._missionSection("/nonexistent-dir-xyz")).toBeNull();
  });

  it("_dailySections reads today + yesterday logs with cap", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p1b-daily-"));
    const dailyDir = path.join(dir, "profile", "memories", "daily");
    fs.mkdirSync(dailyDir, { recursive: true });
    const fmt = (d) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }); // [RUNTIM-06] match _dailySections local-date logic (time-bomb fix)
    const today = new Date();
    const yest = new Date(today);
    yest.setDate(yest.getDate() - 1);
    fs.writeFileSync(path.join(dailyDir, `${fmt(today)}.md`), "today-log-content");
    fs.writeFileSync(path.join(dailyDir, `${fmt(yest)}.md`), "yesterday-log-content");
    const out = ctx._dailySections(dir, { daily: 2000 });
    expect(out.length).toBe(2);
    expect(out[0]).toContain("today-log-content");
    expect(out[1]).toContain("yesterday-log-content");
    // cap respected — [2026-12-21] _dailySections now keeps the TAIL (most recent)
    // instead of the head, and prefixes a fixed trim notice. The assertion anchors
    // on the BODY so it pins both facts: tail kept + cap applied to content only.
    const capped = ctx._dailySections(dir, { daily: 5 });
    const body = capped[0].slice(capped[0].indexOf("\n") + 1);
    const NOTICE = "…(earlier today trimmed)\n";
    expect(body.endsWith("ntent")).toBe(true); // TAIL kept, not the head
    expect(body.startsWith(NOTICE)).toBe(true); // trim notice present
    expect(body.slice(NOTICE.length).length).toBeLessThanOrEqual(5); // cap respected
  });
});

describe("[P1-B] full path vs cache-hit fast path parity", () => {
  it("buildSystemPrompt: cached second call keeps per-turn sections", () => {
    const ctx = require("../../runtime/sdk/context.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p1b-parity-"));
    const dailyDir = path.join(dir, "profile", "memories", "daily");
    fs.mkdirSync(dailyDir, { recursive: true });
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" }); // [RUNTIM-06] match _dailySections local-date logic
    fs.writeFileSync(path.join(dailyDir, `${today}.md`), "parity-daily-log-marker");
    const projDir = path.join(dir, "profile", "memory-context", "projects");
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, "MISSION.md"), "MISSION-PARITY-MARKER never violate");

    const cfg = { personality: { aiName: "Test", userCallMe: "Boss" }, userProfile: {} };
    const p1 = ctx.buildSystemPrompt(
      cfg,
      dir,
      "prov",
      "model",
      null,
      null,
      null,
      "full",
      "what did we do yesterday?",
      null,
      false,
      { id: "t1", name: "T" },
      null,
    );
    // second call with SAME cache key → takes the fast path
    const p2 = ctx.buildSystemPrompt(
      cfg,
      dir,
      "prov",
      "model",
      null,
      null,
      null,
      "full",
      "another question entirely?",
      null,
      false,
      { id: "t1", name: "T" },
      null,
    );

    for (const p of [p1, p2]) {
      expect(p).toContain("## DAILY LOG");
      expect(p).toContain("parity-daily-log-marker");
      expect(p).toContain("## ACTIVE MISSION");
      expect(p).toContain("MISSION-PARITY-MARKER");
      expect(p).toContain("CURRENT DATE/TIME:");
      expect(p).toContain("## RELATIONSHIP STATE");
    }
    // static prefix identical across both calls (modulo trailing whitespace).
    // Full path appends a DYNAMIC CONTEXT header; fast path only QUERY-AWARE —
    // cut at whichever dynamic marker appears first.
    const cut = (s) => {
      const iDyn = s.indexOf("\n\n## DYNAMIC CONTEXT");
      const iQa = s.indexOf("\n\n## QUERY-AWARE CONTEXT");
      const i = [iDyn, iQa].filter((x) => x >= 0).sort((a, b) => a - b)[0] ?? s.length;
      return s.slice(0, i).trimEnd();
    };
    const c1 = cut(p1),
      c2 = cut(p2);
    expect(c1).toBe(c2);
  });
});
