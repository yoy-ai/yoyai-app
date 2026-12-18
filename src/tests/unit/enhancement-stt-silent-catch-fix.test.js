/**
 * [W1110-A40 2026-11-10] Pin tests — src/renderer/js/enhancement-stt.js
 * silent-catch sweep (8 findings: 6 EMPTY + 2 SILENT → 0).
 *
 * WHY behavioural (not just source-pinned): this file is a renderer chunk that
 * depends on globals supplied by other <script> chunks (SKILL_PROVIDERS, etc.),
 * so it cannot be `require`d. It CAN be executed in a vm sandbox whose global is
 * a permissive Proxy (unknown identifiers resolve to an inert stub). That lets us
 * drive the real exported functions (window._getTTSConfig / _stopAllTTS /
 * _playWavBase64 / window.__YOY_TTS_BUS.claim) instead of grepping source.
 *
 * Sites covered:
 *   L11  bus claim()          — speechSynthesis.cancel() failure = dual-voice echo
 *   L342 toggleTTSFromHeader  — toggle OFF but audio keeps playing  (source-pinned: needs DOM click)
 *   L369 /voice off (relay)   — same class, remote path            (source-pinned: needs DOMContentLoaded wiring)
 *   L394 _stopAllTTS          — audio pause/revoke failure
 *   L398 _stopAllTTS          — speechSynthesis.cancel() failure
 *   L429 _getTTSConfig        — degraded read used to be CACHED for a full 60s TTL
 *   L441 _getTTSAvStatus      — AV gate failing OPEN must not be invisible
 *   L528 _playWavBase64       — previous audio not torn down = overlapping voices + blob leak
 *
 * The L429 pin is a real behavioural regression test: on main, the second call
 * inside the 60s TTL does NOT retry (loadConfig called once); after the fix it
 * retries (twice). That assertion fails on main and passes after the fix.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(HERE, "../../..");
const TARGET = path.join(srcRoot, "src/renderer/js/enhancement-stt.js");

// Fail-first support: point the sandbox at an arbitrary copy of the file
// (e.g. `git show main:src/renderer/js/enhancement-stt.js > /tmp/main-stt.js`).
const SOURCE_PATH = process.env.YOY_STT_TARGET || TARGET;

let warnSpy = null;
beforeAll(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => {
  warnSpy.mockRestore();
});

/**
 * Executes the renderer chunk in a Proxy-backed vm sandbox.
 * opts.cancelThrows   — speechSynthesis.cancel() throws
 * opts.configThrows   — window.YOY.loadConfig() throws
 * opts.avThrows       — window.YOY.getAVSecurityStatus() throws
 * opts.audioPauseThrows — new Audio(...).pause() throws
 */
function loadRenderer(opts = {}) {
  const warnings = [];
  const calls = { loadConfig: 0, getAV: 0 };
  const domListeners = {};
  const anyStub = new Proxy(function () {}, {
    get: (t, k) => (k === Symbol.toPrimitive ? () => "" : anyStub),
    apply: () => anyStub,
    construct: () => anyStub,
    has: () => true,
  });

  function FakeAudio() {
    this.src = "";
    this.onended = null;
    this.onerror = null;
    this.pause = () => {
      if (opts.audioPauseThrows) throw new Error("audio pause blew up");
    };
    this.play = () => Promise.resolve();
  }

  const base = {
    console: {
      warn: (...a) => warnings.push(a.map(String).join(" ")),
      log() {},
      error() {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL: { revokeObjectURL() {}, createObjectURL: () => "blob:stub" },
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    Uint8Array,
    Blob: function () {},
    Audio: FakeAudio,
    localStorage: { getItem: () => "1", setItem() {}, removeItem() {} },
    navigator: {},
    fetch: async () => ({ ok: true, json: async () => ({}), text: async () => "" }),
    document: {
      addEventListener: (ev, cb) => {
        (domListeners[ev] = domListeners[ev] || []).push(cb);
      },
      removeEventListener() {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {} }),
      body: { appendChild() {}, classList: { add() {}, remove() {} } },
      head: { appendChild() {} },
      readyState: "complete",
    },
    speechSynthesis: {
      cancel: () => {
        if (opts.cancelThrows) throw new Error("speechSynthesis.cancel blew up");
      },
      speak() {},
      pause() {},
      resume() {},
      getVoices: () => [],
    },
    SpeechSynthesisUtterance: function () {},
    YOY: {
      loadConfig: async () => {
        calls.loadConfig += 1;
        if (opts.configThrows) throw new Error("ipc hiccup");
        return { voice: { enabled: true } };
      },
      getConfig: async () => ({ voice: { enabled: true } }),
      saveConfig: async () => ({ ok: true }),
      getAVSecurityStatus: async () => {
        calls.getAV += 1;
        if (opts.avThrows) throw new Error("av ipc down");
        return { speakerAllowed: true };
      },
    },
    Error,
    Promise,
    Date,
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    Symbol,
    parseInt,
    parseFloat,
    encodeURIComponent,
    decodeURIComponent,
    structuredClone: (v) => v,
    performance: { now: () => Date.now() },
    location: { href: "http://localhost/", search: "" },
    HTMLElement: function () {},
    Event: function () {},
    CustomEvent: function () {},
    requestAnimationFrame: (f) => setTimeout(f, 0),
    matchMedia: () => ({ matches: false, addListener() {}, addEventListener() {} }),
  };
  base.window = base;
  base.globalThis = base;
  base.self = base;

  const ctx = new Proxy(base, { has: () => true, get: (t, k) => (k in t ? t[k] : anyStub) });
  vm.createContext(ctx);
  vm.runInContext(readSource(), ctx, { filename: "enhancement-stt.js" });

  return { win: base, ctx, warnings, calls, domListeners };
}

const warnHit = (warnings, needle) => warnings.filter((w) => w.includes(needle));

// ── single owners (beat 09:46) ──────────────────────────────────────────────
// Three shapes were hand-copied across this suite: the audio seed literal (6x),
// the source read (3x) and the warn-count assertion (11x). One owner each, so a
// drift in any copy can no longer leave a stale duplicate green.
const readSource = () => fs.readFileSync(SOURCE_PATH, "utf8");
const WAV_B64 = Buffer.from("RIFF....WAVE").toString("base64");
const seedAudio = (win) => win._playWavBase64(WAV_B64);
const warnCount = (r, needle) => warnHit(r.warnings, needle).length;
const expectWarnCount = (r, needle, n) => expect(warnCount(r, needle)).toBe(n);

describe("[W1110-A40] enhancement-stt.js — silent catches made observable", () => {
  it("L11: TTS bus claim() reports a failed speechSynthesis.cancel() (dual-voice echo)", () => {
    const r = loadRenderer({ cancelThrows: true });
    expect(typeof r.win.__YOY_TTS_BUS?.claim).toBe("function");
    const epoch = r.win.__YOY_TTS_BUS.claim("auto");
    // claim still works: epoch advanced, ownership recorded (fail-open pinned)
    expect(typeof epoch).toBe("number");
    expect(r.win.__YOY_TTS_BUS.isCurrent("auto")).toBe(true);
    // …but the swallowed cancel failure is now visible
    expectWarnCount(r, "TTS bus claim", 1);
    expect(warnHit(r.warnings, "TTS bus claim")[0]).toContain("cancel() failed");
  });

  it("L11: healthy cancel() emits no warning (no log spam)", () => {
    const r = loadRenderer();
    r.win.__YOY_TTS_BUS.claim("auto");
    expectWarnCount(r, "TTS bus claim", 0);
  });

  it("L429: loadConfig() failure is reported AND NOT cached for the full TTL (retries)", async () => {
    const r = loadRenderer({ configThrows: true });
    const cfg1 = await r.win._getTTSConfig();
    expect(cfg1).toEqual({}); // fail-open: empty config, never null/undefined
    expectWarnCount(r, "loadConfig() failed", 1);

    // THE REGRESSION PIN: on main the empty {} was stamped into the cache for
    // 60s, so the second call returned it WITHOUT retrying the IPC.
    const afterFirst = r.calls.loadConfig;
    const warnsFirst = warnHit(r.warnings, "loadConfig() failed").length;
    const cfg2 = await r.win._getTTSConfig();
    expect(cfg2).toEqual({});
    // THE REGRESSION PIN: main stamped {} into the cache → delta 0, warns 0.
    expect(r.calls.loadConfig).toBe(afterFirst + 1);
    expectWarnCount(r, "loadConfig() failed", warnsFirst + 1);
  });

  it("L429: successful loadConfig() IS cached (over-fix guard)", async () => {
    const r = loadRenderer();
    const a = await r.win._getTTSConfig();
    const afterFirst = r.calls.loadConfig;
    const b = await r.win._getTTSConfig();
    expect(a).toEqual({ voice: { enabled: true } });
    expect(b).toEqual(a);
    expect(afterFirst).toBeGreaterThan(0);
    // over-fix guard: the happy path is STILL cached (second call = 0 extra reads)
    expect(r.calls.loadConfig).toBe(afterFirst);
    expectWarnCount(r, "loadConfig() failed", 0);
  });

  it("L441: AV status failure fails OPEN loudly (returns null, warns)", async () => {
    const r = loadRenderer({ avThrows: true });
    const av = await r.win._getTTSAvStatus();
    expect(av).toBe(null); // consumer: `if (avStatus && !avStatus.speakerAllowed) return;` → fail-open
    const hits = warnHit(r.warnings, "failing OPEN");
    expect(hits.length).toBe(1);
    expect(hits[0]).toContain("getAVSecurityStatus()");
  });

  it("L394 + L398: _stopAllTTS reports audio teardown and Web Speech cancel failures", () => {
    const r = loadRenderer({ audioPauseThrows: true, cancelThrows: true });
    // seed _ttsAudio through the real public entry point
    seedAudio(r.win);
    r.win._stopAllTTS();
    expectWarnCount(r, "audio pause/revoke failed", 1);
    expectWarnCount(r, "Web Speech may keep talking", 1);
  });

  it("L394 + L398: clean _stopAllTTS is silent and still clears state", () => {
    const r = loadRenderer();
    seedAudio(r.win);
    expect(() => r.win._stopAllTTS()).not.toThrow();
    expectWarnCount(r, "audio pause/revoke failed", 0);
    expectWarnCount(r, "Web Speech may keep talking", 0);
  });

  it("L528: replacing live audio without a working pause() is reported (overlap + blob leak)", () => {
    const r = loadRenderer({ audioPauseThrows: true });
    seedAudio(r.win); // first audio
    seedAudio(r.win); // teardown path → throws
    expectWarnCount(r, "voices may overlap", 1);
  });

  it("L528: normal replacement is silent", () => {
    const r = loadRenderer();
    seedAudio(r.win);
    seedAudio(r.win);
    expectWarnCount(r, "voices may overlap", 0);
  });

  // ── Source-pinned: both paths are DOM handlers whose wiring lives in
  // index.html; driving them behaviourally would pin the test harness, not the
  // fix. b26 precedent: assert the exact statements are present (and that the
  // old silent form is gone).
  it("L342 / L369: toggle-off paths report pause() failures (source-pinned)", () => {
    const src = readSource();

    // L342 — header button toggle
    const toggle = src.slice(
      src.indexOf("// Stop all TTS immediately"),
      src.indexOf("// Stop all TTS immediately") + 600,
    );
    expect(toggle).toContain('console.warn("[renderer:enhancement-stt:342]');
    expect(toggle).toContain("audio may continue playing");
    expect(toggle).toContain("_ttsAudio = null;");

    // L369 — remote /voice on|off from relay
    const remote = src.slice(src.indexOf("// Stop all active TTS"), src.indexOf("// Stop all active TTS") + 600);
    expect(remote).toContain('console.warn("[renderer:enhancement-stt:369]');
    expect(remote).toContain("audio may continue");

    // the pre-fix one-liner form must be gone from this file entirely
    expect(src).not.toContain("if (_ttsAudio) { try { _ttsAudio.pause(); } catch (_) {} _ttsAudio = null; }");
  });

  it("no bare `catch (_) {}` remains in enhancement-stt.js (census parity)", () => {
    const src = readSource();
    const bare = src.match(/catch\s*\(\s*_\w*\s*\)\s*\{\s*\}/g) || [];
    expect(bare.length).toBe(0);
  });
});
