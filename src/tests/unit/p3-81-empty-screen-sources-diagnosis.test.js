/**
 * p3-81-empty-screen-sources-diagnosis.test.js — [P3-81 2026-10-29]
 *
 * Fleet evidence (retained window, DavidParker):
 *
 *   take_screenshot failed: No screen sources found
 *     args: {"app":"Preview"}       2026-10-28T21:53:36.870Z
 *     args: {"app":"Preview"}       2026-10-28T22:17:17.750Z
 *
 * Six words for four different causes (display asleep / locked session, headless
 * Mac, Screen Recording TCC never granted, electron resolved outside Electron).
 * None of them is "take a screenshot again", which is what the model had to
 * guess — so the turn ended with the agent blind and the user told nothing.
 * Brian hit the sibling shape once (`Screenshot unavailable in the current
 * context.`, the 10s hang guard) with the same zero-diagnosis outcome.
 *
 * What the tool can actually tell apart, for free: ask desktopCapturer for
 * `types:["window"]`. Windows listed but zero screens ⇒ the compositor is alive,
 * the panel is asleep or the session is locked (self-serve: `caffeinate -u`).
 * Nothing listed either ⇒ permission/display problem that only the USER can fix,
 * and the model must say so out loud rather than silently lose the capability.
 *
 * [P3-140 2026-10-31] That window-count inference was MEASURED and found false:
 * on the live MacBook, desktopCapturer listed 5 window sources whose thumbnails
 * were all 0x0 / 0 bytes, listed 0 screen sources, reported
 * getMediaAccessStatus("screen") = "granted", and `/usr/sbin/screencapture -x`
 * produced a 3420x2214 PNG — the display was awake and the permission was fine.
 * Window sources enumerate even when capture is completely dead, so the message
 * now names the MEASURED permission status instead of inferring one, and the
 * native tier (P3-140) runs before any of this text is ever shown.
 *
 * These tests pin the wording contract, the probe routing for all three capture
 * sites, and the two opaque catch-alls (undefined desktopCapturer, hang guard).
 */
import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

const {
  applyScreenshotDevMixin,
} = require("../../tool-handlers/screenshot-dev-tools.js");

// [C521] capture-engine family moved verbatim to screenshot-capture-engine.js;
// [C523] entry bands moved verbatim to screenshot-entry-band.js;
// ratchet now reads the COMBINED source so every capture site stays locked.
const SOURCE = path.join(__dirname, "../../tool-handlers/screenshot-dev-tools.js");
const SOURCE_ENGINE = path.join(__dirname, "../../tool-handlers/screenshot-capture-engine.js");
const SOURCE_ENTRY = path.join(__dirname, "../../tool-handlers/screenshot-entry-band.js");

function mkHost() {
  class Host {}
  applyScreenshotDevMixin(Host);
  const h = new Host();
  h.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-81-"));
  h.__nut = { load: () => false }; // pin the Electron path
  return h;
}

describe("P3-81: an empty screen-source list must name the cause and the next step", () => {
  it("permission denied -> name the setting to change (measured, not inferred)", async () => {
    const h = mkHost();
    h._countCapturableWindows = async () => 7;
    h._screenRecordingStatus = () => "denied";
    const msg = await h._describeEmptyScreenSources();

    expect(msg).toMatch(/ZERO capturable displays/);
    expect(msg).toMatch(/Screen Recording = denied/);
    expect(msg).toMatch(/System Settings → Privacy & Security → Screen Recording/);
    expect(msg).toMatch(/TELL THE USER/);
    expect(msg).toMatch(/Do not retry the capture/);
    // [P3-140] The old text told the model to wake a display that was already
    // awake, and called the window count proof of a working permission.
    expect(msg).not.toMatch(/caffeinate/);
    expect(msg).not.toMatch(/NOT a permission problem/);
  });

  it("permission granted but no frame from any tier -> dead pipeline, not a permission problem", async () => {
    const h = mkHost();
    h._countCapturableWindows = async () => 5;
    h._screenRecordingStatus = () => "granted";
    const msg = await h._describeEmptyScreenSources("screencapture -x exited 0 but left no usable frame");

    expect(msg).toMatch(/Screen Recording = granted/);
    expect(msg).toMatch(/no permission to grant/);
    expect(msg).toMatch(/capture pipeline is dead/);
    // The tier was really tried, and the message says so rather than pretending
    // a shell workaround is still worth attempting.
    expect(msg).toMatch(/screencapture -x` fallback was tried/);
    // Window sources are not evidence of a working capture path.
    expect(msg).toMatch(/NOT evidence that capture works/);
    expect(msg).toMatch(/browser\/CDP/);
    expect(msg).not.toMatch(/caffeinate/);
  });

  it("nothing capturable at all -> permission / no display, and tell the user", async () => {
    const h = mkHost();
    h._countCapturableWindows = async () => 0;
    h._screenRecordingStatus = () => "denied";
    const msg = await h._describeEmptyScreenSources();

    expect(msg).toMatch(/No window sources are listed either/);
    expect(msg).toMatch(/Screen Recording/);
    expect(msg).toMatch(/TELL THE USER/);
    // It must not send the model round the loop it already failed.
    expect(msg).toMatch(/Do not retry the capture/i);
  });

  it("probe unavailable -> says the cause is unconfirmed instead of inventing one", async () => {
    const h = mkHost();
    h._countCapturableWindows = async () => null;
    h._screenRecordingStatus = () => "unknown";
    const msg = await h._describeEmptyScreenSources();

    expect(msg).toMatch(/window probe itself failed/);
    expect(msg).toMatch(/cause is unconfirmed/);
    expect(msg).not.toMatch(/DO exist/);
  });

  it("the live probe never throws outside Electron — it degrades to null", async () => {
    const h = mkHost();
    const n = await h._countCapturableWindows();
    expect(n === null || typeof n === "number").toBe(true);
  });

  it("take_screenshot on a host with no capturable screen returns the diagnosis", async () => {
    const h = mkHost();
    h._countCapturableWindows = async () => 0;
    // A node-run host has no desktopCapturer; this is exactly the shape the
    // Electron-path catch-all used to relay as "Cannot read properties of undefined".
    const r = await h._takeScreenshot({});
    expect(r.success).toBe(false);
    expect(String(r.error)).toMatch(/ZERO capturable displays|Screen Recording/);
  });

  it("the 10s hang guard explains the hang instead of echoing its own message", async () => {
    const h = mkHost();
    h._doTakeScreenshot = async () => {
      throw new Error("Screenshot unavailable in the current context.");
    };
    const r = await h._takeScreenshot({});
    expect(r.success).toBe(false);
    expect(String(r.error)).toMatch(/HUNG for 10s/);
    expect(String(r.error)).toMatch(/user|grant/i);
    expect(String(r.error)).not.toBe("Screenshot unavailable in the current context.");
  });

  it("ratchet: every capture site routes through the diagnosis, none returns the bare string", () => {
    const src = fs.readFileSync(SOURCE, "utf8") + "\n" + fs.readFileSync(SOURCE_ENGINE, "utf8") + "\n" + fs.readFileSync(SOURCE_ENTRY, "utf8");
    expect(src).not.toMatch(/error: "No screen sources found"/);
    // [P3-140] two sites now pass the native tier's failure in as evidence;
    // the third (region path) still calls it bare.
    const sites =
      src.match(/error: await this\._describeEmptyScreenSources\(([^)]*)\)/g) || [];
    expect(sites.length).toBe(3);
    // The dead Electron path must never be the last word: each capture site has
    // a native tier attempt in front of its diagnosis.
    expect((src.match(/_nativeScreenCapture\(/g) || []).length).toBeGreaterThanOrEqual(4);
  });
});
