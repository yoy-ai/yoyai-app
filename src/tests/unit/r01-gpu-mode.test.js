import { mkTmpDir } from "../helpers/tmp-dir.js";
("use strict");
/**
 * r01-gpu-mode.test.js — R01: hardware-acceleration mode with crash-recovery fallback.
 *
 * Root cause this guards: main.js used to call app.disableHardwareAcceleration()
 * unconditionally (to dodge a macOS-ARM GPU crash), forcing SwiftShader CPU
 * rendering → ~21% idle CPU. The fix enables hardware acceleration by default
 * while keeping an auto-fallback after repeated GPU crashes.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const gpuMode = require("../../runtime/gpu-mode.js");

const tmpDir = () => mkTmpDir("gpu-mode-test-");

describe("R01 GPU mode — decision logic", () => {
  test("defaults to ENABLED (hardware acceleration) with no prior state", () => {
    const d = tmpDir();
    expect(gpuMode.shouldDisableHardwareAcceleration(d, {})).toBe(false);
  });

  test("YOY_DISABLE_GPU=1 forces software rendering", () => {
    const d = tmpDir();
    expect(gpuMode.shouldDisableHardwareAcceleration(d, { YOY_DISABLE_GPU: "1" })).toBe(true);
  });

  test("YOY_ENABLE_GPU=1 overrides a persisted disable flag", () => {
    const d = tmpDir();
    gpuMode.noteGpuCrash(d, 1000);
    gpuMode.noteGpuCrash(d, 2000);
    const third = gpuMode.noteGpuCrash(d, 3000);
    expect(third.persistedDisable).toBe(true);
    // persisted disable would normally win …
    expect(gpuMode.shouldDisableHardwareAcceleration(d, {})).toBe(true);
    // … but an explicit opt-in forces hardware back on
    expect(gpuMode.shouldDisableHardwareAcceleration(d, { YOY_ENABLE_GPU: "1" })).toBe(false);
  });
});

describe("R01 GPU mode — crash recovery", () => {
  test("single crash does NOT persist a disable", () => {
    const d = tmpDir();
    const r = gpuMode.noteGpuCrash(d, 1000);
    expect(r.count).toBe(1);
    expect(r.persistedDisable).toBe(false);
    expect(gpuMode.shouldDisableHardwareAcceleration(d, {})).toBe(false);
  });

  test("threshold (3) crashes within the window persist software fallback", () => {
    const d = tmpDir();
    const base = 1_000_000;
    gpuMode.noteGpuCrash(d, base);
    gpuMode.noteGpuCrash(d, base + 1000);
    const r = gpuMode.noteGpuCrash(d, base + 2000);
    expect(r.count).toBe(3);
    expect(r.persistedDisable).toBe(true);
    expect(gpuMode.shouldDisableHardwareAcceleration(d, {})).toBe(true);
  });

  test("crashes outside the 10-minute window are pruned (no false fallback)", () => {
    const d = tmpDir();
    const base = 5_000_000;
    gpuMode.noteGpuCrash(d, base);
    gpuMode.noteGpuCrash(d, base + 60_000);
    // 3rd crash 11 minutes after the first two → the two stale ones drop out
    const r = gpuMode.noteGpuCrash(d, base + 11 * 60_000);
    expect(r.count).toBe(1);
    expect(r.persistedDisable).toBe(false);
    expect(gpuMode.shouldDisableHardwareAcceleration(d, {})).toBe(false);
  });

  test("fallback flag is really persisted to disk when the dir is writable", () => {
    // Contrast case for the best-effort test below: proves the writer is not
    // simply a no-op, so "never throws" cannot be satisfied by never writing.
    const d = tmpDir();
    gpuMode.noteGpuCrash(d, 1000);
    gpuMode.noteGpuCrash(d, 2000);
    gpuMode.noteGpuCrash(d, 3000);
    const raw = JSON.parse(fs.readFileSync(path.join(d, gpuMode.MODE_FILE), "utf8"));
    expect(raw.disabled).toBe(true);
    expect(raw.crashes).toEqual([1000, 2000, 3000]);
  });

  test("never throws AND never persists when the state dir is unwritable", () => {
    const d = tmpDir();
    // Deterministic cross-platform "cannot write here": occupy the intended
    // state-directory path with a regular file so mkdirSync fails on every OS
    // and for every user. The old premise (path.join("/proc", …)) was ambient —
    // on Windows it resolves to C:\proc, which is in fact writable, so the test
    // passed without ever exercising the failure path.
    const blockedDir = path.join(d, "blocked-as-dir");
    fs.writeFileSync(blockedDir, "this is a file, not a directory");

    expect(() => gpuMode.noteGpuCrash(blockedDir, 1000)).not.toThrow();

    // Prove the write genuinely failed rather than silently succeeding:
    // reset() surfaces _write()'s boolean result.
    expect(fs.existsSync(path.join(blockedDir, gpuMode.MODE_FILE))).toBe(false);
    expect(gpuMode.reset(blockedDir)).toBe(false);

    // Unresolvable state → safe default (hardware acceleration stays enabled).
    expect(gpuMode.shouldDisableHardwareAcceleration(blockedDir, {})).toBe(false);
  });

  test("corrupt state file is treated as no state (safe default, no throw)", () => {
    const d = tmpDir();
    fs.writeFileSync(path.join(d, gpuMode.MODE_FILE), "{ this is not json ");
    expect(() => gpuMode.shouldDisableHardwareAcceleration(d, {})).not.toThrow();
    expect(gpuMode.shouldDisableHardwareAcceleration(d, {})).toBe(false);
    const r = gpuMode.noteGpuCrash(d, 1000);
    expect(r.count).toBe(1);
  });
});
