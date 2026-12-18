// w1109-stt-ipc-silent-catch.test.js — [2026-11-09 17:45 AME heartbeat]
//
// WHY THIS EXISTS:
//   audit-silent-catch.cjs flagged src/ipc/stt-local-transcribe.js with 17
//   EMPTY/SILENT sites (largest IPC cluster left unclaimed in the W1109
//   sweep). Every one is a real failure path in the voice-input pipeline
//   (this module has incident history: STT-OUTAGE 2026-11-06, STT-SELFHEAL
//   2026-11-08, STT-FALSE-POSITIVE 2026-11-09). Fix policy (Bible §5 /
//   W1109 lane #1460 convention): observable trail, zero behaviour change —
//   fail-open preserved everywhere.
//
// WHAT THIS PINS:
//   B1 tmp cleanup failure now warns — unlink EACCES on .wav → exactly ONE
//      "[STT] tmp wav cleanup failed" warn, result unchanged (fail-open)
//   B2 ENOENT is the common case → ZERO cleanup warns (no happy-path noise)
//   B3 model-download broadcast failure warns ONCE across many progress
//      ticks (warn-once flag), downloadFailed result still returned
//   S  source pins: no swallow-ALL catch block remains; trail tags present
//      (mapper ×2, u05 probe, broadcast, single cleanup owner) + logger
//      sentinels. Single-owner re-pin: 926d06ede folded the 6 per-site
//      ENOENT filters and per-site tag strings into _sttUnlink — one
//      unlinkSync, one filter, tag picked by extension (.wav/.webm/other).
//
// C958 RE-PIN (2026-11-12 18:08, Boss order: resolve everything):
//   9edcd8258 (#1819 W1109+W1110 trail restoration) added the
//   [STT-BLAME-FIX] husk gate (<200B in-memory payload → honest
//   "Recording didn't capture audio" error, engine never touched) and
//   routed the trail through runtime/logger (_sttWarn). Two fixture-
//   coupled consequences, ZERO assertion weakening:
//   1. fixtures upgraded 10B "fake-webm" → 300B pseudo-webm so the
//      B1/B2/B3 flows reach their real degradation paths (a 10B husk
//      now exits early at the gate — by design, never reaches cleanup
//      or download).
//   2. the "../runtime/logger" mock now BRIDGES warn into console.warn
//      so the trail spy keeps observing _sttWarn output (was noop).
//   3. source-side: _sttUnlink now emits the non-ENOENT trail itself
//      (EACCES on .wav -> one "[STT] tmp wav cleanup failed" warn),
//      restoring the B1/B2 contract the #1819 carve had silenced —
//      the centralisation pin (exactly 1 unlinkSync) still holds.
//   A/B verified: pristine pre-merge main c56cfe8d3 = 7/7 green;
//   merged main 83c825ff8 = 4/7 red (gate ate husks, noop ate warns);
//   this re-pin = 7/7 green. Blast radius: other 9 STT suites 115/115.

const path = require("path");
const Module = require("module");
const fs = require("fs");

const { state } = vi.hoisted(() => {
  const state = {
    ffmpegQueue: [],
    deadMarked: [],
    condBoom: false,
    volStderr: "",
    unlinkMode: null, // null: record only | { code, only: /re/ } → throw
    unlinkCalls: [],
    existsAnswersFn: null, // custom existsSync predicate
    dlProgressTicks: 3,
    dlOk: false,
    warns: [],
  };
  return { state };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { isPackaged: false, getVersion: () => "1.0.0-test" },
      BrowserWindow: {
        getAllWindows: () => {
          throw new Error("no windows in test");
        },
      },
    };
  }
  if (request === "./ffmpeg-resolver.js") {
    return {
      resolveFfmpeg: () => state.ffmpegQueue.shift() || null,
      markFfmpegDead: (p) => state.deadMarked.push(p),
      hasAnyFfmpegOnDisk: () => false,
    };
  }
  if (request === "child_process") {
    return {
      execFile: (file, args, opts, cb) => {
        if (args[0] === "-version") {
          cb(null, { stdout: "ffmpeg version 7.0-test", stderr: "" });
          return;
        }
        if (args.includes("volumedetect")) {
          cb(null, { stdout: "", stderr: state.volStderr });
          return;
        }
        cb(null, { stdout: "", stderr: "" });
      },
      execFileSync: () => "",
      execSync: () => "",
    };
  }
  if (request === "../runtime/whisper-model-manager") {
    return {
      WhisperModelManager: class {
        constructor() {}
        cleanup() {}
        async ensureModel(onProgress) {
          for (let i = 1; i <= state.dlProgressTicks; i++) onProgress(i, 100, i * 30);
          return state.dlOk ? { ok: true, path: "/dl/ggml-medium.bin" } : { ok: false, error: "network boom" };
        }
      },
    };
  }
  if (request === "../runtime/logger") {
    // C958: _sttWarn routes through runtime/logger — bridge into
    // console.warn so the trail spy still observes degraded-path warns.
    return {
      warn: (...a) => {
        console.warn(...a);
      },
      info: () => {},
      error: () => {},
    };
  }
  if (request === "../runtime/util/boundary-fs") {
    // [L351 2026-11-17] seam moved, not changed: stt's _fs* helpers route through
    // the boundary owner now — mirror the "fs" fake below, same semantics.
    return {
      exists: (p) => (state.existsAnswersFn ? state.existsAnswersFn(String(p)) : false),
      write: () => {},
      remove: (p) => {
        state.unlinkCalls.push(String(p));
        if (state.unlinkMode && (!state.unlinkMode.only || state.unlinkMode.only.test(String(p)))) {
          const e = new Error(state.unlinkMode.code + ": permission denied, unlink");
          e.code = state.unlinkMode.code;
          throw e;
        }
      },
    };
  }
  if (request === "fs") {
    return {
      writeFileSync: () => {},
      existsSync: (p) => (state.existsAnswersFn ? state.existsAnswersFn(String(p)) : false),
      unlinkSync: (p) => {
        state.unlinkCalls.push(String(p));
        if (state.unlinkMode && (!state.unlinkMode.only || state.unlinkMode.only.test(String(p)))) {
          const e = new Error(state.unlinkMode.code + ": permission denied, unlink");
          e.code = state.unlinkMode.code;
          throw e;
        }
      },
      createWriteStream: () => ({ end: () => {} }),
    };
  }
  return __origLoad.call(this, request, parent, isMain);
};

const sttPath = path.join(__dirname, "..", "..", "ipc", "stt-local-transcribe.js");
let stt;
let warnSpy;

// C958: a 300B pseudo-webm clip — real-recording size so the husk gate
// (<200B in-memory payload, [STT-BLAME-FIX]) passes it through to the
// actual degradation paths under test.
const fakeClip = () => Buffer.alloc(300, 0x1a);

function resetSttState() {
  state.ffmpegQueue = ["/good/ffmpeg"];
  state.deadMarked = [];
  state.condBoom = false;
  state.volStderr = "mean_volume: -25.0 dB"; // speech level
  state.unlinkMode = null;
  state.unlinkCalls = [];
  state.existsAnswersFn = null;
  state.dlProgressTicks = 3;
  state.dlOk = false;
  state.warns = [];
}

beforeEach(() => {
  delete require.cache[require.resolve(sttPath)];
  stt = require(sttPath);
  resetSttState();
  warnSpy = vi.spyOn(console, "warn").mockImplementation((...a) => {
    state.warns.push(a.map(String).join(" "));
  });
});

afterEach(() => {
  warnSpy.mockRestore();
});

const sttWarns = () => state.warns.filter((w) => w.includes("[STT]"));

describe("[B1] tmp cleanup failure → observable trail, fail-open kept", () => {
  test("unlink EACCES on .wav → exactly one warn, structured error still returned", async () => {
    state.unlinkMode = { code: "EACCES", only: /\.wav$/ };
    const r = await stt.localSTT({ audioBuffer: fakeClip(), lang: "yue" });
    // whisper missing → structured error (unchanged by the warn trail)
    expect(r.success).toBe(false);
    expect(r.error).toContain("whisper-cli binary not found");
    const w = sttWarns();
    expect(w.length).toBe(1);
    expect(w[0]).toContain("[STT] tmp wav cleanup failed");
    expect(w[0]).toContain("EACCES");
    // input unlink (no throw for non-wav) must NOT warn
    expect(w.filter((x) => x.includes("tmp input")).length).toBe(0);
  });
});

describe("[B2] ENOENT is the common case → zero noise", () => {
  test("unlink throws ENOENT everywhere → no cleanup warns, result unchanged", async () => {
    state.unlinkMode = { code: "ENOENT" };
    const r = await stt.localSTT({ audioBuffer: fakeClip(), lang: "yue" });
    expect(r.success).toBe(false);
    expect(r.error).toContain("whisper-cli binary not found");
    expect(sttWarns().length).toBe(0);
  });
});

describe("[B3] model-download broadcast failure → warn ONCE, not per tick", () => {
  test("3 progress ticks, every broadcast throws → exactly 1 warn + downloadFailed result", async () => {
    // whisper binary exists, model does not → first-run download path
    state.existsAnswersFn = (p) => /whisper-cli|whisper/i.test(p) && !/ggml/.test(p);
    const r = await stt.localSTT({ audioBuffer: fakeClip(), lang: "yue" });
    expect(r.success).toBe(false);
    expect(r.downloadFailed).toBe(true);
    expect(r.error).toContain("network boom");
    const w = sttWarns().filter((x) => x.includes("model-download"));
    expect(w.length).toBe(1); // warn-once across state.dlProgressTicks=3 ticks
    expect(w[0]).toContain("progress broadcast failed");
  });

  test("fresh module → warn-once flag resets (per-process semantics, not permanent)", async () => {
    state.existsAnswersFn = (p) => /whisper/i.test(p) && !/ggml/.test(p);
    await stt.localSTT({ audioBuffer: fakeClip(), lang: "yue" });
    expect(sttWarns().filter((x) => x.includes("model-download")).length).toBe(1);
    delete require.cache[require.resolve(sttPath)];
    stt = require(sttPath);
    resetSttState();
    state.existsAnswersFn = (p) => /whisper/i.test(p) && !/ggml/.test(p);
    await stt.localSTT({ audioBuffer: fakeClip(), lang: "yue" });
    expect(sttWarns().filter((x) => x.includes("model-download")).length).toBe(1);
  });
});

describe("[S] source pins — single cleanup owner, trail tags present", () => {
  const src = () => fs.readFileSync(sttPath, "utf8");

  // regex-built so this file never quotes a live catch shape verbatim
  const bareRx = /catch \(_\w*\) \{\}/;

  test("zero swallow-ALL catch blocks remain in the source", () => {
    expect(src().match(bareRx) || []).toHaveLength(0);
  });

  test("trail tags present — mapper ×2, u05 probe, broadcast, cleanup owner", () => {
    const s = src();
    for (const tag of [
      ") - naive locale strip degrades yue/zh-HK:", // _mapLangCode fallback — tag is dynamic, this is the stable tail
      "legacy code-switch prompts active", // prompt-mapper fallback — module-load path, tag is dynamic
      "whisper flag probe failed — dropping U05 tuning flags",
      "model-download progress broadcast failed",
      '"[STT] " + tag + " failed: "', // cleanup-owner trail format (built once, not copied per site)
      "tmp wav cleanup",
      "tmp input cleanup",
      "tmp file cleanup",
    ])
      expect(s.includes(tag)).toBe(true);
  });

  test("cleanup is single-owner: 1 boundary.remove + 1 ENOENT filter, 0 raw unlinkSync", () => {
    // 926d06ede folded per-site filters into _sttUnlink; [RE-PIN L351] token moved to the boundary-fs owner, invariant unchanged.
    const s = src();
    expect((s.match(/boundary\.remove/g) || []).length).toBe(1);
    expect((s.match(/code !== "ENOENT"/g) || []).length).toBe(1);
    expect((s.match(/unlinkSync/g) || []).length).toBe(0);
  });
});
