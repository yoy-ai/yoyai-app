/**
 * Python Resolver Tests — cross-platform Python discovery
 */

import { describe, it, expect } from "vitest";

describe("Python Resolver", () => {
  // We test the resolver by importing it and checking it returns something valid.
  // The actual Python path will differ per machine, but the function should never throw.

  it("findPython returns a bin and source", async () => {
    const { findPython } = await import("../../runtime/python-resolver");
    const result = findPython();
    expect(result).toHaveProperty("bin");
    expect(result).toHaveProperty("source");
    expect(typeof result.bin).toBe("string");
    expect(result.bin.length).toBeGreaterThan(0);
  });

  it("findPython source is one of the expected values", async () => {
    const { findPython } = await import("../../runtime/python-resolver");
    const result = findPython();
    expect(["bundled", "venv", "component", "system", "env", "fallback"]).toContain(result.source);
  });

  it("getPythonName returns a short name", async () => {
    const { getPythonName } = await import("../../runtime/python-resolver");
    const name = getPythonName();
    expect(["python3", "python", "python.exe"]).toContain(name);
  });

  it("findPython with skipBundled still returns a result", async () => {
    const { findPython } = await import("../../runtime/python-resolver");
    const result = findPython({ skipBundled: true });
    expect(result).toHaveProperty("bin");
    expect(result.bin.length).toBeGreaterThan(0);
  });

  // ── [installer-deps 2026-12-05] component python (fresh-Mac chain) ──────

  it("findPython prefers the component python over system python when installed", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const nodePath = await import("node:path");
    const { findPython } = await import("../../runtime/python-resolver");

    const dataDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-pycomp-"));
    // Shape the component tree like python-build-standalone installs it:
    // components/python-runtime/<version>/python/bin/python3
    const version = "3.12.16-test";
    const binDir = nodePath.join(dataDir, "components", "python-runtime", version, "python", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(nodePath.join(binDir, "python3.12"), "#!/bin/sh\n");
    fs.symlinkSync("python3.12", nodePath.join(binDir, "python3"));

    const origData = process.env.YOY_DATA_DIR;
    const origPy = process.env.KOKORO_PYTHON;
    delete process.env.KOKORO_PYTHON;
    process.env.YOY_DATA_DIR = dataDir;
    try {
      const result = findPython({ skipBundled: true });
      expect(result.source).toBe("component");
      expect(result.bin).toContain("components");
      expect(result.bin).toContain("python-runtime");
    } finally {
      if (origData) process.env.YOY_DATA_DIR = origData;
      else delete process.env.YOY_DATA_DIR;
      if (origPy) process.env.KOKORO_PYTHON = origPy;
    }
  });

  it("findPython ignores a missing component python (clean fallback, no crash)", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const nodePath = await import("node:path");
    const { findPython } = await import("../../runtime/python-resolver");

    const dataDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "yoy-pycomp-"));
    const origData = process.env.YOY_DATA_DIR;
    process.env.YOY_DATA_DIR = dataDir;
    try {
      const result = findPython({ skipBundled: true });
      expect(result.source).not.toBe("component"); // falls through cleanly
    } finally {
      if (origData) process.env.YOY_DATA_DIR = origData;
      else delete process.env.YOY_DATA_DIR;
    }
  });

  it("KOKORO_PYTHON env override works", async () => {
    const { findPython } = await import("../../runtime/python-resolver");
    // Set env var to a non-existent path — should skip it and fall through
    const orig = process.env.KOKORO_PYTHON;
    process.env.KOKORO_PYTHON = "/nonexistent/python";
    const result = findPython();
    expect(result.source).not.toBe("env");
    // Restore
    if (orig) process.env.KOKORO_PYTHON = orig;
    else delete process.env.KOKORO_PYTHON;
  });

  // ── ROOT-CAUSE FIX (2026-09-25): capability verification ──────────────────

  it("pythonHasModules returns true for stdlib and false for a bogus module", async () => {
    const { findPython, pythonHasModules } = await import("../../runtime/python-resolver");
    const { bin } = findPython();
    // 'os' is stdlib — any real interpreter imports it.
    expect(pythonHasModules(bin, ["os"])).toBe(true);
    // This module cannot exist — must come back false, not throw.
    expect(pythonHasModules(bin, ["__no_such_module_xyz__"])).toBe(false);
  });

  it("pythonHasModules with empty module list is a no-op true", async () => {
    const { pythonHasModules } = await import("../../runtime/python-resolver");
    expect(pythonHasModules("/usr/bin/python3", [])).toBe(true);
    expect(pythonHasModules("/usr/bin/python3", undefined)).toBe(true);
  });

  it("findPython with requiredModules still returns a usable bin", async () => {
    const { findPython } = await import("../../runtime/python-resolver");
    // Every candidate must import 'os' (stdlib) — so some interpreter is found.
    const result = findPython({ requiredModules: ["os"] });
    expect(result).toHaveProperty("bin");
    expect(result.bin.length).toBeGreaterThan(0);
    expect(typeof result.verified).toBe("boolean");
  });

  it("findPython with an impossible requiredModules falls back (no throw)", async () => {
    const { findPython } = await import("../../runtime/python-resolver");
    // No interpreter on earth imports this — resolver must not throw, must fall back.
    const result = findPython({ requiredModules: ["__no_such_module_xyz__"] });
    expect(result).toHaveProperty("bin");
    expect(result.bin.length).toBeGreaterThan(0);
    // Nothing satisfied it, so verification did not pass.
    expect(result.verified).toBe(false);
    expect(result.source).toBe("fallback");
  });
});
