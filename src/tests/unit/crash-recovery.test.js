/**
 * crash-recovery.test.js — Unit tests for crash recovery and nerve bus
 *
 * Tests:
 *   1. Nerve bus module load
 *   2. Status constants
 *   3. Threshold configuration
 *   4. Health monitoring interface
 *   5. Main process crash handlers
 *   6. Crash log configuration
 *
 * Run: npm test
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..");
const nerveBusPath = path.join(SRC, "chatroom", "nerve-bus.js");
const nerveEndpointsPath = path.join(SRC, "chatroom", "nerve-endpoints.js");
const mainJsPath = path.join(SRC, "main.js");

// ── 1. Module Load ────────────────────────────────────────────────────────────
describe("Crash Recovery — Module Load", () => {
  it("nerve-bus.js should load without error", () => {
    expect(() => require(nerveBusPath)).not.toThrow();
  });

  it("nerve-endpoints.js should load without error", () => {
    expect(() => require(nerveEndpointsPath)).not.toThrow();
  });
});

// ── 2. Status Constants ───────────────────────────────────────────────────────
describe("Crash Recovery — Status Constants", () => {
  it("nerve bus exports STATUS object", () => {
    const nb = require(nerveBusPath);
    expect(nb.STATUS).toBeDefined();
    expect(typeof nb.STATUS).toBe("object");
  });

  it("STATUS has HEALTHY constant", () => {
    const nb = require(nerveBusPath);
    expect(nb.STATUS.HEALTHY).toBe("healthy");
  });

  it("STATUS has DEGRADED constant", () => {
    const nb = require(nerveBusPath);
    expect(nb.STATUS.DEGRADED).toBe("degraded");
  });

  it("STATUS has FAILED constant", () => {
    const nb = require(nerveBusPath);
    expect(nb.STATUS.FAILED).toBe("failed");
  });
});

// ── 3. Threshold Configuration ────────────────────────────────────────────────
describe("Crash Recovery — Thresholds", () => {
  it("nerve bus exports THRESHOLDS object", () => {
    const nb = require(nerveBusPath);
    expect(nb.THRESHOLDS).toBeDefined();
    expect(typeof nb.THRESHOLDS).toBe("object");
  });

  it("THRESHOLDS has heartbeatTimeoutMs", () => {
    const nb = require(nerveBusPath);
    expect(nb.THRESHOLDS.heartbeatTimeoutMs).toBeDefined();
  });

  it("default heartbeat timeout is reasonable (60-300 seconds)", () => {
    const nb = require(nerveBusPath);
    const timeout = nb.THRESHOLDS.heartbeatTimeoutMs;
    if (typeof timeout === "object") {
      // Has per-subsystem timeouts
      const defaultTimeout = timeout.default;
      expect(defaultTimeout).toBeGreaterThanOrEqual(60000);
      expect(defaultTimeout).toBeLessThanOrEqual(300000);
    } else {
      expect(timeout).toBeGreaterThanOrEqual(60000);
      expect(timeout).toBeLessThanOrEqual(300000);
    }
  });
});

// ── 4. Health Monitoring Interface ────────────────────────────────────────────
describe("Crash Recovery — Health Monitoring", () => {
  it("nerve bus has getHealthReport or similar", () => {
    const src = fs.readFileSync(nerveBusPath, "utf8");
    const hasHealth = src.includes("getHealthReport") || src.includes("healthReport") || src.includes("getHealth");
    expect(hasHealth).toBe(true);
  });

  it("nerve bus extends EventEmitter", () => {
    const src = fs.readFileSync(nerveBusPath, "utf8");
    expect(src.includes("EventEmitter")).toBe(true);
  });
});

// ── 5. Main Process Crash Handlers ────────────────────────────────────────────
describe("Crash Recovery — Main Process Handlers", () => {
  const mainJs = fs.readFileSync(mainJsPath, "utf8");

  it("main.js has uncaughtException handler", () => {
    expect(/process\.on\(['"]uncaughtException['"]/.test(mainJs)).toBe(true);
  });

  it("main.js has unhandledRejection handler", () => {
    expect(/process\.on\(['"]unhandledRejection['"]/.test(mainJs)).toBe(true);
  });

  it("crash handler logs to crash.log", () => {
    expect(mainJs.includes("crash.log")).toBe(true);
  });

  it("crash handler does NOT call app.exit(1)", () => {
    const crashBlocks = mainJs.match(/process\.on\(['"]uncaughtException['"][\s\S]*?\}\);/g) || [];
    const hasExit1 = crashBlocks.some((b) => /app\.exit\(1\)|process\.exit\(1\)/.test(b));
    expect(hasExit1).toBe(false);
  });

  it("crash handler has keep-alive evidence", () => {
    const hasKeepAlive =
      mainJs.includes("Do NOT call app.exit") || mainJs.includes("keep process alive") || mainJs.includes("LOG ONLY");
    expect(hasKeepAlive).toBe(true);
  });
});

// ── 6. Crash Log Configuration ────────────────────────────────────────────────
describe("Crash Recovery — Crash Log Config", () => {
  // pins read their real owner; the C218 anchor copy in main.js was dead (debt 19→0)
  const mainJs = fs.readFileSync(path.join(SRC, "main", "crash-guard-zone.js"), "utf8");

  it("has crash loop detection", () => {
    expect(mainJs.includes("CRASH LOOP DETECTED") || mainJs.includes("CRASH_RATE_MAX")).toBe(true);
  });

  it("has crash log size cap", () => {
    expect(mainJs.includes("CRASH_LOG_MAX_BYTES") || mainJs.includes("5 * 1024 * 1024")).toBe(true);
  });

  it("has crash rate window configuration", () => {
    expect(mainJs.includes("CRASH_RATE_WINDOW") || mainJs.includes("CRASH_RATE_MAX")).toBe(true);
  });
});
