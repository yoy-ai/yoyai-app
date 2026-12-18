/**
 * Regression: get-resolved-integration-capabilities ghost-fallback fix (2026-11-08)
 * Before fix: both fallback layers called members that never existed
 *   (../integrations.getResolvedCapabilities, registry/catalog.getAll) — the
 *   typeof guards silently skipped both, so the channel ALWAYS returned [].
 * After fix: wired to the live IntegrationManager via the getIntegrationManager
 *   dep — same pattern as the sibling "integration-list" handler.
 * Style note: follows house pattern (see personality-security-save-immediate.test.js)
 * — globals for describe/test/expect, plain closures instead of vi.fn().
 */
"use strict";
const path = require("path");
const root = path.join(__dirname, "..", "..", "..");

function makeHarness(manager) {
  const registered = {};
  const fakeIpc = {
    handle: (name, fn) => {
      registered[name] = fn;
    },
  };
  const handlers = require(path.join(root, "src/ipc/integration-mcp-handlers.js"));
  handlers.register(fakeIpc, {
    getIntegrationManager: () => manager,
    getMcpManager: () => null,
    loadConfig: () => ({}),
    saveConfig: () => {},
    getToolExecutor: () => null,
  });
  return registered["get-resolved-integration-capabilities"];
}

describe("integration-mcp-handlers: get-resolved-integration-capabilities (ghost-fallback fix)", () => {
  test("ghost proof: module surfaces the old code probed never had those members", () => {
    const idx = require(path.join(root, "src/integrations/index.js"));
    const catalog = require(path.join(root, "src/integrations/registry/catalog.js"));
    expect(typeof idx.getResolvedCapabilities).toBe("undefined");
    expect(typeof catalog.getAll).toBe("undefined");
  });

  test("calls manager.getResolvedCapabilities when manager is live", async () => {
    const caps = [{ id: "gmail", name: "Gmail" }];
    let calls = 0;
    const manager = {
      getResolvedCapabilities: async () => {
        calls++;
        return caps;
      },
    };
    const fn = makeHarness(manager);
    const out = await fn();
    expect(calls).toBe(1);
    expect(out).toBe(caps);
  });

  test("returns [] when manager not initialised (same observable behaviour as before)", async () => {
    const fn = makeHarness(null);
    await expect(fn()).resolves.toEqual([]);
  });

  test("returns [] when manager lacks the method (defensive, never throws)", async () => {
    const fn = makeHarness({});
    await expect(fn()).resolves.toEqual([]);
  });

  test("a throwing manager does not crash the channel — catch still returns []", async () => {
    const manager = {
      getResolvedCapabilities: async () => {
        throw new Error("boom");
      },
    };
    const fn = makeHarness(manager);
    await expect(fn()).resolves.toEqual([]);
  });
});
