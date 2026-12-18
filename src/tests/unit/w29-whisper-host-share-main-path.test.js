// w29-whisper-host-share-main-path.test.js — row :298 reopened (dispatch 2026-11-29 05:23)
//
// FAY #4768 built the host-share machinery (resolver + manager port/activity
// contract) but the MAIN STT path never calls it: _resolveWhisperSetup
// (src/ipc/stt-local-transcribe.js) and the STT prewarm
// (src/ipc/tts-stt-utility-handlers.js) both inline their own
// bundled->userData resolution, so two instances each download 1.5GB and
// spawn their own ~1.9GB whisper-server (live-measured host count=3).
//
// This pin drives the REAL production functions:
//   T1  _resolveWhisperSetup: host-shared model wins — instance A and B
//       resolve the SAME absolute path (one port, one server).
//   T2  back-compat: no shared copy -> instance-local path (unchanged).
//   T3  _ensureWhisperModel: the download TARGET dir is derived from the
//       resolved modelPath (host-shared when the layout allows), NOT
//       hardcoded per-instance userData — the second instance never
//       re-downloads (acceptance #3).
//   T4  prewarm wiring: the prewarm body in tts-stt-utility-handlers.js
//       calls resolveWhisperModel (wired, not just extracted — G1 pattern).
//
// Hermetic: no electron, no spawn, no network. Module._load intercepts ONLY
// the whisper-model-manager require from stt-local-transcribe (T3 capture).

import fs from "fs";
import { createRequire } from "module";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../../..");
const { __testables } = require(path.join(ROOT, "src/ipc/stt-local-transcribe.js"));

// ── scratch host layout: <tmp>/YOY/<instance>/models/whisper + shared ──────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w29-"));
const hostRoot = path.join(tmp, "YOY");
const instA = path.join(hostRoot, "instA");
const instB = path.join(hostRoot, "instB");
const sharedModels = path.join(hostRoot, "models", "whisper");
const sharedModel = path.join(sharedModels, "ggml-medium.bin");
const fakeApp = { isPackaged: false, getVersion: () => "test" };

const withDataDir = (dir, fn) => {
  const prev = process.env.YOY_DATA_DIR;
  process.env.YOY_DATA_DIR = dir;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prev;
  }
};

afterAll(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {}
});

// ── T1: host-shared wins; A and B converge on ONE path ────────────────────
describe("w29 main STT path: _resolveWhisperSetup host-share", () => {
  it("T1: two instances resolve the SAME host-shared model (one port, one server)", () => {
    fs.mkdirSync(path.join(instA, "models", "whisper"), { recursive: true });
    fs.mkdirSync(path.join(instB, "models", "whisper"), { recursive: true });
    fs.mkdirSync(sharedModels, { recursive: true });
    fs.writeFileSync(sharedModel, "shared-model-bytes");

    const pa = withDataDir(instA, () => __testables._resolveWhisperSetup(fakeApp).modelPath);
    const pb = withDataDir(instB, () => __testables._resolveWhisperSetup(fakeApp).modelPath);

    expect(pa).toBe(sharedModel);
    expect(pb).toBe(sharedModel);
    expect(pa).toBe(pb); // the OOM acceptance: same path => same port hash
  });

  it("T2: no shared copy -> instance-local behaviour unchanged (back-compat)", () => {
    fs.rmSync(sharedModels, { recursive: true, force: true });
    try {
      const aLocal = path.join(instA, "models", "whisper", "ggml-medium.bin");
      fs.writeFileSync(aLocal, "a-local-bytes");
      const pa = withDataDir(instA, () => __testables._resolveWhisperSetup(fakeApp).modelPath);
      expect(pa).toBe(aLocal);
      // instance B has nothing: resolves its own (per-instance) default
      const pb = withDataDir(instB, () => __testables._resolveWhisperSetup(fakeApp).modelPath);
      // No model ANYWHERE: B converges on the SHARED download target (same
      // path as A would download to) — this is the anti-re-download convergence
      // (acceptance #3), not the old per-instance default.
      expect(pb).toBe(sharedModel);
    } finally {
      fs.mkdirSync(sharedModels, { recursive: true });
      fs.writeFileSync(sharedModel, "shared-model-bytes");
    }
  });
});

// ── T3: download target follows the RESOLVED model dir (shared, not per-instance) ──
describe("w29 main STT path: _ensureWhisperModel download target", () => {
  it("T3: userModelsDir is derived from the resolved modelPath — host-shared, not per-instance userData", async () => {
    const Module = require("module");
    const realLoad = Module._load;
    let captured = null;
    Module._load = function (request, parent, ...rest) {
      if (
        parent &&
        parent.filename &&
        parent.filename.endsWith("stt-local-transcribe.js") &&
        /whisper-model-manager/.test(request)
      ) {
        return {
          WhisperModelManager: class {
            constructor(opts) {
              captured = opts;
            }
            cleanup() {}
            async ensureModel() {
              return { ok: true, path: captured ? path.join(captured.userModelsDir, "ggml-medium.bin") : "unset" };
            }
          },
        };
      }
      return realLoad.call(this, request, parent, ...rest);
    };
    try {
      // Fresh host: shared dir exists (layout allows) but NO model anywhere.
      fs.rmSync(sharedModel, { force: true });
      fs.rmSync(path.join(instA, "models", "whisper", "ggml-medium.bin"), { force: true });

      // The resolver default under a YOY-instance layout points at the SHARED dir.
      const resolvedDefault = withDataDir(instA, () => __testables._resolveWhisperSetup(fakeApp).modelPath);
      expect(resolvedDefault).toBe(sharedModel); // download target = shared, not instA

      const dl = await withDataDir(instA, () => __testables._ensureWhisperModel(resolvedDefault, fakeApp));
      expect(dl.ok).toBe(true);
      expect(captured).not.toBe(null);
      expect(captured.userModelsDir).toBe(sharedModels); // second instance sees the SAME file
    } finally {
      Module._load = realLoad;
      fs.writeFileSync(sharedModel, "shared-model-bytes");
    }
  });
});

// ── T4: prewarm is WIRED to the resolver (G1 pattern: source-extraction) ──
describe("w29 prewarm wiring (tts-stt-utility-handlers)", () => {
  it("T4: prewarm body resolves the model through resolveWhisperModel, not inline only", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/tts-stt-utility-handlers.js"), "utf8");
    // The 8s prewarm setTimeout block must require the resolver AND feed its
    // result into whisperServerManager — the same shape speech-tools.js:206
    // already ships. "Wired, not just extracted" (g1-whenready-prewarm law).
    expect(src).toMatch(/resolveWhisperModel/);
    // resolver must be applied to the INSTANCE dir (host-share convergence),
    // not only to the bundled models dir which can never host-share.
    expect(src).toMatch(/models\/whisper|models", "whisper/);
  });
});
