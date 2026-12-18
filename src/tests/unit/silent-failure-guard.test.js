/**
 * Regression guard — silent failures in health monitoring & task persistence.
 *
 * Background (2026-09-15): two P1 bugs shared one signature — an operational
 * failure was swallowed (`.catch(() => {})` / `logger.debug`) so the system
 * looked healthy while it was in fact permanently broken:
 *
 *   A. api-health-monitor.js — a failing poll/recovery check was logged at
 *      debug level only, so dead keys were never cooled down and every user
 *      turn re-hit the same dead provider ("agent stops, no response").
 *   B. task-store.js — directory/load/save failures were logged at debug level
 *      only, so scheduled tasks could vanish with no trace.
 *
 * Tests mock providers, so neither bug could ever be caught by behaviour
 * tests. This file guards the SOURCE SHAPE instead: operational failures in
 * these two files must be observable (logger.warn or higher), never silent.
 */
import { describe, it, expect } from "vitest";
import { readSource as read } from "../helpers/read-source.js";

describe("silent-failure guard", () => {
  describe("api-health-monitor.js", () => {
    const src = read("src/runtime/sdk/api-health-monitor.js");

    it("never swallows an async failure with an empty catch", () => {
      expect(src).not.toMatch(/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/);
    });

    it("exposes a diagnostic failure counter", () => {
      expect(src).toContain("_healthCheckFailures");
    });

    it("reports poll failures at warn level (not debug)", () => {
      expect(src).toMatch(/logger\.warn\("[^"]*Poll FAILED/);
    });

    it("reports startup-ping failures at warn level", () => {
      expect(src).toMatch(/logger\.warn\("[^"]*Startup ping FAILED/);
    });

    it("reports recovery-check failures at warn level", () => {
      // 2026-09-27 refactor: recovery path unified into _startupPingFail("recovery")
      // helper — failure still warn-level visible, message text changed.
      expect(src).toMatch(/_immediateRecoveryCheck[\s\S]*?_startupPingFail\("recovery"\)/);
    });
  });

  describe("task-store.js", () => {
    const src = read("src/runtime/scheduler/task-store.js");

    it("reports dir failures at warn level", () => {
      expect(src).toMatch(/logger\.warn\("\[TaskStore\] Dir error/);
    });

    it("reports load failures at warn level", () => {
      expect(src).toMatch(/logger\.warn\("\[TaskStore\] Load error/);
    });

    it("reports save failures at warn level", () => {
      const saveBlock = src.slice(src.indexOf("save(data) {"));
      expect(saveBlock).toMatch(/logger\.(warn|error)\(/);
      expect(saveBlock).not.toMatch(/logger\.debug\("[^"]*save/i);
    });

    it("keeps persistence synchronous so callers cannot race the write", () => {
      // 2026-10-17 DEEP: this used to pin writeFileSync to within 200 chars
      // of "save(data) {". The DEEP-155 atomic-write comment added inside
      // save() pushed the call to 305 chars and failed the guard even though
      // persistence was still synchronous. Assert the save() BODY instead of
      // a character distance, so documentation can never break the invariant.
      const start = src.indexOf("save(data) {");
      expect(start).toBeGreaterThan(-1);
      const tail = src.slice(start);
      const close = tail.search(/\r?\n {2}\}/);
      expect(close).toBeGreaterThan(0);
      const body = tail.slice(0, close);
      expect(body).toContain("writeFileSync");
      // A promise-based write would let callers race the on-disk file.
      expect(body).not.toMatch(/fs\.writeFile\s*\(|fs\.promises\.writeFile/);
    });
  });

  describe("logger contract", () => {
    const src = read("src/runtime/logger.js");

    it("warn always writes to stderr (no debug gate)", () => {
      // quote-agnostic: biome may reformat 'warn' to "warn" (same behaviour)
      const warnMatch = src.match(/level === .warn./);
      expect(warnMatch).not.toBeNull();
      const block = src.slice(warnMatch.index, warnMatch.index + 60);
      expect(block).toContain("process.stderr.write");
      expect(block).not.toContain("isDebug()");
    });
  });
});
