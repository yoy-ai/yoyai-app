/**
 * perception-governor-keymatch.test.js — the gate must answer "is fresh structured
 * state available for this surface?", not "was it filed under the exact key I guessed?".
 *
 * Regression: state recorded under key "Safari" was invisible to a take_screenshot
 * call with no `app` arg (key "*"), so enforcement never fired in practice.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const gov = require("../../tools/perception-governor");

describe("perception-governor — key match across lanes", () => {
  beforeEach(() => gov.reset());

  it("blocks a screenshot when state exists under a DIFFERENT key", () => {
    gov.record({ surface: "desktop", key: "Safari", source: "a11y", payload: { elements: [1] } });
    const r = gov.preflight({ toolName: "take_screenshot", args: {} });
    expect(r.blocked).toBe(true);
    expect(r.entry.source).toBe("a11y");
    expect(r.entry.payload).toEqual({ elements: [1] });
  });

  it("still allows the capture when nothing has been perceived yet", () => {
    const r = gov.preflight({ toolName: "take_screenshot", args: {} });
    expect(r.blocked).toBe(false);
  });

  it("honours a declared pixel need regardless of cached state", () => {
    gov.record({ surface: "desktop", key: "Safari", source: "a11y", payload: {} });
    const r = gov.preflight({ toolName: "take_screenshot", args: { needPixels: true } });
    expect(r.blocked).toBe(false);
  });

  it("never blocks after a state-changing action invalidates the tree", () => {
    gov.record({ surface: "desktop", key: "Safari", source: "a11y", payload: {} });
    gov.invalidate("click");
    const r = gov.preflight({ toolName: "take_screenshot", args: {} });
    expect(r.blocked).toBe(false);
  });

  it("does not fall back across surfaces — a browser entry cannot answer desktop", () => {
    gov.record({ surface: "browser", key: "https://x.test", source: "dom", payload: { text: "x" } });
    const r = gov.preflight({ toolName: "take_screenshot", args: {} });
    expect(r.blocked).toBe(false);
  });

  it("counts what it avoided, so the fix is measurable", () => {
    gov.record({ surface: "desktop", key: "Safari", source: "a11y", payload: {} });
    gov.preflight({ toolName: "take_screenshot", args: {} });
    expect(gov.stats().avoided).toBe(1);
  });

  it("other tools are never gated", () => {
    gov.record({ surface: "desktop", key: "Safari", source: "a11y", payload: {} });
    expect(gov.preflight({ toolName: "web_get_text", args: {} }).blocked).toBe(false);
  });
});
