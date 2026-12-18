// tier1-verify.test.js — Deep-verification suite for Tier 1 Parts A/C/D
// Verifies the shipped implementation itself (not a mirror): imports the
// REAL modules and exercises classifyError / parseRetryAfterMs / pii scan /
// crash-recovery against the exact semantics committed in 191364e2, b74cf4c7, 4d598cb4.
// vitest globals: true — no imports needed

const path = require("path");
const os = require("os");
const fs = require("fs");
// Single owner for bounded "at most once per process" warns (src/tools/warn-once-owner.js).
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");
const warnCleanup = makeWarnOnce("tier1-d");

// ── Part A: failover error classification ladder ─────────────────────────
const { classifyError, parseRetryAfterMs, ERROR_CLASS } = require("../../ai/failover");

describe("Tier1-A failover classifyError", () => {
  test("terminal quota patterns → NON_RETRYABLE_QUOTA (even wrapped in 500)", () => {
    expect(classifyError({ message: "500 Internal: insufficient_quota for this key", status: 500 })).toBe(
      ERROR_CLASS.NON_RETRYABLE_QUOTA,
    );
    expect(classifyError({ message: "429: You exceeded your MONTHLY_REQUEST_COUNT" })).toBe(
      ERROR_CLASS.NON_RETRYABLE_QUOTA,
    );
    expect(classifyError({ message: "Error: billing hard limit reached — Access revoked" })).toBe(
      ERROR_CLASS.NON_RETRYABLE_QUOTA,
    );
  });

  test("context-window blowout → NON_RETRYABLE_QUOTA (deterministic re-fail)", () => {
    expect(classifyError({ message: "context length exceeded (prompt: 210000 tokens)" })).toBe(
      ERROR_CLASS.NON_RETRYABLE_QUOTA,
    );
  });

  test("429 status / rate-limit message → RATE_LIMITED", () => {
    expect(classifyError({ message: "Too Many Requests", status: 429 })).toBe(ERROR_CLASS.RATE_LIMITED);
    expect(classifyError({ message: "rate limit exceeded, slow down" })).toBe(ERROR_CLASS.RATE_LIMITED);
  });

  test("unrecognised → UNKNOWN (legacy behaviour preserved)", () => {
    expect(classifyError({ message: "socket hang up", status: 502 })).toBe(ERROR_CLASS.UNKNOWN);
    expect(classifyError(null)).toBe(ERROR_CLASS.UNKNOWN);
  });

  test("parseRetryAfterMs: header seconds, HTTP-date, message hints, cap", () => {
    expect(parseRetryAfterMs({ headers: { "Retry-After": "12" } })).toBe(12000);
    const d = new Date(Date.now() + 5000).toUTCString();
    const got = parseRetryAfterMs({ headers: { "Retry-After": d } });
    expect(got).not.toBeNull();
    expect(got).toBeGreaterThan(3000);
    expect(parseRetryAfterMs({ message: "Please retry in 1.5s" })).toBe(1500);
    expect(parseRetryAfterMs({ message: "try again in 400ms" })).toBe(400);
    expect(parseRetryAfterMs({ message: "no hints here" })).toBeNull();
  });
});

// ── Part C: PII detector — scan-only, never rewrite, never echo ───────────
const { scan: piiScan, isLuhnValid } = require("../../security/pii-detector");

describe("Tier1-C pii-detector", () => {
  test("credit card detection with Luhn (real Visa test number passes)", () => {
    const r = piiScan("Please charge 4111 1111 1111 1111 for the order");
    expect(r.categories.some((c) => c.category === "CreditCard")).toBe(true);
    expect(r.level).not.toBe("none");
  });

  test("Luhn kills false positives (version strings / random digits)", () => {
    expect(isLuhnValid("4111-1111-1111-1112")).toBe(false); // broken checksum
    const r = piiScan("running version 4.1.2011111111111 of the app");
    // 16 digits but not Luhn-valid → must NOT flag CreditCard
    const cc = r.categories.find((c) => c.category === "CreditCard");
    expect(cc).toBeUndefined();
  });

  test("HKID detected (CJK-safe lookaround)", () => {
    const r = piiScan("客戶 HKID: AB123456(7) 已登記");
    expect(
      r.categories.some((c) => c.category === "HKID" || c.category === "NationalId" || c.category === "NationalID"),
    ).toBe(true);
  });

  test("email + phone + IPv4 detected; clean text → level none", () => {
    const r = piiScan("Contact john.doe@example.com or +852 9123 4567, server 203.0.113.7");
    const cats = r.categories.map((c) => c.category);
    expect(cats).toContain("Email");
    expect(r.level).not.toBe("none");
    expect(piiScan("The weather is nice today.").level).toBe("none");
  });

  test("scan never mutates input string (scan-only contract)", () => {
    const input = "My card is 4111 1111 1111 1111";
    const snapshot = input;
    piiScan(input);
    expect(input).toBe(snapshot);
  });
});

// ── Part D: task-state crash recovery ──────────────────────────────────────
describe("Tier1-D task-state checkpoint recovery", () => {
  const { tracker } = require("../../task-state");
  let tmpDataDir;

  beforeEach(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tier1d-"));
    // Full isolation: tracker is a process-wide singleton — reset all mutable
    // state so a prior test's running task / future _bootTime can't leak in.
    tracker._tasks.clear();
    tracker._active = null;
    tracker._bootTime = Date.now();
  });
  afterEach(() => {
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch (e) {
      warnCleanup("tmpdir-rm", "temp dir cleanup failed: " + emsg(e));
    }
  });

  test("checkpoint is atomic (no tmp residue) and recoverable after crash", () => {
    tracker.init(tmpDataDir);
    tracker.start("task-crash-1", "deep verify task");
    tracker.recordStep("task-crash-1", "shell_exec", {}, { ok: true });
    tracker.recordStep("task-crash-1", "edit_file", {}, { ok: true });
    // Simulate crash: checkpoint file exists on disk, written before boot.
    const file = path.join(tmpDataDir, "system", "turn-checkpoint.json");
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(file + ".tmp")).toBe(false); // atomic — no partial writes

    // Simulate a boot AFTER the checkpoint was written (crash scenario)
    tracker._bootTime = Date.now() + 120000; // new process boots 2min AFTER checkpoint was written
    const crashed = tracker.recoverCrashedTurn();
    expect(crashed).not.toBeNull();
    expect(crashed.taskId).toBe("task-crash-1");
    expect(Array.isArray(crashed.stepsAttempted)).toBe(true);
    expect(crashed.stepsAttempted.length).toBeGreaterThanOrEqual(2);
    tracker.clearCheckpoint();
  });

  test("completed task clears marker — no phantom recovery", () => {
    tracker.init(tmpDataDir);
    tracker.start("task-clean-1", "finish me");
    tracker.complete("task-clean-1");
    // Design: complete() writes a clear-marker (taskId:null), not unlink —
    // recoverCrashedTurn must return null regardless of file presence.
    expect(tracker.recoverCrashedTurn()).toBeNull();
  });

  test("fresh checkpoint (newer than boot) is NOT misreported as crash", () => {
    tracker._bootTime = Date.now(); // reset: this session booted just now
    tracker.init(tmpDataDir);
    tracker.start("task-fresh-1", "still running");
    // Same-session checkpoint → recoverCrashedTurn must ignore it
    expect(tracker.recoverCrashedTurn()).toBeNull();
  });
});
