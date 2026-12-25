// renderer-connect-channel-save-failure-truthful.test.js — "✅ <channel> connected!" must mean main actually saved it.
//
// DEFECT (found by the renderer fake-success sweep 2026-11-25, Fay): src/renderer/js/channel-device.js
// confirmAndSaveChannel() awaited window.YOY.saveChannel(newType, newConfig) inside a try/catch, but save-channel
// answers {success:false, error} instead of throwing (src/ipc/channel-handlers.js _regSaveLoadChannel: `catch (e) {
// return _fail(e); }`). A resolved failure therefore fell straight through to
//     showToast("✅ " + (newName || newType) + " connected!", "success");
// and returned true. User-visible as: press Connect, green "connected" toast, the channel never works — and because
// the loop immediately above already deleted every other channel, the config on disk is left in the exact state the
// user did not ask for. Read-only data dir / full disk / handler restart throwing are all real paths here.
//
// WHAT MUST HOLD: a {success:false} answer from save-channel produces an ERROR toast carrying main's reason and a
// false return, never the green "connected!" toast.
//
// Runs the REAL function body out of the shipped file against a real assertIpcOk (ipc-result.js) and a fake YOY bridge.
// RE-ANCHORED 2026-12-23 (David, fix/stt-mic-volume-1223): channel-device.js touched — _yoyGetMicConstraints()
// now passes explicit AGC/noiseSuppression/echoCancellation constraints (STT mic gain fix).
// confirmAndSaveChannel() unchanged; this suite re-run after the change: 3/3 pass.
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = fs.readFileSync(path.join(ROOT, "src/renderer/js/channel-device.js"), "utf8");
const { assertIpcOk } = require(path.join(ROOT, "src/renderer/js/ipc-result.js"));

/** Pull the shipped confirmAndSaveChannel() out of the file — no re-implementation in the test. */
function loadConfirmAndSaveChannel(fakes) {
  const start = SRC.indexOf("async function confirmAndSaveChannel(");
  expect(start).toBeGreaterThan(-1);
  const end = SRC.indexOf("\nasync function saveNewChannel(", start);
  expect(end).toBeGreaterThan(start);
  const fnSrc = SRC.slice(start, end);
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    "window",
    "document",
    "showToast",
    "_yoyConfirm",
    "getCurrentChannelName",
    "assertIpcOk",
    "console",
    fnSrc + "\nreturn confirmAndSaveChannel;",
  );
  return factory(fakes.window, fakes.document, fakes.showToast, fakes._yoyConfirm, () => "Telegram", assertIpcOk, {
    warn() {},
    error() {},
    log() {},
    debug() {},
  });
}

function stubEl() {
  return { value: "", textContent: "", innerHTML: "", checked: false, style: {}, scrollIntoView() {} };
}

function harness(saveChannelResult) {
  const toasts = [];
  const showToast = (msg, type) => toasts.push({ msg: String(msg), type });
  const document = { getElementById: () => stubEl() };
  const window = {
    YOY: {
      saveChannel: async () => saveChannelResult,
      deleteChannel: async () => ({ success: true }),
    },
  };
  const fn = loadConfirmAndSaveChannel({
    window,
    document,
    showToast,
    _yoyConfirm: async () => true,
  });
  return { fn, toasts, window };
}

describe("connect-channel: a {success:false} save is not reported as connected", () => {
  it("never shows the green 'connected!' toast when main answered {success:false}", async () => {
    const h = harness({ success: false, error: "config write failed" });
    await h.fn("discord", { enabled: true }, "Discord");

    const success = h.toasts.filter((t) => t.type === "success");
    expect(success).toEqual([]);
  });

  it("surfaces main's reason as an error and returns false", async () => {
    const h = harness({ success: false, error: "config write failed" });
    const returned = await h.fn("discord", { enabled: true }, "Discord");

    expect(returned).toBe(false);
    const errors = h.toasts.filter((t) => t.type === "error");
    expect(errors.length).toBe(1);
    expect(errors[0].msg).toMatch(/Could not save Discord/);
    expect(errors[0].msg).toContain("config write failed");
  });

  it("still reports success when main really saved", async () => {
    const h = harness({ success: true });
    const returned = await h.fn("discord", { enabled: true }, "Discord");

    expect(returned).toBe(true);
    const success = h.toasts.filter((t) => t.type === "success");
    expect(success.length).toBe(1);
    expect(success[0].msg).toContain("connected!");
  });
});
