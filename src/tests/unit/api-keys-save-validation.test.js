import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

/*
 * A2 settings:api#140 — regression test (class, not instance).
 *
 * ROOT CAUSE under test: the Settings-tab save path (addApiKey in
 * api-keys-mgmt.js) never consulted the existing validator, so any string
 * (e.g. "corr=sk-invalid") was persisted as an API key. The onboarding
 * wizard had a gate; this save entry did not.
 *
 * This test must FAIL on parent and PASS after the fix.
 * It loads the real renderer script in a VM sandbox with stubbed DOM —
 * no file is hand-mocked beyond the environment.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
// [2026-12-13 #5111] re-anchored: api-keys-mgmt.js touched by the save/dedupe fix — geometry + validator seams re-verified green against the new bytes; assertions unchanged.
const src = readFileSync(path.join(here, "../../renderer/js/api-keys-mgmt.js"), "utf8");

function el(id, value = "") {
  return { id, value, checked: false, style: {}, options: [] };
}

function makeSandbox({ key, provider, validateImpl }) {
  const toasts = [];
  const savedPayloads = [];
  const validateCalls = [];
  const elements = {
    "new-api-key": el("new-api-key", key),
    "new-key-provider": el("new-key-provider", provider),
    "new-key-model": el("new-key-model", ""),
  };
  const sandbox = {
    console: { warn: () => {}, error: () => {} },
    showToast: (msg, type) => toasts.push({ msg, type }),
    updateModelDropdown: () => {},
    resetSmartRouteForm: () => {},
    renderApiKeys: () => {},
    updateApiStatus: () => {},
    updateRoutingDropdowns: () => {},
    document: {
      getElementById: (id) => (id in elements ? elements[id] : null),
      querySelector: () => null,
    },
    editingApiKeyIndex: -1,
    apiKeys: [],
    setTimeout: () => 0,
    clearTimeout: () => {},
    __esc: (s) => String(s),
  };
  sandbox.window = {
    YOY: {
      saveApiKeys: async (arr) => {
        savedPayloads.push(arr);
        return { success: true };
      },
      validateApiKey:
        validateImpl ||
        (async (args) => {
          validateCalls.push(args);
          return { valid: true };
        }),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "api-keys-mgmt.js" });
  return { sandbox, toasts, savedPayloads, validateCalls };
}

describe("Settings API-key save gate (A2 settings:api#140)", () => {
  it("refuses to persist a key the validator rejects, and shows a visible error", async () => {
    const box = makeSandbox({
      key: "corr=sk-invalid",
      provider: "deepseek",
      validateImpl: async () => ({ valid: false, error: "Incorrect API key" }),
    });
    await box.sandbox.addApiKey();
    expect(box.savedPayloads).toHaveLength(0); // persist refused
    expect(box.sandbox.apiKeys).toHaveLength(0); // in-memory list untouched too
    expect(box.toasts.some((t) => t.type === "error" && /Incorrect API key/.test(t.msg))).toBe(true); // user sees WHY
  });

  it("saves normally when the validator approves the key", async () => {
    const box = makeSandbox({
      key: "sk-good-key-123456",
      provider: "deepseek",
      validateImpl: async () => ({ valid: true }),
    });
    await box.sandbox.addApiKey();
    expect(box.savedPayloads).toHaveLength(1);
    expect(box.sandbox.apiKeys).toHaveLength(1);
    expect(box.sandbox.apiKeys[0].key).toBe("sk-good-key-123456");
  });

  it("does not trap the user when the probe itself throws (warn class passes)", async () => {
    const box = makeSandbox({
      key: "sk-network-down-999",
      provider: "deepseek",
      validateImpl: async () => {
        throw new Error("net::ERR_CONNECTION_REFUSED");
      },
    });
    await box.sandbox.addApiKey();
    expect(box.savedPayloads).toHaveLength(1); // broken probe must not lock the save
  });

  it("skips probing for local providers (no key material) and saves", async () => {
    const box = makeSandbox({
      key: "",
      provider: "ollama",
    });
    await box.sandbox.addApiKey();
    expect(box.validateCalls).toHaveLength(0); // nothing probed
    expect(box.savedPayloads).toHaveLength(1);
  });
});
