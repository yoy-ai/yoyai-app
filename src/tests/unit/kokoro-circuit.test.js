/**
 * Kokoro circuit breaker (2026-11-20 TTS retry-storm fix).
 * Live repro: QAFlash logged "Worker init failed: Kokoro models missing" +
 * "TTS Kokoro chunk failed" every ~13s for hours, spawning a fresh Python
 * worker per attempt and never producing audio.
 */
const circuit = require("../../main/kokoro-circuit.js");

describe("kokoro-circuit", () => {
  beforeEach(() => circuit.reset());

  test("starts closed", () => {
    expect(circuit.isBlocked()).toBe(false);
    expect(circuit.blockedInfo()).toEqual({ blocked: false });
  });

  test("permanent failure (models missing) opens the breaker for 15 minutes", () => {
    const now = 1_000_000;
    circuit.recordFailure("Kokoro models missing → downloading to C:\\...\\kokoro-model", now);
    expect(circuit.isBlocked(now + 1000)).toBe(true);
    const info = circuit.blockedInfo(now + 60_000);
    expect(info.blocked).toBe(true);
    expect(info.retryAfterMs).toBe(circuit.OPEN_MS - 60_000);
    expect(info.reason).toContain("models missing");
  });

  test("transient failure does not open the breaker", () => {
    circuit.recordFailure("worker-not-running");
    expect(circuit.isBlocked()).toBe(false);
    expect(circuit._state.failures).toBe(1);
  });

  test("module-not-found / import errors also count as permanent", () => {
    for (const err of [
      "ModuleNotFoundError: No module named 'kokoro'",
      "ImportError: cannot import name 'KPipeline'",
      "no such file or directory: voices.bin",
    ]) {
      circuit.reset();
      circuit.recordFailure(err);
      expect(circuit.isBlocked(), err).toBe(true);
    }
  });

  test("log dedupe: the error is logged once per session, not per attempt", () => {
    expect(circuit.shouldLogOnce()).toBe(true);
    expect(circuit.shouldLogOnce()).toBe(false);
    expect(circuit.shouldLogOnce()).toBe(false);
    circuit.reset();
    expect(circuit.shouldLogOnce()).toBe(true);
  });

  test("breaker expires after the window", () => {
    const now = 5_000_000;
    circuit.recordFailure("Kokoro models missing", now);
    expect(circuit.isBlocked(now + circuit.OPEN_MS + 1)).toBe(false);
  });
});
