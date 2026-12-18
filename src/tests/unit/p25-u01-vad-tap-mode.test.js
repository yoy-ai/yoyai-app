// p25-U01 — tap-to-talk VAD harness (Boss directive 2026-11-05)
// Telegram-style UX: tap mic once, speak, VAD auto-stops on trailing
// silence. Hold-to-talk remains the DEFAULT (zero behaviour change until
// the user opts in). This harness executes the real decision logic
// (_vadStep / micTapClick / _vadTapInit / saveSTTTapMode) extracted from
// speech-to-text.js, plus locks the wiring so it can never regress.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const stt = read("src/renderer/js/speech-to-text.js");
const html = read("src/renderer/index.html");

describe("U01 wiring — mode resolution, teardown, legacy hold untouched", () => {
  it("tap mode defaults to hold (opt-in only)", () => {
    expect(stt).toContain('mode: "hold"');
  });

  it("stopPTT stops on every release (2026-12-05: hold-to-talk is the only behaviour)", () => {
    const m = stt.match(/function stopPTT\(event\) \{[\s\S]*?\n\}/);
    expect(m).toBeTruthy();
    // the rule stays a single owner, and it no longer has a mode branch that can skip the stop
    expect(m[0]).toContain("_pttReleaseAction(");
    expect(m[0]).toContain("stopSTT()");
    expect(m[0]).not.toContain('_vadTap.mode === "tap-vad"');
  });

  it("stopSTT always tears down the VAD monitor", () => {
    const m = stt.match(/function stopSTT\(\) \{[\s\S]*?\n\}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("_vadTapStopMonitor");
  });

  it("recorder start attaches the silence monitor only in tap-vad mode", () => {
    expect(stt).toContain('_vadTap.mode === "tap-vad") {\n    _vadTapStartMonitor(stream, micBtn);');
  });

  it("mic button carries the tap click handler in index.html", () => {
    expect(html).toContain('onclick="micTapClick(event)"');
  });

  it("exports the mode API for the picker UI", () => {
    expect(stt).toContain("window.getSTTTapMode = getSTTTapMode");
    expect(stt).toContain("window.saveSTTTapMode = saveSTTTapMode");
    expect(stt).toContain("window.micTapClick = micTapClick");
  });

  it("language picker no longer offers tap-to-talk (retired 2026-12-05)", () => {
    expect(stt).not.toContain("stt-tapmode-cb");
    expect(stt).toContain('saveSTTTapMode("hold")');
  });
});

describe("U01 _vadStep — RMS envelope simulation (silence→speech→silence)", () => {
  const m = stt.match(/function _vadStep\(state, rms, nowMs\) \{[\s\S]*?\n\}/);
  expect(m, "_vadStep must exist in speech-to-text.js").toBeTruthy();
  const step = new Function("return " + m[0] + ";")();

  const silence = 0.001;
  const speech = 0.2;
  const baseState = () => ({
    spoke: false,
    lastVoiceMs: 0,
    startedAt: 0,
    silentMs: 0,
    elapsedMs: 0,
    silenceThreshold: 0.012,
    silenceHoldMs: 1600,
    maxMs: 60000,
  });

  it("never auto-stops on silence alone (no speech seen)", () => {
    const s = baseState();
    let stop = false;
    for (let t = 0; t <= 5000 && !stop; t += 100) stop = step(s, silence, t);
    expect(stop).toBe(false);
    expect(s.spoke).toBe(false);
  });

  it("auto-stops after speech + 1.6s trailing silence", () => {
    const s = baseState();
    let stop = false;
    let t = 0;
    for (; t < 2000; t += 50) stop = step(s, speech, t); // 2s speech
    expect(stop).toBe(false);
    expect(s.spoke).toBe(true);
    for (; t <= 5000 && !stop; t += 50) stop = step(s, silence, t); // trailing silence
    expect(stop).toBe(true);
    expect(s.silentMs).toBeGreaterThanOrEqual(1600);
    expect(t).toBeLessThanOrEqual(4000); // 2s speech + ~1.6-1.65s silence
  });

  it("does NOT stop during a 1s mid-sentence pause", () => {
    const s = baseState();
    let t = 0;
    let stop = false;
    for (; t < 1000; t += 50) step(s, speech, t);
    for (; t < 2000; t += 50) stop = step(s, silence, t); // 1s pause mid-sentence
    expect(stop).toBe(false);
    for (; t < 2600; t += 50) step(s, speech, t); // resumes speaking
    expect(s.spoke).toBe(true);
    expect(s.silentMs).toBeLessThan(1600);
  });

  it("hard-caps recording at maxMs even without trailing silence", () => {
    const s = baseState();
    s.spoke = true;
    let stop = false;
    for (let t = 0; t <= 60000 && !stop; t += 250) stop = step(s, speech, t);
    expect(stop).toBe(true);
    expect(s.elapsedMs).toBeGreaterThanOrEqual(60000);
  });
});

describe("U01 micTapClick — starting tap ignored, later tap stops", () => {
  const m = stt.match(/function micTapClick\(event\) \{[\s\S]*?\n\}/);
  expect(m, "micTapClick must exist").toBeTruthy();

  const run = (mode, sttActive, startedAt, now) => {
    let stopped = 0;
    const fn = new Function("_vadTap", "_sttActive", "_vadTapStartedAt", "stopSTT", "Date", m[0] + "; micTapClick();");
    fn(
      { mode },
      sttActive,
      startedAt,
      () => {
        stopped++;
      },
      { now: () => now },
    );
    return stopped;
  };

  it("ignores the click that STARTED the recording (<600ms)", () => {
    expect(run("tap-vad", true, 1000, 1200)).toBe(0);
  });

  it("stops on a genuine second tap (>600ms later)", () => {
    expect(run("tap-vad", true, 1000, 2200)).toBe(1);
  });

  it("no-ops in hold mode (legacy release behaviour untouched)", () => {
    expect(run("hold", true, 1000, 2200)).toBe(0);
  });

  it("no-ops when not recording", () => {
    expect(run("tap-vad", false, 1000, 2200)).toBe(0);
  });
});

describe("U01 mode init — localStorage > config > hold", () => {
  const m = stt.match(/async function _vadTapInit\(\) \{[\s\S]*?\n\}/);
  expect(m, "_vadTapInit must exist").toBeTruthy();

  const makeInit = (storeGet, cfgTapMode) => {
    const store = { getItem: storeGet, setItem: () => {} };
    const win = { YOY: { loadConfig: async () => ({ stt: { tapMode: cfgTapMode } }) } };
    const fn = new Function(
      "localStorage",
      "window",
      "const _vadTap = { mode: 'hold', enabled: false };" + m[0] + "; return _vadTapInit().then(() => _vadTap);",
    );
    return () => fn(store, win);
  };

  it("a stored tap-vad setting migrates to hold (the old behaviour no longer exists)", async () => {
    const vt = await makeInit(() => "tap-vad", "hold")();
    expect(vt.mode).toBe("hold");
    expect(vt.enabled).toBe(false);
  });

  it("config tap-vad no longer applies (retired); hold is the only mode", async () => {
    const vt = await makeInit(() => null, "tap-vad")();
    expect(vt.mode).toBe("hold");
  });

  it("defaults to hold with nothing set (legacy zero-change)", async () => {
    const vt = await makeInit(() => null, undefined)();
    expect(vt.mode).toBe("hold");
    expect(vt.enabled).toBe(false);
  });
});

describe("U01 saveSTTTapMode — persists and syncs enabled flag", () => {
  const m = stt.match(/function saveSTTTapMode\(mode\) \{[\s\S]*?\n\}/);
  expect(m, "saveSTTTapMode must exist").toBeTruthy();

  const makeSaver = () => {
    const calls = [];
    const store = { getItem: () => null, setItem: (k, v) => calls.push([k, v]) };
    const fn = new Function(
      "localStorage",
      "const _vadTap = { mode: 'hold', enabled: false };" +
        m[0] +
        "; return { save: saveSTTTapMode, state: () => _vadTap };",
    );
    const shell = fn(store);
    return { save: shell.save, state: shell.state, calls };
  };

  it("tap-vad: persists + enables", () => {
    const s = makeSaver();
    s.save("tap-vad");
    expect(s.state().mode).toBe("tap-vad");
    expect(s.state().enabled).toBe(true);
    expect(s.calls[0][0]).toBe("yoy-stt-tapmode");
    expect(s.calls[0][1]).toBe("tap-vad");
  });

  it("junk value coerces to hold", () => {
    const s = makeSaver();
    s.save("banana");
    expect(s.state().mode).toBe("hold");
    expect(s.state().enabled).toBe(false);
    expect(s.calls[0][1]).toBe("hold");
  });
});
