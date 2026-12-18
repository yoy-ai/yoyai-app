/**
 * A4 read-verify-m4a / files:read-img-pdf-audio — transcribe_audio local engine.
 *
 * Defect (ledger rows 83 and 963, 11-22): an attached audio file is identified as
 * an M4A container but its content is never readable end-to-end. Root cause:
 * `_transcribeAudio` (file transcription) builds ONLY the cloud STT queue
 * (buildSttQueue -> groq / zai / google / openai), so with no cloud STT key it
 * answers "All STT providers failed" — even on a machine where the local whisper
 * engine AND its model are present. Microphone dictation (`_listenMac`) has
 * always tried the local engine first; the file path never did.
 *
 * These are BEHAVIOUR tests: the real mixin is loaded and driven through the
 * public `_transcribeAudio`, with execFile / fetch / fs stubbed at the module
 * boundary. Nothing here re-implements product logic.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const MOD = path.resolve(__dirname, "../../tool-handlers/speech-tools.js");

// ── stubs ───────────────────────────────────────────────────────────────────
let execCalls = [];
let fetchCalls = [];
let whisperOnDisk = true; // bundled whisper-cli + model present?
let whisperWritesTxt = "local whisper heard SEVEN SEVEN FOUR NINE";
let ffmpegOk = true; // does the product resolve a media engine (ffmpeg)?

const realExecFile = require("child_process").execFile;
const realFetch = globalThis.fetch;

function installStubs() {
  const cp = require("child_process");
  cp.execFile = (bin, args, opts, cb) => {
    const done = typeof opts === "function" ? opts : cb;
    execCalls.push({ bin: String(bin), args: Array.isArray(args) ? args : [] });
    if (/ffmpeg/.test(String(bin))) {
      // conditioning step: -y -i <in> ... <out.wav> — create the scratch wav so the next step can run
      if (ffmpegOk) {
        try {
          fs.writeFileSync(args[args.length - 1], Buffer.alloc(64, 0));
        } catch (_e) {
          /* best-effort in tests */
        }
        done(null, { stdout: "", stderr: "" });
      } else {
        done(Object.assign(new Error("ffmpeg stub: no media engine"), { code: "ENOENT" }));
      }
      return { on() {}, kill() {} };
    }
    if (/whisper-cli/.test(String(bin))) {
      if (whisperWritesTxt != null) {
        const of = args[args.indexOf("-of") + 1];
        try {
          fs.writeFileSync(of + ".txt", whisperWritesTxt);
        } catch (_e) {
          /* test tmp dir gone — let the product path report empty */
        }
      }
      done(null, { stdout: "", stderr: "" });
      return { on() {}, kill() {} };
    }
    done(Object.assign(new Error("unexpected execFile: " + bin), { code: "ENOENT" }));
    return { on() {}, kill() {} };
  };
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), hasAuth: !!(init && init.headers && init.headers.Authorization) });
    return { ok: false, status: 401, json: async () => ({ error: { message: "stub: no network" } }) };
  };
}

function restoreStubs() {
  require("child_process").execFile = realExecFile;
  globalThis.fetch = realFetch;
}

// Electron `app` is not available under vitest: point `_whisperLocations` at a
// tmp "resources/whisper" dir so bin/model existence is under the test's control.
// The product falls back to Homebrew's whisper-cli when the bundled binary is
// absent — and on a dev/HQ Mac that binary REALLY exists. A "no engine" control
// must own that path too, so the fallback is redirected into the test tree via
// vi.mock of os.homedir-free constant: we rewrite the one literal in a loaded copy.
// [HERMETIC 2026-12-11] The product resolves the model in TWO places: the
// bundled resources dir AND the instance dir returned by getDataDir(). On a
// dev/HQ Mac the real instance dir holds a 1.5 GB ggml model, so a test that
// only controls the bundled dir passes by borrowing the HOST's model (measured:
// PR #5079 CI red 3/7, the same test green locally). getDataDir() honours the
// YOY_DATA_DIR override, so the instance dir is pointed into the test tree:
// "engine on disk" now means BOTH locations are owned by this test.
const PREV_YOY_DATA_DIR = process.env.YOY_DATA_DIR;
process.env.YOY_DATA_DIR = path.join(os.tmpdir(), "yoy-stt-test-no-brew", "instance");
const MOD_SRC = fs.readFileSync(MOD, "utf-8");
const BREW_IN_TEST = path.join(os.tmpdir(), "yoy-stt-test-no-brew", "whisper-cli");
const BREW_LIT = '"/opt/homebrew/bin/whisper-cli"';

function loadMixinWithBrewControl() {
  const replaced = MOD_SRC.split(BREW_LIT).join(JSON.stringify(BREW_IN_TEST));
  if (replaced === MOD_SRC) throw new Error("brew literal not found in module source — control would be blind");
  // The copy sits BESIDE the real module, so its relative requires resolve identically.
  const copy = path.join(path.dirname(MOD), ".a4-transcribe-under-test.$" + process.pid + ".cjs");
  fs.writeFileSync(copy, replaced);
  const exp = require(copy);
  fs.rmSync(copy, { force: true });
  return exp.applySpeechMixin;
}

function installElectronStub(resRoot) {
  try {
    const resolved = require.resolve("electron", { paths: [MOD] });
    require.cache[resolved] = {
      id: resolved,
      filename: resolved,
      loaded: true,
      exports: {
        app: { isPackaged: false, getPath: () => resRoot },
        ipcMain: { handle() {} },
      },
    };
  } catch (_e) {
    /* electron not resolvable from this tree — `_whisperLocations` would throw and be caught */
  }
}

// [HERMETIC 2 2026-12-11] Before the engine runs, the product asks the
// single-owner ffmpeg resolver whether a media engine exists. That resolver
// probes the HOST (component dir, Homebrew paths, `which ffmpeg`) and this
// test never controlled that step: green on a Mac that has ffmpeg, while on
// CI (Ubuntu runner, no ffmpeg in the image software list) the resolver
// answers null and the engine is never invoked - A4-M4A-1/4/5 red with
// 2/3/6/7 green (run 48607058341), the same signature reproduced locally with
// the resolver forced to answer null. The resolver is now stubbed at its
// module boundary and driven by `ffmpegOk`; its own tiers are covered by
// gpl-ffmpeg-resolver-tiers and components-runtime-resolvers.
function installFfmpegResolverStub() {
  const resolved = require.resolve(path.resolve(MOD, "../../ipc/ffmpeg-resolver.js"));
  const engine = path.join(globalThis.__sttTmp, "media-engine", "ffmpeg");
  require.cache[resolved] = {
    id: resolved,
    filename: resolved,
    loaded: true,
    exports: { resolveFfmpeg: () => (ffmpegOk ? engine : null) },
  };
  // a blind control is worse than no control: prove the product will load the stub
  if (require(resolved).resolveFfmpeg() !== engine) {
    throw new Error("ffmpeg resolver stub is not live - the test would read the host again");
  }
}

class ToolExecutor {}
let proto;

function makeExec(config) {
  const ex = new ToolExecutor();
  ex.loadConfig = () => config;
  return ex;
}

const CLOUD_KEY_CONFIG = { apiKeys: { groq: [{ key: "stub-groq-key-000", provider: "groq" }] } };

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stt-file-test-"));
  globalThis.__sttTmp = tmp;
  fs.mkdirSync(path.join(tmp, "resources", "whisper", "models"), { recursive: true });
  installElectronStub(path.join(tmp, "resources"));
  // the media-engine question is answered by this test, not by the host (HERMETIC 2)
  installFfmpegResolverStub();
  // CJS module under test, loaded from its real source with ONLY the Homebrew
  // fallback literal redirected into the test tree (so "no engine" is testable
  // on a host that really has brew whisper-cli). Everything else is the product's.
  loadMixinWithBrewControl()(ToolExecutor);
  proto = ToolExecutor.prototype;
});

afterAll(() => {
  try {
    fs.rmSync(globalThis.__sttTmp, { recursive: true, force: true });
    fs.rmSync(path.dirname(BREW_IN_TEST), { recursive: true, force: true });
    // leave the worker env as it was found
    if (PREV_YOY_DATA_DIR === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = PREV_YOY_DATA_DIR;
  } catch (_e) {
    /* best-effort cleanup */
  }
});

// Place (or remove) the bundled engine + model inside the stubbed resources dir.
function setWhisperOnDisk(on) {
  const w = path.join(globalThis.__sttTmp, "resources", "whisper");
  const plat = process.platform === "win32" ? "win-x64" : process.arch === "arm64" ? "mac-arm64" : "mac-x64";
  const bin = path.join(w, plat, process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli");
  const model = path.join(w, "models", "ggml-medium.bin");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.mkdirSync(path.dirname(BREW_IN_TEST), { recursive: true });
  if (on) {
    // "engine present" must mean BOTH product locations are answerable
    fs.writeFileSync(BREW_IN_TEST, "#!/bin/sh\nexit 0\n");
  } else {
    fs.rmSync(BREW_IN_TEST, { force: true });
  }
  if (on) {
    fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n");
    fs.writeFileSync(model, "stub-model");
    // the instance-dir copy the product reaches through getDataDir() (see HERMETIC note)
    const instModel = path.join(process.env.YOY_DATA_DIR, "models", "whisper", "ggml-medium.bin");
    fs.mkdirSync(path.dirname(instModel), { recursive: true });
    fs.writeFileSync(instModel, "stub-model");
  } else {
    fs.rmSync(bin, { force: true });
    fs.rmSync(model, { force: true });
    fs.rmSync(path.join(process.env.YOY_DATA_DIR, "models"), { recursive: true, force: true });
  }
  whisperOnDisk = on;
}

// A real on-disk audio file, exactly what the relay hands to transcribe_audio.
function audioFixture(name = "voice-a4.m4a") {
  const p = path.join(globalThis.__sttTmp, name);
  fs.writeFileSync(p, Buffer.alloc(2048, 1));
  return p;
}

function reset() {
  execCalls = [];
  fetchCalls = [];
  whisperWritesTxt = "local whisper heard SEVEN SEVEN FOUR NINE";
  ffmpegOk = true;
  installStubs();
}

describe("transcribe_audio — a file is transcribed by the local engine when present", () => {
  it("A4-M4A-1: no cloud key + local engine on disk -> local whisper runs, the answer carries its transcript, zero network calls", async () => {
    reset();
    setWhisperOnDisk(true);
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec({ apiKeys: {} }), { filePath: file });
    const whisperCalls = execCalls.filter((c) => /whisper-cli/.test(c.bin));
    // the fix under test: file transcription must reach the local engine
    expect(whisperCalls.length, "local whisper-cli was never invoked for the file").toBe(1);
    // the engine is fed a conditioned 16 kHz mono scratch WAV, never the raw .m4a
    const fed = whisperCalls[0].args[whisperCalls[0].args.indexOf("-f") + 1];
    expect(fed).toMatch(/\.wav$/);
    expect(fed).not.toBe(file);
    const ff = execCalls.filter((c) => /ffmpeg/.test(c.bin));
    expect(ff.length).toBe(1);
    expect(ff[0].args).toContain(file);
    expect(ff[0].args).toContain("16000");
    expect(fs.existsSync(file), "the user's audio file must never be deleted").toBe(true);
    const scratchLeft = fs.readdirSync(os.tmpdir()).filter((f) => /^yoy-stt-file-/.test(f));
    expect(scratchLeft, "scratch wav / transcript must be cleaned up").toEqual([]);
    expect(r.success).toBe(true);
    expect(r.text).toBe("local whisper heard SEVEN SEVEN FOUR NINE");
    expect(r.provider).toBe("local");
    expect(fetchCalls.length, "no cloud request may leave the machine").toBe(0);
    // the product's own temp transcript must not be left behind
    expect(fs.existsSync(file + ".txt")).toBe(false);
  });

  it("A4-M4A-2: control — same input with NO local engine on disk and no key -> honest failure, nothing fabricated", async () => {
    reset();
    setWhisperOnDisk(false);
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec({ apiKeys: {} }), { filePath: file });
    expect(execCalls.filter((c) => /whisper-cli/.test(c.bin)).length).toBe(0);
    expect(r.success).toBe(false);
    expect(r.text).toBeUndefined();
    expect(r.error).toMatch(/STT providers failed|No cloud STT|no cloud|not configured/i);
    expect(fetchCalls.length).toBe(0);
  });

  it("A4-M4A-3: control — a cloud key is configured and the local engine is absent -> the cloud queue still runs unchanged", async () => {
    reset();
    setWhisperOnDisk(false);
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec(CLOUD_KEY_CONFIG), { filePath: file });
    expect(execCalls.filter((c) => /whisper-cli/.test(c.bin)).length).toBe(0);
    expect(fetchCalls.length, "cloud queue must still fire").toBeGreaterThanOrEqual(1);
    expect(fetchCalls.some((c) => /groq\.com/.test(c.url))).toBe(true);
    expect(r.success).toBe(false); // the stub answers 401 — honest failure
  });

  it("A4-M4A-4: a cloud key is configured AND the local engine is present -> local wins, zero network calls, zero cost", async () => {
    reset();
    setWhisperOnDisk(true);
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec(CLOUD_KEY_CONFIG), { filePath: file });
    expect(r.success).toBe(true);
    expect(r.provider).toBe("local");
    expect(fetchCalls.length, "a key must not cause a billed call when the local engine already answered").toBe(0);
  });

  it("A4-M4A-5: the local engine answers empty -> fall through to the cloud queue instead of returning a blank transcript", async () => {
    reset();
    setWhisperOnDisk(true);
    whisperWritesTxt = null; // engine runs, writes nothing
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec(CLOUD_KEY_CONFIG), { filePath: file });
    expect(execCalls.filter((c) => /whisper-cli/.test(c.bin)).length).toBe(1);
    expect(fetchCalls.length).toBeGreaterThanOrEqual(1);
    expect(r.success).toBe(false); // cloud stub 401 -> honest failure, never an empty success
  });

  it("A4-M4A-6: the media engine (ffmpeg) is missing -> the file is skipped honestly and the cloud queue still runs", async () => {
    reset();
    setWhisperOnDisk(true);
    ffmpegOk = false;
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec(CLOUD_KEY_CONFIG), { filePath: file });
    expect(execCalls.filter((c) => /whisper-cli/.test(c.bin)).length).toBe(0);
    expect(fetchCalls.length).toBeGreaterThanOrEqual(1);
    expect(r.success).toBe(false);
    expect(fs.existsSync(file)).toBe(true);
  });

  it("A4-M4A-7: the conditioned audio is undecodable (engine answers empty) -> no blank success, scratch cleaned", async () => {
    reset();
    setWhisperOnDisk(true);
    whisperWritesTxt = null;
    const file = audioFixture();
    const r = await proto._transcribeAudio.call(makeExec({ apiKeys: {} }), { filePath: file });
    expect(r.success).toBe(false);
    expect(r.text).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
    const scratchLeft = fs.readdirSync(os.tmpdir()).filter((f) => /^yoy-stt-file-/.test(f));
    expect(scratchLeft).toEqual([]);
  });

  // [self-review 2026-12-12] Two turns can call transcribe_audio in the same
  // millisecond (a scheduled task beside a user turn). The scratch name must
  // not be the clock alone, or both calls write the same conditioned file and
  // one turn can be handed the other's transcript.
  it("A4-M4A-8: two transcriptions started in the same millisecond use different scratch files, each answer is its own", async () => {
    reset();
    setWhisperOnDisk(true);
    // the engine answers with the scratch name it was given, so the two answers cannot be confused
    whisperWritesTxt = null;
    const cp = require("child_process");
    const baseExecFile = cp.execFile;
    const engineScratch = []; // the scratch name the product handed the engine, per engine call
    cp.execFile = (bin, args, opts, cb) => {
      const done = typeof opts === "function" ? opts : cb;
      if (/whisper-cli/.test(String(bin))) {
        const of = args[args.indexOf("-of") + 1];
        engineScratch.push(path.basename(of));
        fs.writeFileSync(of + ".txt", "answer for " + path.basename(of));
        done(null, { stdout: "", stderr: "" });
        return { on() {}, kill() {} };
      }
      return baseExecFile(bin, args, opts, cb);
    };
    const fileA = audioFixture("voice-a.m4a");
    const fileB = audioFixture("voice-b.m4a");
    const realNow = Date.now;
    Date.now = () => 1797000000000; // frozen: both calls see the same millisecond
    let a;
    let b;
    try {
      [a, b] = await Promise.all([
        proto._transcribeAudio.call(makeExec({ apiKeys: {} }), { filePath: fileA }),
        proto._transcribeAudio.call(makeExec({ apiKeys: {} }), { filePath: fileB }),
      ]);
    } finally {
      Date.now = realNow;
      restoreStubs();
    }
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    expect(a.provider).toBe("local");
    expect(b.provider).toBe("local");
    // two engine calls, two different scratch files
    expect(engineScratch).toHaveLength(2);
    expect(engineScratch[0]).not.toBe(engineScratch[1]);
    // each answer is the one written for its own scratch file — never the other call's
    const nameInA = engineScratch.find((n) => a.text.includes(n));
    const nameInB = engineScratch.find((n) => b.text.includes(n));
    expect(nameInA).toBeDefined();
    expect(nameInB).toBeDefined();
    expect(nameInA).not.toBe(nameInB);
    const scratchLeft = fs.readdirSync(os.tmpdir()).filter((f) => /^yoy-stt-file-/.test(f));
    expect(scratchLeft).toEqual([]);
  });
});
