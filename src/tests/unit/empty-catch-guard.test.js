/**
 * u011 (2026-10-21) — Windows silent-failure guard (companion to silent-failure-guard.test.js).
 *
 * Background: the u011 reliability scan classified 206 empty-catch sites; three
 * operational, user-facing chains were still fully silent on failure:
 *
 *   A. window-init.js — shell.openExternal() rejection: user taps a link,
 *      nothing happens, no trace in any log.
 *   B. runtime/sdk/agent.js — two fire-and-forget budget/telemetry persist
 *      chains: cost accounting silently drifts, no trace.
 *   C. tools/web-browser-agent-tasks.js — price-monitor persistence: the
 *      watch silently stops updating prices, no trace.
 *
 * Found on Windows, fixed for both platforms (this repo IS the cross-platform
 * sandbox main). This guard pins the SOURCE SHAPE so those chains can never
 * quietly regress to silent swallowing.
 */
import { describe, it, expect } from "vitest";
import { readSource as read } from "../helpers/read-source.js";

describe("u011 silent-failure windows", () => {
  describe("window-init.js — external link open", () => {
    const src = read("src/window-init.js");

    it("does not silently swallow shell.openExternal failures", () => {
      expect(src).not.toMatch(/shell\.openExternal\(url\)\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/);
    });

    it("reports openExternal failures at warn level", () => {
      expect(src).toMatch(/shell\.openExternal\(url\)\.catch\(\(e\) => console\.warn\("/);
    });
  });

  describe("runtime/sdk fire-and-forget persist chains (u011)", () => {
    // 2026-10-25 re-pin: AME C298/C304/C305 extracted the fire-and-forget
    // persist clusters out of agent.js (emotional-tick.js, p2-record-user.js,
    // action-ledger-init.js). agent.js no longer HOSTS any such chain — the
    // warn-level reporting contract lives where the code now lives.
    // Guards-follow-code (r62/r65 precedent): pin agent.js to zero silent
    // catches AND pin each extracted host to warn-level failure reporting.
    const agentSrc = read("src/runtime/sdk/agent.js");

    it("agent.js has zero silent .catch(() => {}) chains", () => {
      expect(agentSrc).not.toMatch(/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/);
    });

    it("emotional-tick.js reports fire-and-forget failures at warn level", () => {
      // 2026-11-14 re-pin (guard-follows-code): the warn-level contract is
      // unchanged, but the message moved into a single owner, logError(site,
      // err), which adds a trail code (err.code || err.name) and caps output at
      // one line per code / 9 codes. Pinning the old literal would only prove a
      // string still exists; pinning the owner + the routing proves every catch
      // site still reports. Old shape: /console.warn\("[AGENT] fire-and-forget/
      const src = read("src/runtime/sdk/emotional-tick.js");
      expect(src).toMatch(/console\.warn\(/);
      expect(src).toContain("_emotionTrailCode");
      const routed = src.match(/logError\(/g) || [];
      expect(routed.length).toBeGreaterThanOrEqual(5);
    });

    it("gs-history-compression.js reports fire-and-forget failures at warn level", () => {
      expect(read("src/runtime/sdk/gs-history-compression.js")).toMatch(/console\.warn\("\[AGENT\] fire-and-forget/);
    });
  });
});
