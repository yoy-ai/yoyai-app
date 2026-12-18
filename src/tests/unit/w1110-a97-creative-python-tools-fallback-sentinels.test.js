/**
 * W1110-A97 — creative-python-tools.js fallback sentinels
 *
 * Four silent catches in creative-python-tools.js (python-backed document/chart
 * facade) swallowed errors with no rationale and no trail:
 *   L15  _getPath require fallback       (SILENT — plan paths degrade to null)
 *   L25  withUtf8Cookie require fallback (SILENT — identity passthrough)
 *   L87  python resolver fall-through    (EMPTY — bare fall-through)
 *   L105 _resolvePython best-effort venv (EMPTY — bare catch)
 *
 * All four are genuine expected-degradation paths: the facade must keep loading
 * when optional runtime modules are missing, and every downstream consumer
 * surfaces its own failure (track_progress/get_active_plan return
 * { success:false, error }; execFile errors carry stderr + P3-169 hint).
 * Fix is comment-only sentinels — zero behavior change.
 *
 * Contract:
 *   A97-1  module surface: single export applyCreativePythonTools
 *   A97-2  mixin applies the six documented prototype methods
 *   A97-3  runtime/paths missing: module STILL loads; track_progress degrades
 *          VISIBLY (error return, never a silent crash)
 *   A97-4  python-encoding missing: module still loads (identity fallback)
 *   A97-5  _pythonBin fall-through: resolver throw -> explicit homebrew/PATH
 *          candidates probed -> never undefined, cached per-module
 *   A97-6  anti-regression: zero bare catch blocks in the file
 *   A97-7  anti-regression: all 4 sentinel rationales present at their sites
 *
 * Hermetic via _resolveFilename redirect + require-cache seeding scoped to the
 * TOOLS parent only (11:50 lesson: Module._load hooks break under vitest's
 * vite-node loader; cache-patching does not).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import Module from "node:module";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const nodeRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(__dirname, "../../tool-handlers/creative-python-tools.js");

const origResolve = Module._resolveFilename;
const probeCalls = [];
let poisonPaths = false;
let poisonEncoding = false;
let stubResolver = false;
const FAKE = {
  paths: "/__a97_fake__/runtime/paths.js",
  encoding: "/__a97_fake__/runtime/python-encoding.js",
  resolver: "/__a97_fake__/runtime/python-resolver.js",
};

function notFound(request) {
  const err = new Error(`A97 simulated missing module: ${request}`);
  err.code = "MODULE_NOT_FOUND";
  return err;
}

function seedResolver() {
  nodeRequire.cache[FAKE.resolver] = {
    id: FAKE.resolver,
    filename: FAKE.resolver,
    loaded: true,
    exports: {
      findPython: () => {
        throw new Error("A97 simulated resolver failure");
      },
      pythonHasModules: (bin, mods) => {
        probeCalls.push({ bin, mods });
        return bin === "python3";
      },
    },
  };
}

function installHook() {
  Module._resolveFilename = function (request, parent, isMain, options) {
    const fromTools = parent && parent.filename === TOOLS;
    if (fromTools && poisonPaths && /runtime\/paths$/.test(request)) throw notFound(request);
    if (fromTools && poisonEncoding && /python-encoding$/.test(request)) throw notFound(request);
    if (fromTools && stubResolver && /python-resolver$/.test(request)) return FAKE.resolver;
    return origResolve.call(this, request, parent, isMain, options);
  };
}

function freshLoad() {
  // vitest's CJS interop can key this module under a different resolved id —
  // sweep every cache entry pointing at the file so top-level re-evaluates
  // (A97-3/A97-4 depend on the try/catch at module top-level running again).
  for (const k of Object.keys(nodeRequire.cache)) {
    if (nodeRequire.cache[k]?.filename === TOOLS) delete nodeRequire.cache[k];
  }
  return nodeRequire(TOOLS);
}

describe("W1110-A97 creative-python-tools fallback sentinels", () => {
  beforeEach(() => {
    probeCalls.length = 0;
    poisonPaths = false;
    poisonEncoding = false;
    stubResolver = false;
    installHook();
  });
  afterEach(() => {
    Module._resolveFilename = origResolve;
    delete nodeRequire.cache[FAKE.resolver];
    for (const k of Object.keys(nodeRequire.cache)) {
      if (nodeRequire.cache[k]?.filename === TOOLS) delete nodeRequire.cache[k];
    }
  });

  it("A97-1 module surface: single export applyCreativePythonTools", () => {
    const m = freshLoad();
    expect(Object.keys(m)).toEqual(["applyCreativePythonTools"]);
    expect(typeof m.applyCreativePythonTools).toBe("function");
  });

  it("A97-2 mixin applies the six documented prototype methods", () => {
    class FakeExecutor {}
    freshLoad().applyCreativePythonTools(FakeExecutor, {});
    for (const name of [
      "_pythonBin",
      "_resolvePython",
      "_runPythonScript",
      "_runPythonFile",
      "_trackProgress",
      "_getActivePlan",
    ]) {
      expect(typeof FakeExecutor.prototype[name], `prototype.${name}`).toBe("function");
    }
  });

  it("A97-3 runtime/paths missing: module loads, track_progress degrades VISIBLY", () => {
    // vite-node keeps its own module map in-process, so top-level re-evaluation
    // needs a plain-node child (11:50 lesson: CJS require chains bypass vitest
    // hooks — same family of problems, solved by full isolation).
    const res = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const Module = require("module");
      const orig = Module._resolveFilename;
      Module._resolveFilename = function (request, parent, isMain, options) {
        if (parent && parent.filename === ${JSON.stringify(TOOLS)} && /runtime\\/paths$/.test(request)) {
          const e = new Error("A97 simulated missing module: " + request);
          e.code = "MODULE_NOT_FOUND";
          throw e;
        }
        return orig.call(this, request, parent, isMain, options);
      };
      const m = require(${JSON.stringify(TOOLS)});
      class FakeExecutor { constructor() { this.dataDir = "/tmp"; } }
      m.applyCreativePythonTools(FakeExecutor, {});
      new FakeExecutor()._trackProgress({ waveId: "w1", waveStatus: "done" })
        .then((out) => console.log(JSON.stringify({ loaded: true, out })))
        .catch((e) => console.log(JSON.stringify({ loaded: true, threw: e.message })));
    `,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    const out = JSON.parse(res.stdout.trim().split("\n").pop());
    expect(out.loaded).toBe(true); // facade survives optional-module loss
    expect(out.threw).toBeUndefined(); // never a silent crash
    expect(out.out.success).toBe(false); // degrades VISIBLY
    expect(String(out.out.error)).toMatch(/track_progress error:/);
  });

  it("A97-4 python-encoding missing: module still loads (identity fallback)", () => {
    const res = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const Module = require("module");
      const orig = Module._resolveFilename;
      Module._resolveFilename = function (request, parent, isMain, options) {
        if (parent && parent.filename === ${JSON.stringify(TOOLS)} && /python-encoding$/.test(request)) {
          const e = new Error("A97 simulated missing module: " + request);
          e.code = "MODULE_NOT_FOUND";
          throw e;
        }
        return orig.call(this, request, parent, isMain, options);
      };
      const m = require(${JSON.stringify(TOOLS)});
      console.log(JSON.stringify({ keys: Object.keys(m) }));
    `,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    expect(JSON.parse(res.stdout.trim()).keys).toEqual(["applyCreativePythonTools"]);
  });

  it("A97-5 _pythonBin fall-through: resolver throw -> explicit candidates -> string, cached", () => {
    stubResolver = true;
    seedResolver();
    const m = freshLoad();
    class FakeExecutor {}
    m.applyCreativePythonTools(FakeExecutor, {});
    const exec = new FakeExecutor();
    const bin = exec._pythonBin("nonexistent_module_for_a97");
    expect(typeof bin).toBe("string");
    expect(bin.length).toBeGreaterThan(0);
    const probedBins = probeCalls.map((c) => c.bin);
    expect(probedBins).toContain("/opt/homebrew/bin/python3");
    expect(probedBins).toContain("python3");
    expect(exec._pythonBin("nonexistent_module_for_a97")).toBe(bin); // cached per-module
  });

  it("A97-6 anti-regression: zero bare catch blocks in creative-python-tools.js", () => {
    const src = fs.readFileSync(TOOLS, "utf8");
    const bare = src.match(/catch\s*\([^)]*\)\s*\{\s*\}/g) || [];
    expect(bare, `bare catches found: ${bare.join(" | ")}`).toHaveLength(0);
  });

  it("A97-7 anti-regression: all 4 sentinel rationales present at their sites", () => {
    const src = fs.readFileSync(TOOLS, "utf8");
    // Windows widened 200/260 -> 480 (queue#88): each fallback catch now also
    // carries a YOY_DEBUG bounded log line between rationale and fallback
    // statement — same block, same ordering, larger char distance.
    expect(src).toMatch(/expected: optional module[\s\S]{0,480}?_getPath = null;/);
    expect(src).toMatch(/expected: optional module[\s\S]{0,480}?withUtf8Cookie = \(s\) => s;/);
    expect(src).toMatch(/fall through — best-effort[\s\S]{0,200}?\*\//);
    expect(src).toMatch(/best-effort: venv preferred[\s\S]{0,480}?never a bare name/);
  });
});
