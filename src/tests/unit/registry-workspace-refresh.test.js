/**
 * registry-loader: the workspace registry must not stay frozen at whatever was seeded on first boot.
 *
 * Found by the 2026-12-14 weekly scan: the workspace copy on this machine was from Dec 5 (35 providers /
 * 3 zai-coding models) while the bundled registry had 38 / 5. `seedWorkspaceRegistry()` only copied the
 * bundle when the workspace file was MISSING, so an existing install never received new models, prices or
 * capability flags — and the alias-lossless test read the stale file and failed in a way that looked like a
 * code defect. Fix: refresh the workspace copy when the bundled `_meta.version` is newer, keep hand-added
 * providers, keep a timestamped backup, never overwrite a newer workspace copy.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let loader;
let dir;

beforeAll(async () => {
  // The module seeds on import; point it at a throwaway data root so the test never touches the real profile.
  process.env.YOY_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-regfix-"));
  const mod = await import("../../ai/registry-loader.js");
  loader = mod.default || mod;
});

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2));
}
function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8"));
}
function registry(version, providers) {
  return { _meta: { version }, providers };
}
function bundled() {
  return registry("5.9.20", {
    openai: { models: { "gpt-x": { id: "gpt-x", maxOutput: 1 } } },
    "zai-coding": { models: { a: { id: "a" }, b: { id: "b" } } },
  });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-regfix-case-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("registry workspace refresh", () => {
  it("refreshes a stale workspace copy from the newer bundle, keeps user-only providers, writes a backup", () => {
    const wsPath = path.join(dir, "workspace", "ai-model-registry.json");
    const bundlePath = path.join(dir, "bundled.json");
    writeJson(bundlePath, bundled());
    writeJson(
      wsPath,
      registry("5.9.4", {
        openai: { models: { "gpt-old": { id: "gpt-old" } } },
        mine: { models: { local: { id: "local" } } },
      }),
    );

    expect(loader.refreshWorkspaceRegistry(wsPath, bundlePath)).toBe(true);

    const after = readJson(wsPath);
    expect(after._meta.version).toBe("5.9.20");
    expect(Object.keys(after.providers).sort()).toEqual(["mine", "openai", "zai-coding"]);
    expect(after.providers.mine.models.local.id).toBe("local"); // user provider survived
    const backups = fs.readdirSync(path.dirname(wsPath)).filter((f) => f.includes(".bak-"));
    expect(backups.length).toBe(1);
    expect(readJson(path.join(path.dirname(wsPath), backups[0]))._meta.version).toBe("5.9.4");
  });

  it("never overwrites a NEWER workspace copy (the weekly auto-updater may be ahead of the bundle)", () => {
    const wsPath = path.join(dir, "workspace", "ai-model-registry.json");
    const bundlePath = path.join(dir, "bundled.json");
    writeJson(bundlePath, bundled());
    writeJson(wsPath, registry("5.10.0", { future: { models: {} } }));

    expect(loader.refreshWorkspaceRegistry(wsPath, bundlePath)).toBe(false);
    expect(readJson(wsPath)._meta.version).toBe("5.10.0");
  });

  it("does nothing when the versions are equal (no churn, no backup file)", () => {
    const wsPath = path.join(dir, "workspace", "ai-model-registry.json");
    const bundlePath = path.join(dir, "bundled.json");
    writeJson(bundlePath, bundled());
    writeJson(wsPath, bundled());

    expect(loader.refreshWorkspaceRegistry(wsPath, bundlePath)).toBe(false);
    expect(fs.readdirSync(path.dirname(wsPath)).filter((f) => f.includes(".bak-")).length).toBe(0);
  });

  it("compares versions numerically, not as strings (5.9.9 < 5.9.18)", () => {
    const wsPath = path.join(dir, "workspace", "ai-model-registry.json");
    const bundlePath = path.join(dir, "bundled.json");
    writeJson(bundlePath, registry("5.9.18", bundled().providers));
    writeJson(wsPath, registry("5.9.9", { openai: { models: {} } }));

    expect(loader.refreshWorkspaceRegistry(wsPath, bundlePath)).toBe(true);
    expect(readJson(wsPath)._meta.version).toBe("5.9.18");
  });

  it("is tolerant of a missing file or unparsable JSON (returns false, never throws)", () => {
    const wsPath = path.join(dir, "workspace", "ai-model-registry.json");
    const bundlePath = path.join(dir, "bundled.json");
    writeJson(bundlePath, bundled());
    expect(loader.refreshWorkspaceRegistry(wsPath, bundlePath)).toBe(false);
    fs.mkdirSync(path.dirname(wsPath), { recursive: true });
    fs.writeFileSync(wsPath, "{not json");
    expect(loader.refreshWorkspaceRegistry(wsPath, bundlePath)).toBe(false);
  });
});
