/**
 * lesson-admission-gate.test.js — guards the source-level learning gate.
 *
 * WHY: an audit of ~/YOY/internal-docs/learning found 16,090 files, 47.5% under
 * 1KB. The mirror had 4 filter layers; the two RAW writers (LessonExtractor /
 * FailureDetector) had none, so garbage went straight to disk, got embedded, and
 * was injected back as "lessons" — burying the real ones.
 *
 * These tests pin the decision boundary so a future edit cannot silently reopen
 * the floodgates.
 */
// describe/it/expect/beforeEach/afterEach are vitest GLOBALs (vitest.config globals:true).
// Do NOT require("vitest") from a CommonJS test — vitest throws on that.
const {
  admitLesson,
  substantiveText,
  MIN_BODY_CHARS,
  HARD_FLOOR_CHARS,
  MARKER_MIN_CHARS,
} = require("../../runtime/sdk/memory/lesson-admission-gate");

const LONG = "this body keeps going and going and going and going and going and going and going";

// The gate bypasses inside test workers by design (rule 4). For these unit tests
// we need the real logic, so we clear the env markers around each case.
describe("lesson-admission-gate", () => {
  let savedVitest;
  let savedJest;

  beforeEach(() => {
    savedVitest = process.env.VITEST;
    savedJest = process.env.JEST_WORKER_ID;
    delete process.env.VITEST;
    delete process.env.JEST_WORKER_ID;
  });

  afterEach(() => {
    if (savedVitest !== undefined) process.env.VITEST = savedVitest;
    if (savedJest !== undefined) process.env.JEST_WORKER_ID = savedJest;
  });

  describe("REJECTS noise (the 47.5% problem)", () => {
    it("empty body", () => {
      expect(admitLesson({ key: "lesson_1", value: "" }).reason).toBe("empty-body");
    });

    it("heartbeat / one-word chatter", () => {
      const r = admitLesson({ key: "lesson_1", value: "Hi" });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("below-hard-floor");
    });

    it("scheduled-task execution log (a log, not a lesson)", () => {
      const r = admitLesson({
        key: "lesson_1",
        title: "[SCHEDULED TASK FIRED] every 15 minutes AME loop",
        value: LONG,
      });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("scheduled-task-log");
    });

    it("scheduled-task log that a writer prefixed with 'Task: ' (4,095 real misses)", () => {
      // LessonExtractor.formatLesson() prepends "Task: " to the summary, so the
      // anchored regex never saw the bracket. Same log, one prefix earlier.
      const r = admitLesson({
        key: "lesson_1",
        value: "Task: [SCHEDULED TASK FIRED] every 15 minutes AME loop\n" + LONG + LONG,
      });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("scheduled-task-log");
    });

    it("latency probe record", () => {
      const r = admitLesson({ key: "lesson_1", title: "LATENCY PROBE: reply OK", value: LONG });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("probe-record");
    });

    it("test artifact must never reach the hub", () => {
      const r = admitLesson({ key: "lesson_1", value: "[MEMORY TEST] " + LONG });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("test-artifact");
    });

    it("truncated conversation fragment that merely mentions 'commit'", () => {
      // Real false-admit found in the garbage pool: a 62-char mid-sentence
      // fragment passed on the word "commit" alone before MARKER_MIN_CHARS.
      const r = admitLesson({
        key: "lesson_1",
        value: "I just tried 4 tool calls (read today log, read commit message",
      });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("short-no-substance");
    });

    it("transport weather with no learning content", () => {
      const r = admitLesson({
        key: "lesson_1",
        value: "Couldn't reach the AI provider. " + LONG + LONG,
      });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("transport-noise");
    });
  });

  describe("ADMITS real lessons (conservative default)", () => {
    it("root cause + fix + verification", () => {
      const r = admitLesson({
        key: "lesson_1",
        value:
          "# Root cause\n\nThe backfill flag was written once and never re-armed, so " +
          "backfill never ran again. Fix: version bump + 7-day re-arm. Verified with " +
          "5/5 tests, commit abc1234.",
      });
      expect(r.admit).toBe(true);
      expect(r.reason).toBe("substance-marker");
    });

    it("long body with no marker keyword still counts as content", () => {
      expect(admitLesson({ key: "lesson_1", value: "a".repeat(250) }).admit).toBe(true);
    });

    it("transport noise that ALSO carries a real root cause is kept", () => {
      const r = admitLesson({
        key: "lesson_1",
        value:
          "Couldn't reach the AI provider. Root cause: circuit breaker stuck open after " +
          "three spawn failures. Fix: reset on spawn. Verified.",
      });
      expect(r.admit).toBe(true);
    });

    it("Chinese root-cause lesson (this codebase writes both languages)", () => {
      const r = admitLesson({
        key: "lesson_1",
        value: "真兇：向量索引係空表，backfill 從來冇跑過。修法：version bump + 每週 re-arm。已驗證 5/5 測試通過。",
      });
      expect(r.admit).toBe(true);
    });
  });

  describe("boundaries", () => {
    it("constants are sane and ordered", () => {
      expect(HARD_FLOOR_CHARS).toBeLessThan(MARKER_MIN_CHARS);
      expect(MIN_BODY_CHARS).toBeGreaterThan(HARD_FLOOR_CHARS);
    });

    it("substantiveText strips headings, meta bullets and fenced code", () => {
      const out = substantiveText(
        "# Title\n- **Agent:** Brian\n- **Date:** now\n```js\nvar x = 1;\n```\nreal content here",
      );
      expect(out).not.toContain("Title");
      expect(out).not.toContain("**Agent:**");
      expect(out).not.toContain("var x = 1;");
      expect(out).toContain("real content here");
    });

    it("test workers bypass the gate entirely (fixtures must never break)", () => {
      process.env.VITEST = "1";
      const r = admitLesson({ key: "lesson_1", value: "" });
      expect(r.admit).toBe(true);
      expect(r.reason).toBe("test-worker-bypass");
    });

    // [w1221 2026-12-18] LessonExtractor.formatLesson writes "Task: <summary>"
    // — a "please continue" turn became a 3KB lesson because the anchored
    // lifecycle regex only matched the phrase alone.
    it("[w1221] rejects a lesson whose Task line is lifecycle chatter", () => {
      const body =
        "Task: Please continue\n" +
        "Solution: root cause was a stale cache; fixed by clearing it and adding a guard. " +
        LONG +
        " " +
        LONG;
      const r = admitLesson({ key: "lesson_1797597778853", value: body });
      expect(r.admit).toBe(false);
      expect(r.reason).toBe("lifecycle-task-title");
    });

    it("[w1221] still admits a real lesson with a proper Task line", () => {
      const body =
        "Task: Fix the GC log noise after worktree prune\n" +
        "Solution: root cause was a stale worktree registration; fixed in #4703. " +
        LONG +
        " " +
        LONG;
      const r = admitLesson({ key: "lesson_1797597778854", value: body });
      expect(r.admit).toBe(true);
    });
  });
});
