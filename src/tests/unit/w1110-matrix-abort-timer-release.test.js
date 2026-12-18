/**
 * W1110 — Matrix handler timer hygiene pins.
 *
 * Two real defects fixed in src/chatroom/matrix.js:
 *
 *  A1  The /sync abort timer was bound to `const timeout` and cleared ONLY on
 *      the happy path (`clearTimeout(timeout)` after the awaited fetch). Any
 *      fetch throw — offline, DNS, AbortError — skipped the clear, so the 15s
 *      timer stayed armed: it later aborted an already-settled request and kept
 *      a handle alive on the event loop. Fixed with try/finally + guarded unref.
 *
 *  A2  The 3s long-poll interval was never unref'd. It is app-lifetime and only
 *      cleared by stop(); without unref a live poll pins the main process open
 *      on quit. Fixed with a guarded unref (stop() still clears it explicitly).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = readFileSync(path.resolve(__dirname, "../../chatroom/matrix.js"), "utf8");

describe("W1110 matrix abort-timer release", () => {
  it("A1: abort timer is bound to a handle", () => {
    expect(SRC).toContain("const abortTimer = setTimeout(() => controller.abort()");
  });

  it("A1: does NOT regress to the unbound `const timeout` shape", () => {
    expect(SRC).not.toContain("clearTimeout(timeout);");
  });

  it("A1: clearTimeout lives in a finally block (all paths release)", () => {
    const finallyIdx = SRC.indexOf("} finally {\n        clearTimeout(abortTimer);");
    expect(finallyIdx).toBeGreaterThan(0);
    // The clear must come AFTER the fetch, inside the finally that guards it.
    const fetchIdx = SRC.indexOf("resp = await fetch(url,");
    expect(fetchIdx).toBeGreaterThan(0);
    expect(finallyIdx).toBeGreaterThan(fetchIdx);
  });

  it("A1: abort timer is unref'd with a typeof guard", () => {
    expect(SRC).toContain('if (abortTimer && typeof abortTimer.unref === "function")');
  });
});

describe("W1110 matrix poll-interval unref", () => {
  it("A2: poll interval unref'd behind a typeof guard", () => {
    expect(SRC).toContain('if (this.pollInterval && typeof this.pollInterval.unref === "function")');
  });

  it("A2: unref happens right after the interval is armed (not orphaned)", () => {
    const armIdx = SRC.indexOf("this.pollInterval = setInterval(async () => {");
    const unrefIdx = SRC.indexOf("this.pollInterval.unref()");
    expect(armIdx).toBeGreaterThan(0);
    expect(unrefIdx).toBeGreaterThan(armIdx);
    expect(unrefIdx - armIdx).toBeLessThan(800); // C1001 re-pin: 67c2e1b7e (W1109-C1 rejection guard) grew the band 600->755; sanctioned production growth, 5.8% headroom
  });

  it("A2: stop() still clears the interval (unref is not a substitute)", () => {
    const stopIdx = SRC.indexOf("  stop() {");
    expect(stopIdx).toBeGreaterThan(0);
    const stopBody = SRC.slice(stopIdx, stopIdx + 500);
    expect(stopBody).toContain("clearInterval(this.pollInterval)");
    expect(stopBody).toContain("this.pollInterval = null");
  });
});
