// stt-local-transcribe-ipc-smoke.test.js — [2026-11-08] P3 smoke gap #2 (Hugo, C777)
//
// WHY THIS EXISTS:
//   P3 IPC smoke census (22:20): src/ipc/stt-local-transcribe.js = 39.6KB / 743L,
//   LARGEST zero-coverage IPC module in the repo. It is the entire local whisper
//   pipeline backend: ffmpeg health-check + self-heal, audio conditioning,
//   silence short-circuit, whisper-cli/server invocation, hallucination guards,
//   friendly error mapping, tmp cleanup. A regression here breaks voice input
//   fleet-wide (Boss-reported incidents: STT-OUTAGE 2026-11-06, STT-SELFHEAL
//   2026-11-08 — this module has a real incident history).
//
// WHAT THIS GUARDS (outside contract only — no internals):
//   G1 exports contract: { localSTT, _ffmpegVerified } both functions
//   G2 no-ffmpeg → actionable optIn:true message (Media Engine guidance)
//   G3 _ffmpegVerified: dead binary skipped via health check, healthy cached,
//      cache hit does zero extra execs
//   G4 near-silence → { success:true, transcript:"", silenceDetected:true }
//      and whisper NEVER invoked (1.4GB model not loaded on silence)
//   G5 speech audio + whisper binary missing → structured error, no crash;
//      volumedetect garbage → non-fatal fallthrough (same path)
//   G6 exec "Command failed" → friendly human error (no raw .webm dump),
//      tmp files still cleaned in finally
//   G7 non-command errors pass through verbatim (≤300 chars)

const path = require("path");
const Module = require("module");
// [G10] grabbed BEFORE the Module._load interceptor below, which returns an fs
// stub with no readFileSync — G10 must read the real prod source, not the double.
const nodeFs = require("fs");

const { state, mocks } = vi.hoisted(() => {
  const state = {
    ffmpegQueue: [], // paths resolveFfmpeg() hands out, in order; exhausted → null
    deadMarked: [], // paths passed to markFfmpegDead
    versionBoomFor: null, // ffmpeg path whose `-version` health check fails
    condBoom: false, // audio-conditioning exec fails
    writeBoom: false, // fs.writeFileSync throws (non-command error path)
    volStderr: "", // stderr returned for volumedetect probe
    execCalls: [], // every exec invocation, logged "file args..."
    whisperCalls: [], // exec invocations that look like whisper (must stay 0 in smoke)
    unlinkCalls: [],
    existsAnswers: {}, // fs.existsSync override map
    anyFfmpegOnDisk: false, // ffmpeg-resolver.hasAnyFfmpegOnDisk() answer (G8)
    filterBoomOnly: false, // -af filter chain fails, plain conversion still OK (G9)
    // [STT-BUSY-DECISIVE 2026-11-11] prod now destructures FOUR resolver
    // primitives, not the three this double used to offer. A test double that lags the module's export
    // surface turns a correct prod wire into "clearDead is not a function" —
    // that is exactly how G3 went red. These two fields model the real
    // last-chance primitives, and G10 pins the double to the prod destructure.
    clearDeadCalls: 0, // clearDead() invocations (back-off map wipe)
    allOnDisk: [], // allCandidates() answer; empty → falls back to ffmpegQueue
  };
  const mocks = {};
  return { state, mocks };
});

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return { app: { isPackaged: false, getVersion: () => "1.0.0-test" } };
  }
  if (request === "./ffmpeg-resolver.js") {
    // [ROOT-FIX 2026-11-12] THE SHAPE IS DERIVED, NOT HAND-MAINTAINED.
    // This double lagged prod TWICE in two days — clearDead (11-11, turned G3
    // red) then classifyFfmpegFailure (11-12, turned G6 red) — because every
    // new prod primitive needed a manual edit here and nothing forced one.
    // Now the object starts as a copy of the REAL module's export surface:
    //   - pure primitives (classifyFfmpegFailure & co.) keep their real,
    //     I/O-free implementation -- correct by construction, still hermetic;
    //   - only the I/O-touching primitives are overridden with stubs below.
    // A third primitive can never silently drift again.
    const realResolver = require(path.join(__dirname, "..", "..", "ipc", "ffmpeg-resolver.js"));
    const resolverDouble = Object.assign(Object.create(null), realResolver, {
      resolveFfmpeg: () => state.ffmpegQueue.shift() || null,
      markFfmpegDead: (p) => state.deadMarked.push(p),
      // [STT-FALSE-POSITIVE FIX 2026-11-09] the handler now asks whether ANY
      // binary exists on disk, to tell "never installed" (offer download) apart
      // from "installed but flaky" (never nag) — see G8.
      hasAnyFfmpegOnDisk: () => state.anyFfmpegOnDisk,
      // [STT-BUSY-DECISIVE 2026-11-11] last-chance primitives (see G10).
      clearDead: () => {
        state.clearDeadCalls++;
      },
      allCandidates: () => (state.allOnDisk.length ? state.allOnDisk.slice() : state.ffmpegQueue.slice()),
    });
    mocks.resolver = resolverDouble; // G10 pins this surface to the prod destructure
    return resolverDouble;
  }
  if (request === "child_process") {
    return {
      execFile: (file, args, opts, cb) => {
        state.execCalls.push(file + " " + args.join(" "));
        if (args.some((a) => /whisper/i.test(String(a)))) {
          state.whisperCalls.push(file + " " + args.join(" "));
          cb(new Error("whisper must never run inside smoke test"));
          return;
        }
        if (args[0] === "-version") {
          if (file === state.versionBoomFor) cb(new Error("Command failed: " + file + " -version"));
          else cb(null, { stdout: "ffmpeg version 7.0-test", stderr: "" });
          return;
        }
        if (args.includes("volumedetect")) {
          cb(null, { stdout: "", stderr: state.volStderr });
          return;
        }
        if (args.some((a) => String(a).includes("highpass"))) {
          if (state.condBoom || state.filterBoomOnly)
            cb(new Error("Command failed: " + file + " ... .webm -af highpass=f=80,afftdn=nf=-25 ..."));
          else cb(null, { stdout: "", stderr: "" });
          return;
        }
        // [STT-FALSE-POSITIVE FIX 2026-11-09] the handler now retries a PLAIN
        // conversion (no -af filters) before blaming the binary. condBoom models
        // a genuinely dead binary, so it must fail this call too — otherwise the
        // fallback rescues the run and G6 never reaches its error path.
        if (args.includes("-i") && args.some((a) => String(a).includes(".webm"))) {
          if (state.condBoom) cb(new Error("Command failed: " + file + " ... .webm (plain) ..."));
          else cb(null, { stdout: "", stderr: "" });
          return;
        }
        cb(null, { stdout: "", stderr: "" });
      },
      execFileSync: () => "",
      execSync: () => "",
    };
  }
  if (request === "../runtime/whisper-capability-probe") {
    return { probeWhisperFlags: () => ({ flags: [] }), u05TuneArgs: () => [] };
  }
  if (request === "../runtime/logger") {
    return { warn: () => {}, info: () => {}, error: () => {} };
  }
  if (request === "../runtime/util/boundary-fs") {
    // [L351 2026-11-17] seam moved, not changed: stt's _fs* helpers route through
    // the boundary owner now — mirror the "fs" fake below, same semantics.
    return {
      exists: (p) => state.existsAnswers[String(p)] || false,
      write: (_p, _d) => {
        if (state.writeBoom) throw new Error("EACCES: boom write test");
      },
      remove: (p) => state.unlinkCalls.push(String(p)),
    };
  }
  if (request === "fs") {
    return {
      writeFileSync: (p, _buf) => {
        if (state.writeBoom) throw new Error("EACCES: boom write test");
      },
      existsSync: (p) => state.existsAnswers[String(p)] || false,
      unlinkSync: (p) => state.unlinkCalls.push(String(p)),
      createWriteStream: () => ({ end: () => {} }),
    };
  }
  return __origLoad.call(this, request, parent, isMain);
};
Module._load.__yoyPatched = true;

const sttPath = path.join(__dirname, "..", "..", "ipc", "stt-local-transcribe.js");
let stt;

function resetState() {
  state.ffmpegQueue = ["/good/ffmpeg"];
  state.deadMarked = [];
  state.versionBoomFor = null;
  state.condBoom = false;
  state.writeBoom = false;
  state.volStderr = "";
  state.execCalls = [];
  state.whisperCalls = [];
  state.unlinkCalls = [];
  state.existsAnswers = {};
  state.anyFfmpegOnDisk = false;
  state.filterBoomOnly = false;
  state.clearDeadCalls = 0;
  state.allOnDisk = [];
}

beforeEach(() => {
  // Module-level caches (_cachedFfmpeg, _cachedWhisperPaths) must be fresh per
  // test — the real app runs one long-lived process, cross-test leakage here
  // is a test artifact, not source behaviour.
  delete require.cache[require.resolve(sttPath)];
  stt = require(sttPath);
  resetState();
});


// [DEBT 2026-11-20] single owner of the yue speech-audio request shape used by
// G2/G3-G9: EBML magic + 600-byte body. 10 tests hand-copied this exact object;
// one drifted byte would silently flip which whisper path a test exercises.
// Fresh object per call - no shared mutation across tests.
function mkYueAudioRequest() {
  return {
    audioBuffer: Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(600, 0x42)]),
    lang: "yue",
  };
}

describe("[G1] exports contract", () => {
  test("module exposes localSTT + _ffmpegVerified as functions", () => {
    expect(typeof stt.localSTT).toBe("function");
    expect(typeof stt._ffmpegVerified).toBe("function");
  });
});

describe("[G2] no ffmpeg → actionable optIn message", () => {
  test("resolver exhausted → optIn:true + Media Engine guidance, no crash", async () => {
    state.ffmpegQueue = [];
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(false);
    expect(r.optIn).toBe(true);
    expect(r.error).toContain("Media Engine");
  });
});

describe("[G3] ffmpeg health-check + cache (MISSION-B: one probe, no ladder)", () => {
  test("failed probe → honest null (never blacklisted); healthy one cached, cache hit = zero new execs", async () => {
    state.ffmpegQueue = ["/good/ffmpeg"];
    state.allOnDisk = ["/bad/ffmpeg", "/good/ffmpeg"];
    state.versionBoomFor = null;
    const p1 = await stt._ffmpegVerified();
    expect(p1).toBe("/good/ffmpeg");

    // [MISSION-B RE-PIN 2026-11-13] The decisive sweep (clearDead +
    // allCandidates ladder) is DELETED with the blacklist — Charles
    // directive: one health check; a refused/failed probe is an honest
    // UNKNOWN (null), never condemnation. The new pin asserts: exactly ONE
    // -version exec per verify, zero blacklisting, and the cache-hit law.
    expect(state.deadMarked).toEqual([]); // never blacklist anything
    expect(state.clearDeadCalls).toBe(0); // ladder deleted — nothing to wipe
    const versionProbes = state.execCalls.filter((c) => c.endsWith(" -version"));
    expect(versionProbes).toEqual(["/good/ffmpeg -version"]); // ONE probe, no ladder

    const execsAfterFirst = state.execCalls.length;
    expect(execsAfterFirst).toBeGreaterThan(0);
    const p2 = await stt._ffmpegVerified();
    expect(p2).toBe("/good/ffmpeg");
    expect(state.execCalls.length).toBe(execsAfterFirst); // cache hit: no re-verify
  });

  test("[MISSION-B] probe failure → null + engine kept + retry next press", async () => {
    // The probe-ladder deletion law: a failed health check returns honest
    // null, blacklists nothing, and the next press starts fresh.
    state.ffmpegQueue = ["/good/ffmpeg"];
    state.allOnDisk = ["/good/ffmpeg"];
    state.versionBoomFor = "/good/ffmpeg"; // the ONLY binary fails its probe
    const p1 = await stt._ffmpegVerified();
    expect(p1).toBeNull(); // UNKNOWN, not dead
    expect(state.deadMarked).toEqual([]); // never blacklisted
    expect(state.clearDeadCalls).toBe(0); // ladder deleted
  });
});

// [G10] DOUBLE-DRIFT GUARD (2026-11-11). G3 went red purely because the resolver
// double lagged the module's export surface: prod kept wiring new primitives
// (clearDead/allCandidates) while the double still offered three. Nothing
// complained until a code path actually reached the missing one. So pin the
// double to the PROD destructure — the source of truth is the prod require
// line, not a hand-maintained list here. Add a primitive in prod and this test
// fails immediately, naming it, instead of surfacing later as a phantom
// "x is not a function" in an unrelated scenario.
describe("[G10] resolver double covers the full prod destructure", () => {
  test("every primitive stt-local-transcribe destructures exists on the double", () => {
    const prodSrc = nodeFs.readFileSync(path.join(__dirname, "..", "..", "ipc", "stt-local-transcribe.js"), "utf8");
    const m = prodSrc.match(/const\s*\{([^}]+)\}\s*=\s*require\(\s*["']\.\/ffmpeg-resolver\.js["']\s*\)/);
    expect(m).not.toBeNull(); // the seam itself must stay a destructure
    const wanted = m[1]
      .split(",")
      .map((s) => s.replace(/\/\/.*$/gm, "").trim())
      .filter(Boolean);
    // [MISSION-B RE-PIN 2026-11-13] The destructure is deliberately TWO
    // primitives now (resolveFfmpeg + classifyFfmpegFailure) — the ladder
    // primitives (clearDead/allCandidates) were deleted with the blacklist.
    // Guard against the guard silently degrading to a no-op: if the regex
    // ever stops seeing this exact pair, this fails instead of passing empty.
    expect(wanted).toEqual(["resolveFfmpeg", "classifyFfmpegFailure"]);
    const double = mocks.resolver;
    expect(double).toBeTruthy();
    const missing = wanted.filter((k) => typeof double[k] !== "function");
    expect(missing).toEqual([]); // name the gaps instead of a bare boolean
  });
});

// [G11 2026-11-12] REGRESSION PIN. #1836 deleted the re-resolve + one-retry
// that follows a proven engine death while its message claimed the self-heal
// was "unchanged". Nothing asserted the retry, so nothing went red — the user
// just silently received a misleading "whisper-cli binary not found" for what
// is really a Media Engine problem. This makes the retry a contract: delete it
// again and this test fails by name.
// [MISSION-B RE-PIN 2026-11-13] markFfmpegDead is deleted with the blacklist;
// the surviving self-heal contract is: positive death evidence (verdict
// "dead") → cache invalidate → re-resolve → one retry with a fresh binary.
describe("[G11] proven engine death: invalidate + re-resolve + exactly one retry", () => {
  test("cache invalidated, fresh binary exercised, Media Engine guidance returned", async () => {
    state.condBoom = true;
    state.ffmpegQueue = ["/good/ffmpeg", "/good2/ffmpeg"];
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(false);
    // 1) [MISSION-B] the binary is NEVER blacklisted (mechanism deleted) —
    //    instead the cache is invalidated and a fresh binary re-resolved.
    expect(state.deadMarked).toEqual([]);
    // 2) ... and a SECOND, freshly resolved binary was actually exercised
    //    (its -version re-verify + the conditioning retry)
    const retried = state.execCalls.filter((c) => c.startsWith("/good2/ffmpeg"));
    expect(retried.length).toBeGreaterThan(0);
    // 3) the user gets Media Engine guidance, not a whisper misdiagnosis
    expect(r.error).toContain("auto-recovered");
    expect(r.error).not.toContain("whisper-cli binary not found");
  });
});

describe("[G4] silence short-circuit", () => {
  test("mean_volume < -40dB → silenceDetected, whisper never invoked", async () => {
    state.volStderr = "silence_detected: yes\nmean_volume: -70.2 dB";
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(true);
    expect(r.transcript).toBe("");
    expect(r.silenceDetected).toBe(true);
    expect(state.whisperCalls.length).toBe(0); // 1.4GB model must NOT load
  });
});

describe("[G5] whisper binary resolution", () => {
  test("speech audio + no bundled/brew binary → structured error, no crash", async () => {
    state.volStderr = "mean_volume: -25.0 dB"; // real speech level
    // existsAnswers empty → bundled + brew whisper-cli both "missing"
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(false);
    expect(r.error).toContain("whisper-cli binary not found");
  });

  test("volumedetect garbage (no mean_volume match) → non-fatal fallthrough", async () => {
    state.volStderr = "totally unexpected output";
    const r = await stt.localSTT(mkYueAudioRequest());
    // not silent → proceeds to binary resolution → structured not-found error
    expect(r.success).toBe(false);
    expect(r.error).toContain("whisper-cli binary not found");
  });
});

describe("[G6] exec failure → friendly error + tmp cleanup", () => {
  test("Command failed mapped to human text, raw webm dump never surfaced, tmp unlinked", async () => {
    state.condBoom = true;
    state.ffmpegQueue = ["/good/ffmpeg", "/good2/ffmpeg"]; // recovery path for retry
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(false);
    expect(r.error).toContain("auto-recovered");
    expect(r.error).not.toContain(".webm");
    expect(r.error.length).toBeLessThanOrEqual(300);
    // finally block cleaned both tmp artefacts
    const unlinked = state.unlinkCalls.join("|");
    expect(unlinked).toContain("yoy-stt-");
    expect(unlinked).toContain(".webm");
    expect(unlinked).toContain(".wav");
  });
});

describe("[G7] non-command errors pass through", () => {
  test("write failure error surfaces verbatim (≤300 chars)", async () => {
    state.writeBoom = true;
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(false);
    expect(r.error).toContain("boom write");
    expect(r.error.length).toBeLessThanOrEqual(300);
  });
});

// ── [STT-FALSE-POSITIVE FIX 2026-11-09] Boss-reported regression guards ──────
// Symptom: voice input works, then "after a while" EVERY mic press shows the
// "Voice input needs the free media engine (ffmpeg)" download prompt — on a Mac
// where ffmpeg is installed and healthy (verified 9.0.1, `-version` exit 0).
// Cause: one transient probe/filter failure permanently blacklisted the only
// good binary, and the handler showed the install nag instead of retrying.
describe("[G8] flaky install must never nag to download", () => {
  test("binary on disk but resolver exhausted → optIn:false, retry wording, no Media Engine nag", async () => {
    state.ffmpegQueue = []; // resolver gave up (binary sitting in back-off)
    state.anyFfmpegOnDisk = true; // ...but ffmpeg IS installed on this machine
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.success).toBe(false);
    expect(r.optIn).toBe(false); // the bug: this used to be true
    expect(r.error).not.toContain("Media Engine");
    expect(r.error.toLowerCase()).toContain("try again");
  });

  test("nothing on disk → optIn:true still offered (G2 parity, genuine first install)", async () => {
    state.ffmpegQueue = [];
    state.anyFfmpegOnDisk = false;
    const r = await stt.localSTT(mkYueAudioRequest());
    expect(r.optIn).toBe(true);
    expect(r.error).toContain("Media Engine");
  });
});

describe("[G9] filter-chain failure is an enhancement loss, not a dead binary", () => {
  test("filters fail + plain conversion OK → binary KEPT, pipeline continues", async () => {
    state.filterBoomOnly = true; // -af highpass/afftdn chain fails
    state.volStderr = "mean_volume: -25.0 dB"; // real speech level
    const r = await stt.localSTT(mkYueAudioRequest());
    // A healthy binary must never be condemned for a filter-only failure.
    expect(state.deadMarked).not.toContain("/good/ffmpeg");
    // A plain (filter-free) conversion must have been attempted as the rescue.
    expect(state.execCalls.some((c) => c.includes("-i") && c.includes(".webm") && !c.includes("highpass"))).toBe(true);
    // And the pipeline continued past conditioning (fails later for its own reason).
    expect(r.success).toBe(false);
    expect(r.error).toContain("whisper-cli binary not found");
  });
});
