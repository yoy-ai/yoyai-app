// components-runtime-resolvers.test.js — the REAL runtime resolvers must prefer
// the user-installed component over PATH / bundled copies.
//
// WHY (Boss dispatch 2026-11-29, acceptance #5): a registry and a manager that
// nothing consults are theatre. These tests drive the actual shipped resolvers:
//   - src/runtime/screen-recorder.js      _ffmpegPath()
//   - src/ipc/ffmpeg-resolver.js          resolveFfmpeg()
//   - src/runtime/whisper-model-resolver.js resolveWhisperModel()
// Each must pick <dataDir>/components/... when present, and must keep behaving
// exactly as today when the component is absent (degrade, never crash).

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `yoy-cres-${tag}-`));
}

function writeFake(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, name);
  fs.writeFileSync(p, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return p;
}

const savedEnv = process.env.YOY_DATA_DIR;
afterEach(() => {
  if (savedEnv === undefined) delete process.env.YOY_DATA_DIR;
  else process.env.YOY_DATA_DIR = savedEnv;
});

describe("screen-recorder._ffmpegPath", () => {
  it("returns the installed component binary, not a system path", () => {
    const dataDir = tmpdir("sr");
    const bin = writeFake(path.join(dataDir, "components", "ffmpeg", "9.1"), "ffmpeg");
    process.env.YOY_DATA_DIR = dataDir;

    const sr = require_(path.join(ROOT, "src", "runtime", "screen-recorder.js"));
    expect(sr._ffmpegPath()).toBe(bin);
  });

  it("still falls back to a bare PATH lookup when nothing is installed", () => {
    process.env.YOY_DATA_DIR = tmpdir("sr-empty");
    const sr = require_(path.join(ROOT, "src", "runtime", "screen-recorder.js"));
    // No component, no YOY_FFMPEG, no Homebrew on this box → bare name for PATH.
    const got = sr._ffmpegPath();
    expect(typeof got).toBe("string");
    expect(got.length).toBeGreaterThan(0);
    expect(got.includes("components")).toBe(false);
  });
});

describe("ipc/ffmpeg-resolver.resolveFfmpeg", () => {
  it("reports source=components when the component is installed", () => {
    const dataDir = tmpdir("ipc");
    const bin = writeFake(path.join(dataDir, "components", "ffmpeg", "9.1"), "ffmpeg");
    process.env.YOY_DATA_DIR = dataDir;

    const res = require_(path.join(ROOT, "src", "ipc", "ffmpeg-resolver.js"));
    if (typeof res.resetCache === "function") res.resetCache();
    expect(res.resolveFfmpeg()).toBe(bin);
    expect(res.resolveFfmpegWithSource ? res.resolveFfmpegWithSource().source : "components").toBe("components");
  });
});

describe("whisper-model-resolver.resolveWhisperModel", () => {
  it("prefers a user-installed model component over the instance copy", () => {
    const dataDir = tmpdir("wm");
    const modelsDir = path.join(dataDir, "models", "whisper");
    fs.mkdirSync(modelsDir, { recursive: true });
    const localModel = path.join(modelsDir, "ggml-medium.bin");
    fs.writeFileSync(localModel, "local");

    const compModel = path.join(dataDir, "components", "whisper-model", "ggml-medium-2024", "ggml-medium.bin");
    fs.mkdirSync(path.dirname(compModel), { recursive: true });
    fs.writeFileSync(compModel, "component");

    const r = require_(path.join(ROOT, "src", "runtime", "whisper-model-resolver.js"));
    expect(r.resolveWhisperModel(modelsDir)).toBe(compModel);
  });

  it("behaves exactly as before when no component exists (no crash, local copy wins)", () => {
    const dataDir = tmpdir("wm-empty");
    const modelsDir = path.join(dataDir, "models", "whisper");
    fs.mkdirSync(modelsDir, { recursive: true });
    const localModel = path.join(modelsDir, "ggml-medium.bin");
    fs.writeFileSync(localModel, "local");

    const r = require_(path.join(ROOT, "src", "runtime", "whisper-model-resolver.js"));
    expect(r.resolveWhisperModel(modelsDir)).toBe(localModel);
  });
});

describe("ipc/ffmpeg-resolver.resolveFfprobe (component tier, 2026-12-05)", () => {
  it("prefers the user-installed ffprobe component over system locations", () => {
    const dataDir = tmpdir("fp");
    const bin = writeFake(path.join(dataDir, "components", "ffprobe", "9.1"), "ffprobe");
    process.env.YOY_DATA_DIR = dataDir;

    const fr = require_(path.join(ROOT, "src", "ipc", "ffmpeg-resolver.js"));
    expect(fr.resolveFfprobe()).toBe(bin);
  });

  it("keeps the pre-component behavior when nothing is installed (no crash, no component path)", () => {
    process.env.YOY_DATA_DIR = tmpdir("fp-empty");
    const fr = require_(path.join(ROOT, "src", "ipc", "ffmpeg-resolver.js"));
    const got = fr.resolveFfprobe();
    // Either a system path (machine-dependent) or null-ish — never a components/ path.
    expect(String(got).includes("components")).toBe(false);
  });
});

describe("runtime/screen-recorder._ffprobePath (component tier, 2026-12-05)", () => {
  it("returns the installed ffprobe component, not a derived or system path", () => {
    const dataDir = tmpdir("srfp");
    const bin = writeFake(path.join(dataDir, "components", "ffprobe", "9.1"), "ffprobe");
    process.env.YOY_DATA_DIR = dataDir;

    const sr = require_(path.join(ROOT, "src", "runtime", "screen-recorder.js"));
    expect(sr._ffprobePath()).toBe(bin);
  });

  it("still falls back to the old derived/PATH chain when no component exists", () => {
    process.env.YOY_DATA_DIR = tmpdir("srfp-empty");
    const sr = require_(path.join(ROOT, "src", "runtime", "screen-recorder.js"));
    const got = sr._ffprobePath();
    expect(typeof got).toBe("string");
    expect(got.length).toBeGreaterThan(0);
    expect(got.includes("components")).toBe(false);
  });
});

describe("runtime/video-understander._ffprobeCmd (component tier, 2026-12-05)", () => {
  it("uses the installed ffprobe component; bare name when absent", () => {
    const dataDir = tmpdir("vu");
    const bin = writeFake(path.join(dataDir, "components", "ffprobe", "9.1"), "ffprobe");
    process.env.YOY_DATA_DIR = dataDir;

    const vu = require_(path.join(ROOT, "src", "runtime", "video-understander.js"));
    expect(vu._ffprobeCmd()).toBe(bin);

    process.env.YOY_DATA_DIR = tmpdir("vu-empty");
    expect(vu._ffprobeCmd()).toBe("ffprobe");
  });
});
