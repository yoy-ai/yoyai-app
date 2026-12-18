/**
 * w1220 — web_agent_click: native <select> pre-flight guard.
 *
 * CONTRACT THIS LOCKS DOWN
 * ------------------------
 * A native <select> cannot be operated by a click: the browser only opens the
 * OS dropdown, no option is chosen, and _clickWithHeal comes back "click landed
 * but the page did not change" — so the model retries the same selector until
 * the run stalls. It must be pointed at web_agent_select instead (the real
 * dropdown tool in web-browser-agent-tasks.js).
 *
 * Static pins: this module is exercised through a live browser session, so the
 * repo's established idiom here is to pin the contract in source (same seam as
 * click-scope-miss.test.js).
 *   1. the tag probe runs BEFORE _clickWithHeal
 *   2. a native SELECT returns a blocked, actionable payload (never a click)
 *   3. the payload names web_agent_select (the tool that actually works)
 *   4. a probe failure is bounded by the lane-b warn-once owner (no empty catch)
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "../../tools/web-browser-agent-tools.js");

describe("w1220 web_agent_click — native <select> pre-flight guard", () => {
  const s = fs.readFileSync(SRC, "utf8");

  it("probes the clicked element's tag BEFORE _clickWithHeal runs", () => {
    const probeAt = s.indexOf("BU-gap select-guard 2026-12-18");
    expect(probeAt).toBeGreaterThan(-1);
    const clickAt = s.indexOf("await _clickWithHeal(S._agentPage, selector, label, 8000)", probeAt);
    expect(clickAt).toBeGreaterThan(probeAt);
  });

  it("blocks a native SELECT with an actionable payload instead of clicking", () => {
    expect(s).toMatch(/if \(_clickTag === "SELECT"\) \{/);
    expect(s).toMatch(/reason: "native_select"/);
    expect(s).toMatch(/blocked: true/);
  });

  it("points the model at web_agent_select with the selector and label/value", () => {
    expect(s).toMatch(/Use web_agent_select\(\{ selector: .* label:/);
    expect(s).toMatch(/web_agent_select\(\{ selector: .* value:/);
  });

  it("a probe failure is bounded by the lane-b warn-once owner (no empty catch)", () => {
    expect(s).toMatch(/_warnAgent\("select-probe"/);
  });
});
