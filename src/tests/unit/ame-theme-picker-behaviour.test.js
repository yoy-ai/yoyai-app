/**
 * Theme picker — BEHAVIOUR, not just presence.
 *
 * The pins in ame-theme-picker-ui.test.js prove the control exists and is wired in source. This one
 * exercises the actual runtime contract with a real DOM: click a swatch → localStorage["YOY-theme"]
 * is written, exactly one swatch is active, aria-checked follows, and a relaunch (fresh DOM, stored
 * key) re-marks the same swatch. Without this, "the picker exists" could still mean "clicking it
 * changes nothing and the choice is lost on restart" — the original defect in a new costume.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { JSDOM } from "jsdom";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const PROFILES_SRC = readFileSync(join(ROOT, "src/renderer/js/personality-profiles.js"), "utf8");

const SWATCHES = ["default", "blue", "green", "sunset", "dark"];

function makeDom(storedTheme) {
  const markup = `<div id="theme-picker" role="radiogroup">${SWATCHES.map(
    (t) => `<button type="button" class="theme-btn" data-theme="${t}" role="radio" aria-checked="false"></button>`,
  ).join("")}</div>`;
  const dom = new JSDOM(`<!doctype html><html><body>${markup}</body></html>`, {
    url: "http://localhost/",
    runScripts: "outside-only",
  });
  const { window } = dom;
  if (storedTheme) window.localStorage.setItem("YOY-theme", storedTheme);
  // applyTheme() lives in index-tail.js (15k-line file) — stub only the side effect this contract
  // depends on, so the test measures the picker's behaviour and not unrelated rendering.
  const applied = [];
  window.applyTheme = (theme) => {
    applied.push(theme);
    window.localStorage.setItem("YOY-theme", theme);
  };
  window.showToast = () => {};
  // personality-profiles.js is a browser script: it expects its sibling helpers to already exist on
  // window. Stub the ones it touches at load so the test measures the picker, not script ordering.
  window.applyPersonalityPreset = () => {};
  window.updateSliderLabel = () => {};
  window.renderSkillTags = () => {};
  window._escHtml = (s) => String(s);
  window.eval(PROFILES_SRC);
  return { window, applied };
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// personality-profiles.js byte move in this PR: the paste lane owner (MEMORY_EXPORT_PROMPT, _setPasteStatus, copyMemoryPrompt, pasteMemoryImport) is appended after clearChatHistory. Pure insertion (+N/-0): the theme picker code this test reads is untouched.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("theme picker — clicking a swatch persists the choice and survives a relaunch", () => {
  beforeEach(() => {
    delete global.window;
  });

  it("pickTheme writes the theme, applies it, and marks exactly one swatch active", () => {
    const { window, applied } = makeDom(null);
    const btn = window.document.querySelector('.theme-btn[data-theme="sunset"]');
    window.pickTheme("sunset", btn);

    expect(window.localStorage.getItem("YOY-theme")).toBe("sunset");
    expect(applied).toEqual(["sunset"]);

    const active = window.document.querySelectorAll(".theme-btn.active");
    expect(active.length).toBe(1);
    expect(active[0].getAttribute("data-theme")).toBe("sunset");
    expect(active[0].getAttribute("aria-checked")).toBe("true");
  });

  it("switching themes moves the active state instead of accumulating it", () => {
    const { window } = makeDom(null);
    window.pickTheme("green", window.document.querySelector('.theme-btn[data-theme="green"]'));
    window.pickTheme("dark", window.document.querySelector('.theme-btn[data-theme="dark"]'));

    const active = [...window.document.querySelectorAll(".theme-btn.active")].map((b) => b.getAttribute("data-theme"));
    expect(active).toEqual(["dark"]);
    expect(window.localStorage.getItem("YOY-theme")).toBe("dark");
  });

  it("a relaunch re-marks the stored theme (the picker is not a one-way door)", () => {
    const { window } = makeDom("sunset");
    const marked = window.syncThemeUI();
    expect(marked).toBe("sunset");
    const active = window.document.querySelectorAll(".theme-btn.active");
    expect(active.length).toBe(1);
    expect(active[0].getAttribute("data-theme")).toBe("sunset");
  });

  it("no stored theme means default, never an empty picker", () => {
    const { window } = makeDom(null);
    expect(window.syncThemeUI()).toBe("default");
    expect(window.document.querySelector('.theme-btn[data-theme="default"]').getAttribute("aria-checked")).toBe("true");
  });

  it("locked/unreadable storage cannot break the picker render", () => {
    const { window } = makeDom(null);
    Object.defineProperty(window.localStorage, "getItem", {
      value: () => {
        throw new Error(`SecurityError: access denied`);
      },
    });
    expect(() => window.syncThemeUI()).not.toThrow();
    // A read failure degrades to "default" — the panel must still show WHICH theme is in force
    // (boot will have applied default too) rather than rendering as if no theme were selected.
    expect(window.syncThemeUI()).toBe("default");
    expect(window.document.querySelector('.theme-btn[data-theme="default"]').getAttribute("aria-checked")).toBe("true");
  });
});

// [guard-drift re-anchor 2026-12-20] pinned source touched by the Personality Profiles UI restore (F1/F4/F5);
// assertions unchanged — re-verified green by running the suite.
