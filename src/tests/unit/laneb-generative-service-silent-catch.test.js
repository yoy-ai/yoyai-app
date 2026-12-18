/**
 * [LaneB 2026-11-09 batch 15] Pin tests — generative-service init silent catches.
 *
 * Drives the REAL singleton through init() with failing layers injected at the
 * module-require seam (CJS require.cache swap — batch-14 convention, no vi.mock).
 * Asserts:
 *   1. :64 primary config unreadable -> counter + warn-once, init still
 *      proceeds to cheapest fallback (fail-open UNCHANGED)
 *   2. :89 economy-model selection throws -> counter + warn-once, falls
 *      through to cheapest provider (fail-open UNCHANGED)
 *   3. :109 provider-map endpoint resolve throws -> counter + warn-once,
 *      hard guard below rejects null baseUrl as before (fail-open UNCHANGED)
 *   4. Zero visibility tax: healthy init -> no counters, no warns
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const servicePath = path.resolve(__dirname, "../../runtime/sdk/generative-service.js");
const require = Module.createRequire(import.meta.url);

function freshService() {
  // Fresh module instance so singleton counters reset per test.
  delete require.cache[require.resolve(servicePath)];
  return require(servicePath);
}

function stubModule(spec, exportsObj) {
  const resolved = require.resolve(spec);
  const prev = require.cache[resolved];
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsObj };
  return () => {
    if (prev) require.cache[resolved] = prev;
    else delete require.cache[resolved];
  };
}

// Single owner for the fake userData scaffolding (temp dir + config.json +
// electron stub + cleanup) that each of the four cases used to copy verbatim.
function fakeUserData(restores, configText) {
  const fsMod = require("node:fs");
  const dir = fsMod.mkdtempSync(path.join(require("node:os").tmpdir(), "laneb-g12-"));
  if (configText !== undefined) fsMod.writeFileSync(path.join(dir, "config.json"), configText);
  restores.push(() => {
    try {
      fsMod.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* tmp reap is best-effort */
    }
  });
  restores.push(stubModule("electron", { app: { getPath: () => dir } }));
  return dir;
}

describe("LaneB batch15 generative-service init silent catches", () => {
  let restores = [];
  beforeEach(() => {
    restores = [];
  });
  afterEach(() => {
    restores.forEach((r) => r());
    restores = [];
  });

  it("T1: primary config unreadable -> counter + warn-once, cheapest fallback still adopted", () => {
    const svc = freshService();
    // Electron app must resolve (path-string module export makes .app falsy
    // otherwise — the try block never reaches the fs read in vitest).
    const fsMod = require("node:fs");
    fakeUserData(restores, "{}"); // existsSync true
    // Stub fs.readFileSync to throw only for config.json reads (site :64).
    const origRead = fsMod.readFileSync;
    fsMod.readFileSync = (p, ...rest) => {
      if (String(p).endsWith("config.json")) throw new Error("EACCES: config locked");
      return origRead.call(fsMod, p, ...rest);
    };
    restores.push(() => {
      fsMod.readFileSync = origRead;
    });
    // Router offers a cheapest LLM so init succeeds past the failure.
    restores.push(
      stubModule(path.resolve(__dirname, "../../memory/internal-provider-router.js"), {
        getCheapestLLM: () => ({
          providerId: "groq",
          apiKey: "gsk_test",
          endpoint: "https://api.groq.com",
          model: "llama-3.1-8b",
        }),
      }),
    );

    const ok = svc.init(null);
    const snap = svc.__getLaneBInitIssuesForTest();
    expect(snap.counters.primaryConfigFailed).toBe(1);
    expect(snap.warned.primaryConfigFailed).toBe(true);
    // Fail-open pin: init STILL became ready via cheapest fallback.
    expect(ok).toBe(true);
    expect(svc.isReady).toBe(true);
  });

  it("T2: economy select throws -> counter + warn-once, cheapest fallback adopted", () => {
    const svc = freshService();
    // Electron app present with a userData dir + config.json containing a primary key.
    fakeUserData(restores, JSON.stringify({ apiKeys: [{ key: "sk_primary", provider: "openai" }] }));
    // providers.selectInternalModel throws -> site :89.
    restores.push(
      stubModule(path.resolve(__dirname, "../../runtime/sdk/providers.js"), {
        selectInternalModel: () => {
          throw new Error("provider table corrupt");
        },
      }),
    );
    restores.push(
      stubModule(path.resolve(__dirname, "../../memory/internal-provider-router.js"), {
        getCheapestLLM: () => ({
          providerId: "deepseek",
          apiKey: "sk_ds",
          endpoint: "https://api.deepseek.com",
          model: "deepseek-chat",
        }),
      }),
    );

    const ok = svc.init(null);
    const snap = svc.__getLaneBInitIssuesForTest();
    expect(snap.counters.economySelectFailed).toBe(1);
    expect(snap.warned.economySelectFailed).toBe(true);
    expect(snap.counters.primaryConfigFailed).toBe(0); // config read itself succeeded
    // Fail-open pin: cheapest fallback adopted, service ready.
    expect(ok).toBe(true);
    expect(svc._provider).toBe("deepseek");
  });

  it("T3: endpoint resolve throws -> counter + warn-once, hard guard rejects null baseUrl as before", () => {
    const svc = freshService();
    fakeUserData(restores, JSON.stringify({ apiKeys: [{ key: "sk_primary", provider: "custom" }] }));
    // Economy select returns an llm WITHOUT endpoint -> triggers :109 resolve.
    restores.push(
      stubModule(path.resolve(__dirname, "../../runtime/sdk/providers.js"), {
        selectInternalModel: () => ({ model: "custom-economy", label: "Economy" }),
      }),
    );
    // Router: provider map access throws (LLM_PROVIDERS getter blows up) -> site :109.
    restores.push(
      stubModule(path.resolve(__dirname, "../../memory/internal-provider-router.js"), {
        get LLM_PROVIDERS() {
          throw new Error("router map unavailable");
        },
        getCheapestLLM: () => ({
          providerId: "mistral",
          apiKey: "sk_mi",
          endpoint: "https://api.mistral.ai",
          model: "mistral-small",
        }),
      }),
    );

    const ok = svc.init(null);
    const snap = svc.__getLaneBInitIssuesForTest();
    expect(snap.counters.endpointResolveFailed).toBe(1);
    expect(snap.warned.endpointResolveFailed).toBe(true);
    // Fail-open pin: init still reports ready — the null-baseUrl hard guard
    // lives at CALL time (_chatCompletionOnce), so init semantics are
    // identical pre/post fix. baseUrl stays null and calls no-op there.
    expect(ok).toBe(true);
    expect(svc.isReady).toBe(true);
    expect(svc._baseUrl).toBeFalsy();
  });

  it("T4: zero visibility tax — healthy init produces no counters, no warns", () => {
    const svc = freshService();
    fakeUserData(restores, JSON.stringify({ apiKeys: [{ key: "sk_primary", provider: "openai" }] }));
    restores.push(
      stubModule(path.resolve(__dirname, "../../runtime/sdk/providers.js"), {
        selectInternalModel: () => ({ model: "gpt-4o-mini", label: "Economy" }),
      }),
    );

    const ok = svc.init(null);
    const snap = svc.__getLaneBInitIssuesForTest();
    expect(ok).toBe(true);
    expect(svc.isReady).toBe(true);
    expect(snap.counters.primaryConfigFailed).toBe(0);
    expect(snap.counters.economySelectFailed).toBe(0);
    expect(snap.counters.endpointResolveFailed).toBe(0);
    expect(Object.keys(snap.warned).length).toBe(3);
    expect(Object.values(snap.warned).every(Boolean)).toBe(false);
  });
});
