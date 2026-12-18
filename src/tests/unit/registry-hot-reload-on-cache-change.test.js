/**
 * The renderer registry client must pick up a NEW registry file written while the
 * app is running — without an app restart.
 *
 * INCIDENT (2026-12-16): `_ensureLoaded()` began with `if (this._ready) return;`.
 * The weekly auto-updater writes a fresh registry to the cache file while the app
 * is open, but once `_ready` was true the client returned the in-memory snapshot
 * forever — so the API tab / capability tab kept showing the OLD model list until
 * the user restarted the app.
 *
 * Fix: re-stat the cache file on every `_ensureLoaded()` call; when its
 * mtime:size stamp changed, drop the snapshot and reload through the normal path.
 *
 * This test drives the real RegistryClient with a temp cacheDir and no network.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { RegistryClient } = require_(path.join(ROOT, "src/runtime/registry/RegistryClient.js"));

function tempCacheDir(tag) {
  const dir = path.join(os.tmpdir(), `yoy-regreload-${tag}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeClient(cacheDir) {
  const client = new RegistryClient({ cacheDir, sourcePath: path.join(ROOT, "src/ai/ai-model-registry.json") });
  // No network in unit tests: the weekly fetch path must fall through to the cache.
  client._fetchWithTimeout = async () => {
    throw new Error("offline (unit test)");
  };
  return client;
}

describe("RegistryClient hot-reload when the registry file changes on disk", () => {
  it("returns the NEW file contents after the cache file is rewritten, with no restart", async () => {
    const cacheDir = tempCacheDir("hotreload");
    const client = makeClient(cacheDir);

    // First load: builds from the bundled source and writes the cache file.
    const before = await client.getAll();
    expect(Array.isArray(before)).toBe(true);

    const cachePath = path.join(cacheDir, "registry.json");
    expect(fs.existsSync(cachePath)).toBe(true);

    // Simulate the weekly auto-updater: rewrite the cache file with a NEW registry
    // that carries a model the current snapshot does not have.
    const cached = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    expect(Array.isArray(cached.models)).toBe(true);
    const INJECTED = "hot-reload/injected-model";
    cached.models.push({
      id: INJECTED,
      provider: "hot-reload",
      label: "Injected",
      yoyTrusted: true,
      hidden: false,
    });
    cached.version = "99.9.9";
    fs.writeFileSync(cachePath, JSON.stringify(cached, null, 2));

    // Same client instance, NO restart, NO refresh() call.
    const after = await client.getAll();
    expect(after.some((m) => m.id === INJECTED)).toBe(true);
    expect(await client.getVersion()).toBe("99.9.9");
  });

  it("does NOT reload when the cache file is unchanged (no needless re-reads)", async () => {
    const cacheDir = tempCacheDir("noreload");
    const client = makeClient(cacheDir);

    await client.getAll();
    const firstRef = client._data;
    await client.getAll();
    expect(client._data).toBe(firstRef); // same snapshot object → no reload happened
  });
});
