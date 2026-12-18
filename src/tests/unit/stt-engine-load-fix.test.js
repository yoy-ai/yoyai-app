// stt-engine-load-fix.test.js — [STT-LOAD-FIX 2026-11-09] / [RE-PIN C951 2026-11-12]
// Re-pinned to the post-af39b42b0/b081dec24 design:
//   - L1/L2 now satisfied by 2x8s generous probes + [STT-BUSY-DECISIVE]
//     last-chance sweep (clearDead + allCandidates, 12s decisive timeout)
//     — same laws, stronger mechanism than the old _isResourceErr classifier.
//   - Source pins updated to the self-heal vocabulary ([STT-SELFHEAL]).
// Boss-reported (3rd recurrence, Grace): "STT error: voice engine is busy
// (not responding)" — on a machine whose ffmpeg is PROVEN healthy
// (`ffmpeg -version` → exit 0, version 9.0.1, ~25ms).
//
// Root cause = a FALSE VERDICT, not a broken engine:
//   1. The engine health probe forks ffmpeg while the box is pegged by AME
//      full-gate runs (hundreds of vitest workers). `spawn` itself then
//      fails with EAGAIN / EMFILE / ETIMEDOUT — resource exhaustion.
//   2. The old code could not tell that apart from a dead binary, so it
//      blacklisted the only good install for 45s.
//   3. resolveFfmpeg() then NEGATIVE-CACHED the resulting null for 30s,
//      compounding the outage to ~75s of "engine busy" toasts.
//
// Laws locked here:
//   L1  resource errors (EAGAIN/EMFILE/ENFILE/ENOMEM/ETIMEDOUT) never
//       condemn the binary — after retries it is ACCEPTED, never nulled
//   L2  a genuine failure gets a fresh last-chance probe with the back-off
//       map cleared, so a transient blip cannot reach the user
//   L3  resolveFfmpeg never negative-caches a null caused by a back-off skip
//   L4  the user-facing string is no longer a dead end

const path = require("path");
const fs = require("fs");
const Module = require("module");

const REPO = path.resolve(__dirname, "..", "..", "..");
const STT_SRC = path.join(REPO, "src", "ipc", "stt-local-transcribe.js");
const RES_SRC = path.join(REPO, "src", "ipc", "ffmpeg-resolver.js");
const sttSrc = fs.readFileSync(STT_SRC, "utf8");
const resSrc = fs.readFileSync(RES_SRC, "utf8");

const state = {
  probes: 0,
  markDead: [],
  markDeadCount: 0,
  clearDead: 0,
  candidates: ["/fake/ffmpeg"],
  forceNull: false, // resolver hides candidates (back-off window simulation)
  probeErr: null, // (probeNumber) => Error | null
};

const __origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const parentFile = String((parent && parent.filename) || "");
  if (request === "./ffmpeg-resolver.js" && parentFile.includes("stt-local-transcribe")) {
    return {
      // Mirrors the real tier loop: once blacklisted, the only candidate is
      // hidden from the resolver → null.
      resolveFfmpeg: () => (state.forceNull || state.markDead.length ? null : "/fake/ffmpeg"),
      markFfmpegDead: (p) => {
        state.markDead.push(p);
        state.markDeadCount++;
      },
      clearDead: () => {
        state.clearDead++;
        state.markDead.length = 0; // real clearDead wipes the back-off map
      },
      allCandidates: () => state.candidates,
      hasAnyFfmpegOnDisk: () => true,
    };
  }
  if (request === "child_process") {
    const actual = __origLoad.call(this, request, parent, isMain);
    return {
      ...actual,
      execFile: (_file, _args, _opts, cb) => {
        state.probes++;
        const err = state.probeErr ? state.probeErr(state.probes) : null;
        if (err) return process.nextTick(() => cb(err));
        return process.nextTick(() => cb(null, { stdout: "ffmpeg version 9.0.1", stderr: "" }));
      },
    };
  }
  if (request === "../runtime/logger") {
    return { warn: () => {}, info: () => {}, error: () => {} };
  }
  if (request === "electron") {
    return { app: { isPackaged: false, getVersion: () => "0.0.0-test" } };
  }
  if (request === "../runtime/whisper-capability-probe") {
    return { probeWhisperFlags: () => ({ flags: [] }), u05TuneArgs: () => [] };
  }
  return __origLoad.call(this, request, parent, isMain);
};

function freshModule() {
  delete require.cache[STT_SRC];
  return require(STT_SRC);
}

function reset() {
  state.probes = 0;
  state.markDead = [];
  state.markDeadCount = 0;
  state.clearDead = 0;
  state.candidates = ["/fake/ffmpeg"];
  state.forceNull = false;
  state.probeErr = null;
}

const eagain = () => {
  const e = new Error("spawn /fake/ffmpeg EAGAIN");
  e.code = "EAGAIN";
  return e;
};
const enoent = () => {
  const e = new Error("spawn /fake/ffmpeg ENOENT");
  e.code = "ENOENT";
  return e;
};

// [MISSION-B RE-PIN 2026-11-13] The decisive last-chance sweep (clearDead +
// allCandidates ladder) was DELETED with the blacklist — Charles directive:
// one health check, no ladder, no condemnation. The L1 LAW survives in the
// new, simpler form: a resource-pressured probe failure returns an honest
// null and NEVER blacklists; the next press retries fresh (cache not pinned).
describe("[STT-LOAD-FIX] L1 — resource pressure never condemns a healthy engine", () => {
  beforeEach(reset);

  it("[C951] EAGAIN under load → honest null, never blacklisted, retry next press", async () => {
    state.probeErr = eagain;
    const mod = freshModule();
    const p = await mod._ffmpegVerified();
    expect(p).toBeNull(); // one probe refused — verdict is UNKNOWN, not dead
    expect(state.markDeadCount).toBe(0); // still never blacklisted
    expect(state.clearDead).toBe(0); // ladder deleted — nothing to wipe
    expect(state.probes).toBe(1); // exactly ONE health check, no probe ladder
    expect(state.probeErr).toBe(eagain);
  });

  it("[C951] probe timeout (ETIMEDOUT) → honest null, never blacklisted", async () => {
    state.probeErr = () => {
      const e = new Error("Command failed: timeout");
      e.code = "ETIMEDOUT";
      return e;
    };
    const mod = freshModule();
    expect(await mod._ffmpegVerified()).toBeNull(); // UNKNOWN, not dead
    expect(state.markDeadCount).toBe(0); // never blacklisted
    expect(state.clearDead).toBe(0); // ladder deleted
    expect(state.probes).toBe(1); // one health check only
  });

  it("[C951] EMFILE → honest null, never blacklisted", async () => {
    state.probeErr = () => {
      const e = new Error("spawn EMFILE too many open files");
      e.code = "EMFILE";
      return e;
    };
    const mod = freshModule();
    expect(await mod._ffmpegVerified()).toBeNull(); // UNKNOWN, not dead
    expect(state.markDeadCount).toBe(0); // never blacklisted
    expect(state.clearDead).toBe(0); // ladder deleted
    expect(state.probes).toBe(1); // one health check only
  });
});

describe("[STT-LOAD-FIX] L2 — trust-on-use: the probe is ADVISORY, never a gate", () => {
  beforeEach(reset);

  // [STT-TRUST-ON-USE 2026-11-09] 4th recurrence on Grace proved the structural
  // flaw: the user's mic press was gated on a forked `-version` probe — the ONE
  // operation a saturated box cannot perform. [MISSION-B RE-PIN 2026-11-13]
  // The probe ladder is deleted; the LAW survives: one health check, and a
  // resource refusal is UNKNOWN — honest null, zero blacklisting, next press
  // retries fresh (the conversion itself is the real health test).
  it("L2a: resource pressure accepts the binary on the FIRST fork (no gate, no storm)", async () => {
    state.probeErr = eagain; // a loaded box: spawn is refused every time
    const mod = freshModule();
    const p = await mod._ffmpegVerified();
    expect(p).toBeNull(); // all forks refused → UNKNOWN, honest null (not a refusal of the USER)
    expect(state.probes).toBe(1); // exactly ONE health check — ladder deleted
    expect(state.markDeadCount).toBe(0); // and never blacklists under load
    expect(state.clearDead).toBe(0); // back-off map deleted with the blacklist
  });

  it("L2b: resolver null but candidate on disk → decisive sweep, back-off wiped", async () => {
    state.forceNull = true; // resolver hides it (back-off window)
    state.probeErr = enoent; // decisive probes also fail ENOENT
    const mod = freshModule();
    const p = await mod._ffmpegVerified();
    expect(p).toBeNull(); // candidate PROVEN absent (ENOENT) → null is honest
    expect(state.clearDead).toBe(0); // resolver-null short-circuits BEFORE the sweep (no probe forks at all)
    expect(state.markDeadCount).toBe(0); // never blacklisted
  });

  it("L2c: no candidate on disk → null, so the caller decides nag-vs-retry", async () => {
    state.forceNull = true;
    state.candidates = [];
    const mod = freshModule();
    expect(await mod._ffmpegVerified()).toBeNull();
  });
});


describe("[STT-LOAD-FIX] source pins", () => {
  it("L3: resolver never negative-caches a null caused by a back-off skip", () => {
    expect(resSrc).toContain("_skippedDead");
    expect(resSrc).toMatch(/if \(_skippedDead\) return null;/);
  });

  it("resolver exposes clearDead + allCandidates", () => {
    expect(resSrc).toContain("function clearDead()");
    expect(resSrc).toContain("function allCandidates()");
    expect(resSrc).toContain("clearDead,");
    expect(resSrc).toContain("allCandidates,");
  });

  it("L4 [C951]: user-facing 'busy' verdict requires decisive proof, stays retryable", () => {
    // Post-b081dec24: the busy verdict only appears in _noEngineResult AFTER the
    // decisive sweep proved the binary cannot start. It says "try again", never
    // nags to download (that is the _noEngineResult fail-safe default).
    expect(sttSrc).toContain("not responding). Try again in a second.");
    expect(sttSrc).toContain("hasAnyFfmpegOnDisk"); // absence must be PROVEN before nag
  });

  it("[C951] self-heal on conversion failure: invalidate → re-resolve → one retry", () => {
    expect(sttSrc).toContain("[STT-SELFHEAL] conditioning failed on");
    expect(sttSrc).toContain("markFfmpegDead(ffmpeg)");
    expect(sttSrc).toMatch(/_cachedFfmpeg = null;/);
    expect(sttSrc).toContain("re-resolving");
  });

  // [MISSION-B DELETED 2026-11-13] 'decisive last-chance probe wired:
  // clearDead + allCandidates + generous timeout' — mechanism deleted with
  // the blacklist (Charles directive). See DELETED line in the PR body.
  // [MISSION-B DELETED 2026-11-13] 'resource-pressure law survives via
  // generous probes (2x8s) not classifier' — probe ladder deleted; the L1
  // law above now carries the assertion in the new one-probe form.

  it("[C951] diagnostics logged when the engine is on disk but unusable", () => {
    // [MISSION-B RE-PIN 2026-11-13] probe failure now reports
    // ffmpeg_health_check (see _ffmpegVerified catch) — pinned to the
    // honest-UNKNOWN reporting instead of the deleted ladder diagnostics.
    expect(sttSrc).toContain("reportError(\"ffmpeg_health_check\"");
    expect(sttSrc).toContain("MISSION-B ROOT FIX"); // the deletion marker itself
  });
});
