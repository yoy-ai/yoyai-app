/**
 * logger-write-hardening.test.js — Regression for 2026-09-25 ENOSPC fix.
 *
 * Before: logger.log() called process.stdout/stderr.write() unguarded. When the
 * stream was redirected to a log file and the disk filled, writeSync threw
 * ENOSPC → uncaughtException → the whole app crashed mid-task (crash.log).
 * After: every write is wrapped; logging can never be fatal.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const logger = require("../../runtime/logger.js");

afterEach(() => vi.restoreAllMocks());

describe("logger write hardening", () => {
  it("does not throw when stderr.write throws ENOSPC", () => {
    const boom = () => {
      const e = new Error("ENOSPC: no space left on device, write");
      e.code = "ENOSPC";
      throw e;
    };
    vi.spyOn(process.stderr, "write").mockImplementation(boom);
    expect(() => logger.error("disk full test")).not.toThrow();
    expect(() => logger.warn("disk full test")).not.toThrow();
  });

  it("does not throw when stdout.write throws EIO", () => {
    const boom = () => {
      const e = new Error("EIO: i/o error, write");
      e.code = "EIO";
      throw e;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(boom);
    expect(() => logger.info("io error test")).not.toThrow();
    expect(() => logger.debug("io error test")).not.toThrow();
  });

  it("survives unserializable (circular) log args", () => {
    const circular = {};
    circular.self = circular;
    expect(() => logger.warn("circular arg", circular)).not.toThrow();
  });
});
