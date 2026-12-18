/**
 * W2 Browser Automation — multi-window visibility regression tests.
 * Boss pain: multiple Chrome windows hold different logged-in accounts, but
 * the agent saw one flat tab list and could not tell which window had the
 * login it needed.
 *
 * W1 pains (tab-reuse / 404-hint / modal guards) are locked in
 * w1-browser-smooth.test.js — this suite locks W2 only.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CDP_SRC = path.resolve(__dirname, "../../tools/cdp-browser.js");
const HARNESS_SRC = path.resolve(__dirname, "../../app-control/harness-generator.js");
const CDP_ACT_SRC = path.resolve(__dirname, "../../app-control/harness-cdp-actions.js"); // [C510 pin-follows-code]
const cdpSrc = readFileSync(CDP_SRC, "utf8");
const harnessSrc = readFileSync(HARNESS_SRC, "utf8") + readFileSync(CDP_ACT_SRC, "utf8");

// ── Pure function under test ────────────────────────────────────────────────
// _groupTabsByWindow is pure (no Chrome needed) — exercise it directly.
// cdp-browser.js is CommonJS — bridge it into this ESM test via createRequire.
import { createRequire } from "node:module";
const require2 = createRequire(import.meta.url);
const cdp = require2("../../tools/cdp-browser.js");

describe("W2 — _groupTabsByWindow (pure grouping)", () => {
  it("exports the grouping helper", () => {
    expect(typeof cdp._groupTabsByWindow).toBe("function");
  });

  it("groups tabs by window id", () => {
    const tabs = [
      { id: "a", url: "https://mail.google.com" },
      { id: "b", url: "https://work.slack.com" },
      { id: "c", url: "https://personal.example.com" },
    ];
    const winMap = new Map([
      ["a", 101],
      ["b", 101],
      ["c", 202],
    ]);
    const groups = cdp._groupTabsByWindow(tabs, winMap);
    expect(groups.length).toBe(2);
    expect(groups[0].windowId).toBe(101);
    expect(groups[0].tabCount).toBe(2);
    expect(groups[1].windowId).toBe(202);
    expect(groups[1].tabCount).toBe(1);
  });

  it("never loses tabs with unknown window ids (single unknown bucket)", () => {
    const tabs = [
      { id: "a", url: "https://one.com" },
      { id: "b", url: "https://two.com" },
    ];
    const groups = cdp._groupTabsByWindow(tabs, null);
    expect(groups.length).toBe(1);
    expect(groups[0].windowId).toBe("unknown");
    expect(groups[0].tabs.length).toBe(2);
  });

  it("empty input yields empty groups", () => {
    expect(cdp._groupTabsByWindow([], new Map())).toEqual([]);
  });
});

describe("W2 — listWindows() (source contract)", () => {
  it("has the W2 marker", () => expect(cdpSrc.includes("[W2-MULTIWINDOW]")).toBe(true));
  it("uses Browser.getWindowForTarget for real window ids", () =>
    expect(/Browser\.getWindowForTarget/.test(cdpSrc)).toBe(true));
  it("exposes listWindows in module.exports", () => expect(typeof cdp.listWindows).toBe("function"));
});

describe("W2 — harness tab_list window-grouped output (source contract)", () => {
  it("prefers window-grouped view via listWindows", () => expect(/listWindows/.test(harnessSrc)).toBe(true));
  it("falls back to flat listTabs when listWindows unavailable", () =>
    expect(/typeof cdp\.listTabs !== "function"[\s\S]*tab_list error/.test(harnessSrc)).toBe(true));
  it("window lines carry w{n}:t{i} coordinates the agent can act on", () =>
    expect(/\[w\$\{w\.window\}:t\$\{t\.index\}\]/.test(harnessSrc)).toBe(true));
});
