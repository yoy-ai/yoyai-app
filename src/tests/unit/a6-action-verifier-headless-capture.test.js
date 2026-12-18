/**
 * Regression test — the nut.js fallback never captures without a display.
 *
 * WHY (ledger row 187, CI shard 2/4 worker death, root-caused 2026-12-12):
 * `_takeSilentScreenshot` falls back to a direct `nutScreen.capture()` when
 * the injected screenshot callback did not answer. On Linux with no display
 * server (no DISPLAY, no WAYLAND_DISPLAY) that native call dies with SIGSEGV
 * (exit 139). No try/catch can intercept it, so the vitest worker goes down
 * and vitest only reports "Worker exited unexpectedly". Proven on
 * ci/bisect-shard2: runs 48885571281 and 48886108160.
 *
 * The installed nut.js package is NEVER loaded by this file on any platform:
 * the two module ids are intercepted on Module.prototype.require and answered
 * with a stub, and the platform is set through the configurable
 * `process.platform` property. Loading the modules is not the fault; the
 * capture call is. So the guard is pinned as "capture is never called".
 *
 * Contract pinned:
 *   H1. linux, no DISPLAY, no WAYLAND_DISPLAY -> { path: null }, capture never called
 *   H2. linux, WAYLAND_DISPLAY only          -> capture proceeds (Wayland is a display)
 *   H3. linux, DISPLAY set                   -> capture proceeds
 *   H4. darwin, no display variables         -> capture proceeds (macOS unchanged)
 *   H5. win32, no display variables          -> capture proceeds (Windows unchanged)
 *   H6. linux headless, injected callback answers -> its path is used (the guard is fallback-only)
 *   H7. linux headless, injected callback returns a missing file -> { path: null }, capture never called
 *   H8. harness: the nut.js ids resolve to the stub, not to the installed package
 */

import fs from "node:fs";
import { createRequire, Module } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require2 = createRequire(import.meta.url);
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tools/action-verifier.js");
const { ActionVerifier } = require2(SRC);

const NUT_IDS = ["@nut-tree/nut-js", "@nut-tree-fork/nut-js"];
const PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");
const DISPLAY_KEYS = ["DISPLAY", "WAYLAND_DISPLAY"];
const realRequire = Module.prototype.require;

let tmpDir;
let shotPath;
let nutStub;
let loaded;
let captureCalls;
let captureArgs;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "av-headless-"));
  shotPath = path.join(tmpDir, "shot.png");
  loaded = [];
  captureCalls = 0;
  captureArgs = [];

  // The stub writes the file it returns, exactly like a real capture would.
  const screen = {
    config: {},
    capture: async (name) => {
      captureCalls += 1;
      captureArgs.push(name);
      fs.writeFileSync(shotPath, "png");
      return shotPath;
    },
  };
  nutStub = { screen };
  Module.prototype.require = function (request) {
    if (NUT_IDS.includes(request)) {
      loaded.push(request);
      return nutStub;
    }
    return realRequire.apply(this, arguments);
  };
});

afterEach(() => {
  Module.prototype.require = realRequire;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// Runs `fn` as if the process were `platform` with exactly the display
// variables in `env` (every other one is unset). Restores both, whatever happens.
async function asDisplay(platform, env, fn) {
  const saved = {};
  for (const key of DISPLAY_KEYS) {
    saved[key] = process.env[key];
    if (key in env) process.env[key] = env[key];
    else delete process.env[key];
  }
  Object.defineProperty(process, "platform", { ...PLATFORM, value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", PLATFORM);
    for (const key of DISPLAY_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

const throwingCallback = () => Promise.reject(new Error("boom"));

describe("nut.js fallback: no display, no capture", () => {
  it("H1 linux + no DISPLAY + no WAYLAND_DISPLAY degrades to { path: null } without calling capture", async () => {
    const verifier = new ActionVerifier({ takeScreenshot: throwingCallback });
    const result = await asDisplay("linux", {}, () => verifier._takeSilentScreenshot("after"));
    expect(result).toEqual({ path: null });
    expect(captureCalls).toBe(0);
  });

  it("H7 linux headless: an injected callback that returns a missing file degrades without calling capture", async () => {
    const missing = path.join(tmpDir, "missing.png");
    const verifier = new ActionVerifier({ takeScreenshot: () => Promise.resolve({ path: missing }) });
    const result = await asDisplay("linux", {}, () => verifier._takeSilentScreenshot("before"));
    expect(result).toEqual({ path: null });
    expect(captureCalls).toBe(0);
  });

  it("H6 linux headless: an injected callback that answers still has its path used", async () => {
    const injected = path.join(tmpDir, "injected.png");
    fs.writeFileSync(injected, "png");
    const verifier = new ActionVerifier({ takeScreenshot: () => Promise.resolve({ path: injected }) });
    const result = await asDisplay("linux", {}, () => verifier._takeSilentScreenshot("before"));
    expect(result).toEqual({ path: injected });
    expect(loaded).toEqual([]);
    expect(captureCalls).toBe(0);
  });

  const WITH_DISPLAY = [
    ["H2 linux, WAYLAND_DISPLAY only: Wayland counts as a display", "linux", { WAYLAND_DISPLAY: "wayland-0" }],
    ["H3 linux, DISPLAY set", "linux", { DISPLAY: ":0" }],
    ["H4 darwin, no display variables: macOS unchanged", "darwin", {}],
    ["H5 win32, no display variables: Windows unchanged", "win32", {}],
  ];
  for (const [label, platform, env] of WITH_DISPLAY) {
    it(`${label} -> capture proceeds through nut.js`, async () => {
      const verifier = new ActionVerifier({ takeScreenshot: throwingCallback });
      const result = await asDisplay(platform, env, () => verifier._takeSilentScreenshot("after"));
      expect(result).toEqual({ path: shotPath });
      expect(loaded).toEqual(["@nut-tree/nut-js"]);
      expect(captureCalls).toBe(1);
      expect(captureArgs[0]).toMatch(/^verify_after_\d+$/);
    });
  }

  it("H8 harness: the nut.js ids resolve to the stub, never to the installed package", () => {
    const nextToProduct = createRequire(SRC);
    expect(nextToProduct("@nut-tree/nut-js").screen.capture).toBe(nutStub.screen.capture);
    expect(nextToProduct("@nut-tree-fork/nut-js").screen.capture).toBe(nutStub.screen.capture);
  });
});
