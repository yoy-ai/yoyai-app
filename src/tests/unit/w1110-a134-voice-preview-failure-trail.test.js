/**
 * Pin test — src/renderer/js/voice-preview-family.js failure trail
 * (AME W1110 · A134 · 15:48 tick)
 *
 * Before this pin, the file's three preview engines (native/Edge, Piper,
 * Kokoro) all ended in a catch whose ONLY statement was
 *
 *     _showToast?.("<engine> failed / unavailable", "error");
 *
 * `scripts/audit-silent-catch.cjs` grades that SILENT because the callee is
 * `_showToast` (leading underscore), not the recognised `showToast` — and the
 * audit is right for the wrong reason: the toast text carries no error detail
 * and NOTHING reaches the console, so a support report of "Test voice does
 * nothing" has zero evidence trail. Worse, the decoded <audio> element's
 * `play()` rejection was swallowed by `.catch(() => {})` — a total black hole:
 * the clip IS synthesised, the user hears silence, and neither the console nor
 * the UI records why (autoplay policy vs. no output device vs. dead engine).
 *
 * Pins (behaviour-preserving: same toasts, same fall-throughs):
 *   1. Static: no bare `catch {}` / `.catch(() => {})` remains; the module-scope
 *      counter object is declared exactly once (per-instance counters would
 *      reset on every tap, defeating warn-once).
 *   2. Native bridge rejection → ONE `[voice-preview]` native warn + the
 *      original "Native voice unavailable" toast still fires.
 *   3. Warn-once per PROCESS: a second native failure produces no new warn
 *      (the counter keeps counting silently).
 *   4. Playback rejection → ONE `[voice-preview] audio playback rejected` warn
 *      AND the object URL is revoked (no leak on the dead-clip path).
 *   5. Kokoro bridge rejection → ONE Kokoro warn + original toast.
 *   6. Happy-ish path (bridge answers success:false) → "Voice error: …" toast,
 *      ZERO warns (no noise on the expected degraded path).
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const FILE = path.resolve(process.cwd(), "src/renderer/js/voice-preview-family.js");
const SRC = fs.readFileSync(FILE, "utf8");

function loadSandbox({ invoke } = {}) {
  const warn = vi.fn();
  const toast = vi.fn();
  const revoke = vi.fn();
  const values = {};
  const sandbox = {
    console: { warn, log: () => {}, error: () => {}, info: () => {}, debug: () => {} },
    window: {
      YOY: { invoke: invoke || (() => Promise.resolve({ success: false, error: "x" })) },
      speechSynthesis: { getVoices: () => [], cancel() {}, speak() {} },
    },
    document: {
      getElementById: (id) => ({ value: values[id] === undefined ? "" : values[id] }),
    },
    _TTS_TEST_SCRIPTS: { en: "hello test", zh: "你好測試" },
    KOKORO_LANG_MAP: { en: "en-us" },
    KOKORO_ESPEAK: { "en-us": "en-us" },
    _showToast: toast,
    Audio: class {
      constructor() {
        this.onended = null;
      }
      play() {
        return Promise.reject(new Error("autoplay blocked"));
      }
    },
    URL: { createObjectURL: () => "blob:fake", revokeObjectURL: revoke },
    Blob: class {},
    atob: (b64) => Buffer.from(b64, "base64").toString("binary"),
    setTimeout,
    clearTimeout,
    Promise,
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: FILE });
  return { sandbox, warn, toast, revoke, values };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

describe("W1110 · A134 voice-preview-family failure trail", () => {
  it("static: no bare catch / empty .catch(), single module-scope counter object", () => {
    expect(SRC).not.toMatch(/catch\s*\(\s*\w*\s*\)\s*\{\s*\}/);
    expect(SRC).not.toMatch(/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/);
    const decls = SRC.match(/var\s+_voicePreviewFailures\s*=/g) || [];
    expect(decls.length, "counter object must be declared exactly once").toBe(1);
    // Must be module scope, i.e. NOT inside the previewVoice / _previewVoiceOrig bodies.
    const at = SRC.indexOf("var _voicePreviewFailures");
    expect(at).toBeLessThan(SRC.indexOf("async function previewVoice("));
  });

  it("native bridge rejection: one warn + toast still fires", async () => {
    const invoke = vi.fn(() => Promise.reject(new Error("bridge down")));
    const { sandbox, warn, toast, values } = loadSandbox({ invoke });
    values["voice-select"] = "native::Alex";

    await sandbox.window.previewVoice();
    await tick();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/\[voice-preview\] native\/Edge speak failed/);
    expect(toast).toHaveBeenCalledWith("Native voice unavailable", "error");
  });

  it("warn-once per process: second native failure logs nothing new", async () => {
    const invoke = vi.fn(() => Promise.reject(new Error("bridge down")));
    const { sandbox, warn, values } = loadSandbox({ invoke });
    values["voice-select"] = "edge::en-US-AriaNeural";

    await sandbox.window.previewVoice();
    await tick();
    await sandbox.window.previewVoice();
    await tick();
    await sandbox.window.previewVoice();
    await tick();

    expect(invoke).toHaveBeenCalledTimes(3);
    expect(warn, "warn-once: only the FIRST failure may hit the console").toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/warned once per process/);
  });

  it("playback rejection: one warn + object URL revoked (no dead-clip leak)", async () => {
    const audioB64 = Buffer.from("fake-wav-bytes").toString("base64");
    const invoke = vi.fn(() => Promise.resolve({ success: true, audio: audioB64 }));
    const { sandbox, warn, revoke, values } = loadSandbox({ invoke });
    values["voice-select"] = "native::Alex";

    await sandbox.window.previewVoice();
    await tick();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/audio playback rejected/);
    expect(revoke, "dead clip must not leak its object URL").toHaveBeenCalledWith("blob:fake");
  });

  it("kokoro bridge rejection: one warn + original toast", async () => {
    const invoke = vi.fn(() => Promise.reject(new Error("worker exited")));
    const { sandbox, warn, toast, values } = loadSandbox({ invoke });
    values["voice-select"] = "kokoro::af_bella";
    values["p-lang-primary"] = "en";

    await sandbox.window._previewVoiceOrig();
    await tick();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/\[voice-preview\] Kokoro preview failed/);
    expect(toast).toHaveBeenCalledWith("Kokoro voice test failed", "error");
  });

  it("expected degraded path (success:false) stays quiet: toast only, zero warns", async () => {
    const invoke = vi.fn(() => Promise.resolve({ success: false, error: "unsupported voice" }));
    const { sandbox, warn, toast, values } = loadSandbox({ invoke });
    values["voice-select"] = "native::Alex";

    await sandbox.window.previewVoice();
    await tick();

    expect(toast).toHaveBeenCalledWith("Voice error: unsupported voice", "error");
    expect(warn, "a normal error reply is not a failure-trail event").toHaveBeenCalledTimes(0);
  });
});
