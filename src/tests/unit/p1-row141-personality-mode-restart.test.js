// p1-row141-personality-mode-restart.test.js — pins #141 (A2/personality): "Personality mode
// NOT restored after restart."
//
// DEFECT SHAPE (user-feels-it): the user clicks the "Witty" chip. selectMode() wrote #p-mode and
// saved mode=witty, but the restore path painted the chips with its OWN inline loop that only set
// style.* — never .active, never aria-pressed. So the disk said witty while the UI said Normal,
// in-session and after every restart (split-brain: two painters for one control).
//
// FIX PINNED: 93626f56c "fix(settings): .mode-chip single painter — restore delegates to
// selectMode (P1 split-brain)" (#4355) — settings-loaders.js dropped its inline loop and now
// calls window.selectMode(m, chip); personality-profiles.js exports it.
//
// HOW: REAL markup (the #mode-chips block cut from index.html) + REAL renderer scripts loaded in
// index.html order into one JSDOM, the real inline onclick chip is clicked, then a full restart
// is simulated (fresh DOM + the payload the app actually saved) and the boot restore path runs.
// No function is re-implemented here — if a painter regresses, this goes RED.
//
// RED on parent of 93626f56c: "after restart: witty chip .active" and "aria-pressed" fail.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const R = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const indexHtml = R("src/renderer/index.html");

// Real chip markup: the #mode-chips tag through the hidden #p-mode input.
const chipsIdx = indexHtml.indexOf('id="mode-chips"');
const chipsOpen = indexHtml.lastIndexOf("<", chipsIdx);
const pModeIdx = indexHtml.indexOf('id="p-mode"', chipsIdx);
const chipsMarkup = indexHtml.slice(chipsOpen, indexHtml.indexOf(">", pModeIdx) + 1);

// Real renderer scripts in the exact order index.html loads them.
const TO_LOAD = [
  "tts-data-constants.js",
  "voice-populate-family.js",
  "personality-settings.js",
  "personality-profiles.js",
  "settings-loaders.js",
];

let jsdomErrors = 0;
function boot(persisted) {
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => {
    jsdomErrors++;
    if (jsdomErrors <= 6) console.error("[jsdom] " + String(e && e.message).slice(0, 180));
  });
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="content-personality">' + chipsMarkup + "</div></body></html>",
    { runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/", virtualConsole: vc },
  );
  const w = dom.window;
  const saved = [];
  w.YOY = new Proxy(
    {
      loadPersonality: async () => persisted,
      loadConfig: async () => ({ personality: persisted }),
      invoke: async () => ({ success: true, platform: "darwin", voices: [] }),
      savePersonality: async (p) => {
        saved.push(p);
        return { success: true };
      },
    },
    { get: (t, k) => (k in t ? t[k] : async () => ({})) },
  );
  for (const n of [
    "showToast",
    "noteSwallowed",
    "flashSaveButton",
    "restoreChatInputFocus",
    "_invalidateTTSCache",
    "yoyWarnOnce",
  ]) {
    w[n] = () => {};
  }
  w.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });
  for (const n of ["IntersectionObserver", "ResizeObserver"]) {
    w[n] = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  for (const name of TO_LOAD) {
    const el = w.document.createElement("script");
    el.textContent = R("src/renderer/js/" + name) + "\n//# sourceURL=" + name;
    w.document.body.appendChild(el);
  }
  return { w, saved };
}

const chip = (doc, m) => doc.querySelector('.mode-chip[data-mode="' + m + '"]');

describe("#141 personality mode — chip click, save payload, restart restore", () => {
  it("loads the real painters (harness sanity — a failed script load is not a pass)", () => {
    const a = boot({ mode: "normal" });
    expect(typeof a.w.selectMode).toBe("function");
    expect(typeof a.w.savePersonality).toBe("function");
    expect(typeof a.w.loadPersonalitySettings).toBe("function");
    expect(a.w.document.querySelectorAll(".mode-chip").length).toBe(6);
  });

  it("chip .active switches in-session when the real Witty chip is clicked", () => {
    const a = boot({ mode: "normal" });
    const d = a.w.document;
    expect(chip(d, "normal").classList.contains("active")).toBe(true);
    chip(d, "witty").click(); // inline onclick="selectMode('witty', this)"
    expect(chip(d, "witty").classList.contains("active")).toBe(true);
    expect(chip(d, "witty").getAttribute("aria-pressed")).toBe("true");
    expect(chip(d, "normal").classList.contains("active")).toBe(false);
    expect(chip(d, "normal").getAttribute("aria-pressed")).toBe("false");
    expect(d.getElementById("p-mode").value).toBe("witty");
  });

  it("savePersonality payload carries mode=witty", async () => {
    const a = boot({ mode: "normal" });
    const d = a.w.document;
    chip(d, "witty").click();
    await a.w.savePersonality(undefined, { silent: true }); // what the debounced auto-save calls
    expect(a.saved).toHaveLength(1);
    expect(a.saved[0].mode).toBe("witty");
    // saving must not re-paint the chip back to the shipped default
    expect(chip(d, "witty").classList.contains("active")).toBe(true);
  });

  it("loadPersonalitySettings restores Witty after a full restart", async () => {
    // Session 1: click + save, keep the payload the app actually persisted.
    const a = boot({ mode: "normal" });
    chip(a.w.document, "witty").click();
    await a.w.savePersonality(undefined, { silent: true });
    const persisted = a.saved[0];
    expect(persisted && persisted.mode).toBe("witty");

    // Session 2: fresh DOM (ships Normal active) + the saved config + the boot restore path.
    const b = boot(persisted);
    const d = b.w.document;
    expect(chip(d, "normal").classList.contains("active")).toBe(true); // shipped state before restore
    await b.w.loadPersonalitySettings();
    expect(chip(d, "witty").classList.contains("active")).toBe(true);
    expect(chip(d, "witty").getAttribute("aria-pressed")).toBe("true");
    expect(chip(d, "normal").classList.contains("active")).toBe(false);
    expect(d.getElementById("p-mode").value).toBe("witty");
  });
});
