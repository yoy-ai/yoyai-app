// [P3 LOG-POLLUTION FIX 2026-09-28] — logger choke-point redaction
// Regression: error objects (AI_RetryError…) carry requestBodyValues = the
// FULL user prompt nested in errors[]. 59 such lines = 480KB of main.log.
import { describe, it, expect, beforeEach, afterEach } from "vitest";

let captured = [];
let origErr, origOut;

beforeEach(() => {
  captured = [];
  origErr = process.stderr.write;
  origOut = process.stdout.write;
  process.stderr.write = (c) => {
    captured.push(String(c));
    return true;
  };
  process.stdout.write = (c) => {
    captured.push(String(c));
    return true;
  };
});

afterEach(() => {
  process.stderr.write = origErr;
  process.stdout.write = origOut;
});

import logger from "../../runtime/logger.js";

describe("P3 log redaction — choke point", () => {
  it("redacts nested requestBodyValues with byte count", () => {
    const fake = {
      name: "AI_RetryError",
      reason: "maxRetriesExceeded",
      errors: [
        { name: "AI_APICallError", requestBodyValues: { messages: [{ role: "user", content: "A".repeat(8000) }] } },
      ],
    };
    logger.error("stream failed", fake);
    const line = captured.join("");
    expect(line).not.toContain("AAAAAAAA");
    expect(line).toContain("<redacted:");
  });

  it("truncates giant object args to ~2K with marker", () => {
    logger.error("boom", { blob: "X".repeat(9000) });
    const line = captured.join("");
    expect(line.length).toBeLessThan(2400);
    expect(line).toContain("<truncated");
  });

  it("passes small args through verbatim", () => {
    logger.error("plain", { code: 429, msg: "rate limited" });
    expect(captured.join("")).toContain("rate limited");
  });

  it("leaves string-only messages untouched", () => {
    logger.error("just a string message");
    expect(captured.join("")).toContain("just a string message");
  });

  it("does not crash on circular objects", () => {
    const c = {};
    c.self = c;
    logger.error("circular", c);
    expect(captured.join("").length).toBeGreaterThan(0);
  });
});
