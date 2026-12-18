/**
 * phase2-memory.test.js
 * Unit tests for all 7 Phase 2 automatic memory classes.
 *
 * Covers:
 *   FailureDetector         — detect + capture failures
 *   LessonExtractor         — extract + save lessons from tasks
 *   SessionMilestoneDetector — detect + save conversation milestones
 *   SessionSummaryGenerator  — generate + save session summaries
 *   SessionMemoryLoader      — load memories at session start
 *   SessionContextManager    — track session state + messages
 *   ConversationContinuityManager — bridge previous session context
 *
 * Run: npm test
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

// ── Test helpers ──────────────────────────────────────────────────────────────

/** Create a temp dir, return its path. Cleaned up after each test. */
function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p2-test-"));
}

/** Minimal MemoryMetadata stub — tracks recordMemory calls */
function makeMemoryMetadataStub() {
  const recorded = [];
  return {
    recorded,
    recordMemory(key, meta) {
      recorded.push({ key, meta });
    },
    getByPriority(p) {
      return recorded.filter((r) => r.meta.priority === p);
    },
    getByDomain(d) {
      return recorded.filter((r) => r.meta.domain === d);
    },
    getByTag(t) {
      return recorded.filter((r) => (r.meta.tags || []).includes(t));
    },
    getRecent() {
      return recorded.slice(-5);
    },
  };
}

// ── FailureDetector ───────────────────────────────────────────────────────────

describe("FailureDetector", () => {
  const FailureDetector = require("../../runtime/sdk/memory/FailureDetector");
  let tmpDir, stub;

  beforeEach(() => {
    tmpDir = makeTempDir();
    stub = makeMemoryMetadataStub();
  });
  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it("detects an error failure", () => {
    fs.mkdirSync(path.join(tmpDir, "profile", "memories"), { recursive: true });
    const fd = new FailureDetector(tmpDir);
    const f = fd.detectFailure("SyntaxError: unexpected token");
    expect(f).not.toBeNull();
    expect(f.type).toBe("error");
  });

  it("detects a timeout failure", () => {
    const fd = new FailureDetector(tmpDir);
    const f = fd.detectFailure("Request timeout after 30s");
    expect(f.type).toBe("timeout");
  });

  it("detects a blocker failure", () => {
    const fd = new FailureDetector(tmpDir);
    const f = fd.detectFailure("Task blocked, unable to proceed");
    expect(f.type).toBe("blocker");
  });

  it("returns null for non-failure text", () => {
    const fd = new FailureDetector(tmpDir);
    expect(fd.detectFailure("Everything is working great!")).toBeNull();
  });

  it("returns null for empty/null input", () => {
    const fd = new FailureDetector(tmpDir);
    expect(fd.detectFailure("")).toBeNull();
    expect(fd.detectFailure(null)).toBeNull();
  });

  it("calculates severity correctly", () => {
    const fd = new FailureDetector(tmpDir);
    expect(fd.calculateSeverity("fatal crash")).toBe("critical");
    expect(fd.calculateSeverity("error occurred")).toBe("high");
    expect(fd.calculateSeverity("warning sign")).toBe("medium");
    expect(fd.calculateSeverity("everything looks fine")).toBe("low");
  });

  it("captureFailure writes file to dci/learning dir", async () => {
    const fd = new FailureDetector(tmpDir);
    const f = fd.detectFailure("SyntaxError: crash in parser module");
    const ok = await fd.captureFailure(f);
    expect(ok).toBe(true);
    // [P0 2026-08-23] failures now write to profile/memories/dci/learning (not memories root)
    const learningDir = path.join(tmpDir, "profile", "memories", "dci", "learning");
    const files = fs.readdirSync(learningDir);
    expect(files.some((f) => f.startsWith("failure_"))).toBe(true);
  });

  it("captureFailure skips low severity", async () => {
    const fd = new FailureDetector(tmpDir);
    const ok = await fd.captureFailure({ severity: "low", type: "logic", description: "x" });
    expect(ok).toBe(false);
  });

  it("records in MemoryMetadata when provided", async () => {
    const fd = new FailureDetector(tmpDir, stub);
    const f = fd.detectFailure("Critical crash in main loop");
    await fd.captureFailure(f);
    expect(stub.recorded.length).toBeGreaterThan(0);
    expect(stub.recorded[0].meta.tags).toContain("failure");
  });

  it("extractResolution finds fix lines", () => {
    const fd = new FailureDetector(tmpDir);
    const r = fd.extractResolution("The app crashed.\nfixed by updating deps.\nDone.");
    expect(r).toMatch(/fixed/i);
  });

  it("captureFailure rejects sub-20-char noise descriptions (quality gate)", async () => {
    const fd = new FailureDetector(tmpDir);
    const ok = await fd.captureFailure({ severity: "high", type: "error", description: "test error" });
    expect(ok).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "profile", "memories"))).toBe(false);
  });

  it("captureFailure creates learning dir for real failures", async () => {
    const fd = new FailureDetector(tmpDir);
    const f = {
      severity: "high",
      type: "error",
      description: "Deployment failed with missing env var",
      evidence: { tool: "shell_exec", output: "Error: DATABASE_URL is not defined" },
    };
    await fd.captureFailure(f);
    expect(fs.existsSync(path.join(tmpDir, "profile", "memories", "dci", "learning"))).toBe(true);
  });

  it("captureFailure refuses a failure with no evidence of what broke (a claim, not a record)", async () => {
    // Regression: "Deployment failed" with nothing behind it is a sentence, not
    // something another agent can act on. Without evidence the file is a rumour.
    const fd = new FailureDetector(tmpDir);
    const ok = await fd.captureFailure({
      severity: "high",
      type: "error",
      description: "Deployment failed with missing env var",
    });
    expect(ok).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "profile", "memories"))).toBe(false);
  });

  it("does not treat a completed assistant reply as a failure report (43% of a 364-file week)", () => {
    // Regression: detectFailure() scanned the agent's OWN final reply. A reply
    // that mentions a crash it had already fixed matched /crash|error|修好/ and
    // its first 200 chars were written to disk as a "failure". A reply is the
    // outcome of the turn, not evidence that the turn failed.
    const fd = new FailureDetector(tmpDir);
    const reply =
      "Boss, CI is green now. Root cause: the loader budget was only tuned on macOS. " +
      "I fixed it in PR #5041 and verified 5/5 locally. The earlier crash was a " +
      "context overflow, already resolved.";
    expect(fd.detectFailure(reply, { source: "assistant_reply" })).toBeNull();
  });

  it("still detects a failure reported by a tool, not a reply", () => {
    const fd = new FailureDetector(tmpDir);
    const f = fd.detectFailure("Error: ECONNREFUSED when calling the registry", { source: "tool_output" });
    expect(f).not.toBeNull();
    expect(f.type).toBe("error");
  });
});

// ── LessonExtractor ───────────────────────────────────────────────────────────

describe("LessonExtractor", () => {
  const LessonExtractor = require("../../runtime/sdk/memory/LessonExtractor");
  let tmpDir, stub;

  beforeEach(() => {
    tmpDir = makeTempDir();
    stub = makeMemoryMetadataStub();
  });
  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it("extracts lesson from a failed task and writes file", async () => {
    const le = new LessonExtractor(tmpDir);
    const lesson = await le.extractLesson("Fix the bug in parser", {
      success: false,
      blockers: "circular dependency",
      solution: "refactored import order",
    });
    expect(lesson).not.toBeNull();
    expect(lesson.priority).toBe("high");
    const memoriesDir = path.join(tmpDir, "profile", "memories");
    expect(fs.existsSync(memoriesDir)).toBe(true);
  });

  it("rejects successful simple task with no substance (quality gate)", async () => {
    const le = new LessonExtractor(tmpDir);
    const lesson = await le.extractLesson("Simple greeting", { success: true });
    // [P0 2026-08-23] "Task: Simple greeting" = 21 chars < 80 gate → rejected outright
    expect(lesson).toBeNull();
    // And nothing must be written to disk
    expect(fs.existsSync(path.join(tmpDir, "profile", "memories", "dci", "learning"))).toBe(false);
  });

  it("generates correct tags from summary", () => {
    const le = new LessonExtractor(tmpDir);
    const tags = le.generateTags("bug fix in parser", {});
    expect(tags).toContain("bug_fix");
  });

  it("handles missing taskSummary gracefully", async () => {
    const le = new LessonExtractor(tmpDir);
    const r = await le.extractLesson(null, { success: true });
    expect(r).toBeNull();
  });

  it("records in MemoryMetadata when provided", async () => {
    const le = new LessonExtractor(tmpDir, stub);
    await le.extractLesson("Fix the integration between auth service and database", {
      success: false,
      blockers: "auth token expired during retry, session cache not invalidated",
      solution: "added token refresh with exponential backoff before retry",
    });
    expect(stub.recorded.length).toBeGreaterThan(0);
    expect(stub.recorded[0].meta.source).toBe("lesson_extractor");
  });

  it("rejects thin regex lessons without substance (quality gate)", async () => {
    const le = new LessonExtractor(tmpDir);
    const lesson = await le.extractLesson("Fix the integration", { success: false, blockers: "auth error" });
    // [P0 2026-08-23] 44-char content < 80-char gate — must be rejected
    expect(lesson).toBeNull();
  });

  it("formats lesson with solution and blockers", () => {
    const le = new LessonExtractor(tmpDir);
    const fmt = le.formatLesson("Deploy to prod", { solution: "Updated env vars", blockers: "Missing secret" }, {});
    expect(fmt).toContain("Deploy to prod");
    expect(fmt).toContain("Updated env vars");
    expect(fmt).toContain("Missing secret");
  });

  it("regex fallback does not write a successful turn's progress narration as a lesson", async () => {
    // Regression: on the regex path (no AI service) a SUCCESSFUL turn with tools
    // always wrote a lesson. `solution` came from a reply paragraph, so the file
    // was "what I did" — 54% of a 364-file week, none of it reusable. Without AI
    // extraction a successful turn cannot tell a rule from a log → write nothing.
    const le = new LessonExtractor(tmpDir);
    const lesson = await le.extractLesson("Audit the lesson library and open a PR", {
      success: true,
      toolsUsed: ["shell_exec", "search_code"],
      solution: "Rebased onto main, ran the tally script, and opened PR #5041 with the fix.",
      toolResults: [
        { tool: "shell_exec", output: "35 files, 12 rejected", success: true },
        { tool: "search_code", output: "3 matches", success: true },
      ],
    });
    expect(lesson).toBeNull();
    expect(fs.existsSync(path.join(tmpDir, "profile", "memories", "dci", "learning"))).toBe(false);
  });

  it("regex fallback still writes a partial-complete RESUME record (deliverable exists)", async () => {
    // The resume directive is the one thing a next session MUST see. A partial-
    // complete turn is not success narration — keep it.
    const le = new LessonExtractor(tmpDir);
    const toolResults = [];
    for (let i = 0; i < 17; i++) toolResults.push({ tool: "web_search", output: "ok-" + i, success: true });
    toolResults.push({ tool: "create_document", output: "File was not created", success: false });
    const lesson = await le.extractLesson("Tokyo 14 spots trip research", {
      success: false,
      toolResults,
      response: "Report saved to /tmp/tokyo.docx",
    });
    expect(lesson).not.toBeNull();
    expect(lesson.content.split("\n")[0]).toMatch(/PARTIAL COMPLETE/);
  });
});

// ── SessionMilestoneDetector ──────────────────────────────────────────────────

// SessionMilestoneDetector removed in legacy cleanup — module deleted

// ── SessionSummaryGenerator ───────────────────────────────────────────────────

// SessionSummaryGenerator removed in legacy cleanup — module deleted

// ── SessionMemoryLoader ───────────────────────────────────────────────────────

describe("SessionMemoryLoader", () => {
  it("should instantiate with dataDir and recallFn", () => {
    const SessionMemoryLoader = require("../../runtime/sdk/memory/SessionMemoryLoader");
    const loader = new SessionMemoryLoader("/tmp/test", () => Promise.resolve(""));
    expect(loader.dataDir).toBe("/tmp/test");
    expect(typeof loader.recallFn).toBe("function");
  });

  it("loadSessionStart returns memories array", async () => {
    const SessionMemoryLoader = require("../../runtime/sdk/memory/SessionMemoryLoader");
    const tmpDir = makeTempDir();
    const loader = new SessionMemoryLoader(tmpDir, () => Promise.resolve("some memory"));
    const result = await loader.loadSessionStart({});
    expect(Array.isArray(result)).toBe(true);
  });
});

// ── SessionContextManager ─────────────────────────────────────────────────────

describe("SessionContextManager", () => {
  const SessionContextManager = require("../../runtime/sdk/memory/SessionContextManager");

  it("startSession creates a session with id", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    const s = scm.startSession("test_sess_001");
    expect(s.id).toBe("test_sess_001");
    expect(s.messages).toEqual([]);
    expect(s.milestones).toEqual([]);
  });

  it("startSession auto-generates id if not provided", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    const s = scm.startSession();
    expect(s.id).toMatch(/^session_\d+$/);
  });

  it("addMessage appends to currentSession.messages", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    scm.startSession();
    scm.addMessage("user", "Hello");
    scm.addMessage("assistant", "Hi there");
    expect(scm.getCurrentSession().messages).toHaveLength(2);
    expect(scm.getCurrentSession().messages[0].role).toBe("user");
  });

  it("addMessage auto-starts session if not started", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    scm.addMessage("user", "Starting fresh");
    expect(scm.getCurrentSession()).not.toBeNull();
  });

  it("setContext stores key/value on currentSession", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    scm.startSession();
    scm.setContext("project", "YOY AI");
    expect(scm.getCurrentSession().context.project).toBe("YOY AI");
  });

  it("addMilestone appends milestone with timestamp", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    scm.startSession();
    scm.addMilestone({ type: "decision", content: "Chose PostgreSQL" });
    const ms = scm.getCurrentSession().milestones;
    expect(ms).toHaveLength(1);
    expect(ms[0].type).toBe("decision");
    expect(ms[0].timestamp).toBeDefined();
  });

  it("endSession closes session + pushes to history", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    scm.startSession("s1");
    scm.addMessage("user", "test");
    const ended = scm.endSession();
    expect(ended.id).toBe("s1");
    expect(ended.endTime).toBeDefined();
    expect(scm.getCurrentSession()).toBeNull();
    expect(scm.getSessionHistory()).toHaveLength(1);
  });

  it("endSession returns null if no active session", () => {
    const scm = new SessionContextManager("/tmp/fake", null);
    expect(scm.endSession()).toBeNull();
  });
});

// ── LessonExtractor admission — a real tool failure is a signal of its own ──
// [2026-12-09] phase2-triggers derives `success` from the assistant reply
// (`!failure`). Once FailureDetector stopped treating the reply as evidence, a
// turn whose tool genuinely threw but whose reply stayed calm was written as a
// clean SUCCESS. These pin the two halves of the fix: the digest entry carries
// an explicit outcome, and the extractor reads that outcome.

describe("LessonExtractor admission — tool-error digest entries", () => {
  const LessonExtractor = require("../../runtime/sdk/memory/LessonExtractor");
  const learningDirOf = (dir) => path.join(dir, "profile", "memories", "dci", "learning");

  it("a toolResults entry with success:false writes a lesson even when the top-level flag says success", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p2-toolerr-"));
    const le = new LessonExtractor(dir);
    // Exactly what a real turn looks like after the FailureDetector change:
    // reply was calm → `success: true` from `!failure`, but a tool threw.
    const toolResults = [];
    for (let i = 0; i < 5; i++) toolResults.push({ tool: "read_file", output: "ok-" + i, success: true });
    toolResults.push({ tool: "check_syntax", output: "❌ Unexpected token", success: false });
    const lesson = await le.extractLesson("Refactor the parser and verify it compiles", {
      success: true,
      solution: "Moved the helper into its own module and pointed both callers at it, then checked the result.",
      toolResults,
    });
    // The tool failure is the teachable part — it must not be dropped as a
    // "nothing went wrong" turn, and it must not be filed as a clean success.
    expect(lesson, "a real tool failure was dropped: lesson is null").toBeTruthy();
    expect(lesson.tags, "a turn with a failed tool was tagged as a clean success").toContain("failure");
  });

  it("the failed tool's own output lands in the lesson as evidence", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p2-toolerr-"));
    const le = new LessonExtractor(dir);
    const toolResults = [
      { tool: "read_file", output: "read 120 lines", success: true },
      { tool: "shell_exec", output: "❌ Command failed: exit 1", success: false },
    ];
    const lesson = await le.extractLesson("Run the gate and read the result", {
      success: true,
      solution: "Read the gate output and traced the failing line back to its source.",
      toolResults,
    });
    expect(lesson).toBeTruthy();
    expect(lesson.content).toContain("exit 1");
  });

  it("a calm success with no failed tool still writes nothing on the regex path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p2-toolerr-"));
    const le = new LessonExtractor(dir);
    const lesson = await le.extractLesson("Rebase the branch and open a pull request", {
      success: true,
      solution: "Rebased onto main, pushed the branch and opened the pull request.",
      toolResults: [
        { tool: "shell_exec", output: "Successfully rebased", success: true },
        { tool: "shell_exec", output: "remote: Create a pull request", success: true },
      ],
    });
    expect(lesson).toBe(null);
  });
});

// ── ConversationContinuityManager ────────────────────────────────────────────

// ConversationContinuityManager removed in legacy cleanup — module deleted
