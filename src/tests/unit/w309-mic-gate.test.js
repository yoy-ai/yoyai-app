/**
 * [W309-u2] STT MIC GATE — mic 掣：電話收埋／desktop+tablet 顯示
 * Mission: m-chatlink-rnd-20261024 / Chat Link v2 / W309 unit 2
 * Gap closed: the 🎤 PTT mic button + "Tap to talk" settings row appeared on
 * PHONES too — but webkitSpeechRecognition is dead in iOS PWA/standalone and
 * phone chat already has OS-level voice typing. A button that mostly fails is
 * dishonest UI. Now: _sttDeviceClass() gates the button (_applyMicSetting),
 * hides the settings row on phones, and startVoice() refuses honestly even if
 * forced visible. Tablet = iPad UA / desktop-mode iPad (MacIntel+touch) /
 * Android WITHOUT "Mobile" — same family as W307 gate.
 *
 * A. Source assertions (chat.js wiring + index.html row id)
 * B. REAL classifier logic extracted from chat.js, run against fake navigators
 * C. Regression (W304-W309-u1 markers + persistence intact + node --check)
 */
import { describe, test, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const chatJs = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "chat.js"), "utf8");
const idxHtml = () => fs.readFileSync(path.join(ROOT, "deploy", "chat-web", "index.html"), "utf8");

// Extract the REAL classifier from chat.js and run it against a fake navigator —
// tests the shipped code, not a re-implementation.
function classify(fakeNav) {
  const src = chatJs();
  const m = src.match(/function _sttDeviceClass\(\) \{[\s\S]*?\n\}/);
  if (!m) throw new Error("_sttDeviceClass not found in chat.js");
  return new Function("navigator", m[0] + "\nreturn _sttDeviceClass();")(fakeNav);
}

// ── A. Source assertions ─────────────────────────────────────────────────
describe("A. wiring — phone hides mic button + settings row, honest guard", () => {
  test("A1 classifier exists and detects phone/tablet the W307 way", () => {
    const src = chatJs();
    expect(src).toMatch(/function _sttDeviceClass\(\)/);
    expect(src).toMatch(/iPhone\|iPod/); // iPhone/iPod = phone
    expect(src).toMatch(/Android\/i\.test\(ua\) && \/Mobile\/i\.test\(ua\)/); // Android+Mobile = phone
    expect(src).toMatch(/navigator\.platform === 'MacIntel' && \(navigator\.maxTouchPoints \|\| 0\) > 1/); // desktop-mode iPad = tablet
    expect(src).toMatch(/Android\/i\.test\(ua\) && !\/Mobile\/i\.test\(ua\)/); // Android tablet
    expect(src).toMatch(/micAllowed: !isPhone/); // desktop+tablet allowed
  });

  test("A2 startVoice refuses honestly on phones BEFORE touching SpeechRecognition", () => {
    const src = chatJs();
    const guard = src.indexOf("if (!_micAllowedDevice) {");
    const sr = src.indexOf("window.SpeechRecognition || window.webkitSpeechRecognition");
    expect(guard).toBeGreaterThan(-1);
    expect(sr).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(sr); // guard first — no SR object ever created on phone
    // honest message + return, no silent fail
    const guardBlock = src.slice(guard, guard + 420);
    expect(guardBlock).toMatch(/addSys\(/);
    expect(guardBlock).toMatch(/return;/);
  });

  test("A3 _applyMicSetting gates display AND stopRecognition on device class", () => {
    const src = chatJs();
    const fn = src.slice(src.indexOf("function _applyMicSetting"), src.indexOf("function _applyMicSetting") + 500);
    expect(fn).toMatch(/enabled && _micAllowedDevice/); // settings ON is not enough on a phone
    expect(fn).toMatch(/btn\.style\.display = _show \? 'flex' : 'none'/);
    expect(fn).toMatch(/if \(!_show && _sttActive\) stopRecognition\(\)/); // was-listening → stop even on phone
  });

  test("A4 index.html settings row has id cs-mic-row + chat.js hides it on phones (DOM-ready safe)", () => {
    expect(idxHtml()).toMatch(/cs-toggle-row" id="cs-mic-row"/);
    const src = chatJs();
    expect(src).toMatch(/_w309HideMicRowOnPhone/);
    expect(src).toMatch(/getElementById\('cs-mic-row'\)/);
    // DOM-ready safe: script may load before body parsed
    expect(src).toMatch(
      /document\.readyState === 'loading' \? document\.addEventListener\('DOMContentLoaded', hide\) : hide\(\)/,
    );
  });

  test("A5 persistence untouched — boot still reads yoy-mic-enabled and applies", () => {
    const src = chatJs();
    expect(src).toMatch(/localStorage\.getItem\('yoy-mic-enabled'\) === '1'/);
    expect(src).toMatch(/_lsSet\('yoy-mic-enabled', micOn \? '1' : '0'\)/);
    expect(src).toMatch(/_applyMicSetting\(micOn\)/); // gate lives INSIDE, not by deleting the call
  });

  test("A6 toggleMicSetting live-apply path intact", () => {
    const src = chatJs();
    expect(src).toMatch(/window\.toggleMicSetting = function\(checked\)/);
    expect(src).toMatch(/_applyMicSetting\(checked\)/);
  });
});

// ── B. REAL classifier against fake navigators ───────────────────────────
describe("B. classifier — phone hidden / tablet+desktop shown", () => {
  test("B1 iPhone and iPod are phones → mic hidden", () => {
    for (const ua of [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
      "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)",
    ]) {
      const c = classify({ userAgent: ua, platform: "iPhone", maxTouchPoints: 5 });
      expect(c.isPhone).toBe(true);
      expect(c.micAllowed).toBe(false);
    }
  });

  test("B2 Android phone (Mobile token) is a phone → mic hidden", () => {
    const c = classify({
      userAgent:
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
      platform: "Linux armv8l",
      maxTouchPoints: 5,
    });
    expect(c.isPhone).toBe(true);
    expect(c.micAllowed).toBe(false);
  });

  test("B3 tablets allowed: iPad UA / desktop-mode iPad (MacIntel+touch) / Android without Mobile", () => {
    const ipad = classify({
      userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)",
      platform: "MacIntel",
      maxTouchPoints: 5,
    });
    expect(ipad.isTablet).toBe(true);
    expect(ipad.micAllowed).toBe(true);

    const desktopModeIPad = classify({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      platform: "MacIntel",
      maxTouchPoints: 5,
    });
    expect(desktopModeIPad.isTablet).toBe(true);
    expect(desktopModeIPad.micAllowed).toBe(true);

    const androidTab = classify({
      userAgent:
        "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      platform: "Linux aarch64",
      maxTouchPoints: 5,
    });
    expect(androidTab.isTablet).toBe(true);
    expect(androidTab.micAllowed).toBe(true);
  });

  test("B4 real desktop (Macintosh, no touch) allowed, not tablet", () => {
    const c = classify({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0",
      platform: "MacIntel",
      maxTouchPoints: 0,
    });
    expect(c.isPhone).toBe(false);
    expect(c.isTablet).toBe(false);
    expect(c.micAllowed).toBe(true);
  });
});

// ── C. Regression ────────────────────────────────────────────────────────
describe("C. regression — earlier waves intact", () => {
  test("C1 W304-W309-u1 markers still present in phone chat.js", () => {
    const src = chatJs();
    expect(src).toMatch(/eyevu_frame/); // W308
    expect(src).toMatch(/delivery_failed/); // W306
    expect(src).toMatch(/voice_ack/); // W309-u1
    expect(src).toMatch(/Desktop voice OFF/); // W309-u1 toast copy
    // vbtn PTT wiring intact (index.html)
    const idx = idxHtml();
    expect(idx).toMatch(/id="vbtn"/);
    expect(idx).toMatch(/onpointerdown="startVoice\(event\)"/);
  });

  test("C2 node --check chat.js parses clean", () => {
    const out = execSync(`node --check "${path.join(ROOT, "deploy", "chat-web", "chat.js")}"`, { encoding: "utf8" });
    expect(out).toBe("");
  });
});
