/**
 * Settings → API tab: one save can never produce a second copy of the same key.
 *
 * Reported by Boss 2026-12-12 22:40: "I edit the key, save, it saves again, and the same key is added once more at
 * the bottom — every time I change it, it repeats."
 *
 * Three ways that happened in addApiKey (api-keys-mgmt.js), each pinned here:
 *   1. a key that is already in the list was simply pushed again (no duplicate check on the add path; the
 *      onboarding wizard has replaced-by-provider since 2026-11, the Settings tab never did)
 *   2. "edit" (editingApiKeyIndex) was read AFTER the validation await — a save that finished during that await
 *      reset it to -1, so the edit turned into an add
 *   3. two saves in flight at once (a second click while the first is still validating)
 * Plus one contract the file already documents elsewhere (W63): a save the main process refuses must not stay
 * on screen.
 *
 * Runs the REAL api-keys-mgmt.js in a vm context (same harness as api-keys-save-validation.test.js).
 *
 * RED on the parent (879970d33): cases 1, 2, 3 and the rollback case.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, "../../renderer/js/api-keys-mgmt.js"), "utf8");

function el(id, value = "") {
  return { id, value, checked: false, style: {}, options: [] };
}

function makeSandbox({ key = "", provider = "", model = "", validateImpl, saveImpl, apiKeys = [], editing = -1 }) {
  const toasts = [];
  const savedPayloads = [];
  const elements = {
    "new-api-key": el("new-api-key", key),
    "new-key-provider": el("new-key-provider", provider),
    "new-key-model": el("new-key-model", model),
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
    editingApiKeyIndex: editing,
    apiKeys,
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  sandbox.window = {
    YOY: {
      saveApiKeys:
        saveImpl ||
        (async (arr) => {
          savedPayloads.push(arr);
          return { success: true };
        }),
      validateApiKey: validateImpl || (async () => ({ valid: true })),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "api-keys-mgmt.js" });
  return { sandbox, toasts, savedPayloads };
}

const K1 = "sk-first-key-0000000000";
const K2 = "sk-second-key-0000000000";

describe("Settings API-key save — never a second copy of the same key", () => {
  it("1. saving a key that is already in the list updates that entry in place (position kept), no copy at the bottom", async () => {
    const box = makeSandbox({
      key: K1,
      provider: "deepseek",
      model: "deepseek-flash",
      apiKeys: [
        { provider: "deepseek", key: K1, model: "deepseek-v4-pro" },
        { provider: "openai", key: K2, model: "gpt-4o" },
      ],
    });
    await box.sandbox.addApiKey();

    expect(box.sandbox.apiKeys).toHaveLength(2);
    expect(box.sandbox.apiKeys[0]).toMatchObject({ provider: "deepseek", key: K1, model: "deepseek-flash" }); // updated, still #1
    expect(box.sandbox.apiKeys[1]).toMatchObject({ provider: "openai", key: K2 });
    expect(box.toasts.some((t) => /already saved/.test(t.msg) && t.type === "success")).toBe(true);
  });

  it("1b. re-saving the same key keeps the entry's model and label when the form has none selected", async () => {
    const box = makeSandbox({
      key: K1,
      provider: "deepseek",
      model: "",
      apiKeys: [{ provider: "deepseek", key: K1, model: "deepseek-flash", label: "work key" }],
    });
    await box.sandbox.addApiKey();

    expect(box.sandbox.apiKeys).toHaveLength(1);
    expect(box.sandbox.apiKeys[0]).toMatchObject({ key: K1, model: "deepseek-flash", label: "work key" });
  });

  it("2. the edit target is captured BEFORE the validation await: a concurrent reset cannot turn the edit into an add", async () => {
    let box;
    box = makeSandbox({
      key: K2,
      provider: "deepseek",
      apiKeys: [{ provider: "deepseek", key: K1, model: "deepseek-flash" }],
      editing: 0,
      validateImpl: async () => {
        box.sandbox.editingApiKeyIndex = -1; // another save finished while this one was awaiting the probe
        return { valid: true };
      },
    });
    await box.sandbox.addApiKey();

    expect(box.sandbox.apiKeys).toHaveLength(1);
    expect(box.sandbox.apiKeys[0]).toMatchObject({ provider: "deepseek", key: K2 }); // replaced, not appended
  });

  it("3. two saves in flight at once (double click) persist once and add one entry", async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    let probes = 0;
    const box = makeSandbox({
      key: K1,
      provider: "deepseek",
      apiKeys: [],
      validateImpl: async () => {
        probes++;
        await gate;
        return { valid: true };
      },
    });
    const first = box.sandbox.addApiKey();
    const second = box.sandbox.addApiKey(); // the second click, while the first is still validating
    release();
    await Promise.all([first, second]);

    expect(probes).toBe(1); // the second call never got as far as a network probe
    expect(box.savedPayloads).toHaveLength(1);
    expect(box.sandbox.apiKeys).toHaveLength(1);
  });

  it("4. the flag is released after a refused save, so the next click works (no stuck button)", async () => {
    let ok = false;
    const box = makeSandbox({
      key: K1,
      provider: "deepseek",
      apiKeys: [],
      saveImpl: async () => (ok ? { success: true } : { success: false, error: "disk full" }),
    });
    await box.sandbox.addApiKey();
    expect(box.sandbox.apiKeys).toHaveLength(0); // rolled back
    expect(box.toasts.some((t) => /disk full/.test(t.msg))).toBe(true);

    ok = true;
    await box.sandbox.addApiKey();
    expect(box.sandbox.apiKeys).toHaveLength(1);
  });

  it("5. a save the main process refuses puts the list back exactly as it was", async () => {
    const original = { provider: "deepseek", key: K1, model: "deepseek-flash" };
    const box = makeSandbox({
      key: K2,
      provider: "deepseek",
      apiKeys: [original],
      editing: 0,
      saveImpl: async () => ({ success: false, error: "read-only" }),
    });
    await box.sandbox.addApiKey();
    expect(box.sandbox.apiKeys).toEqual([original]);
  });

  describe("GUARD RAILS — legitimate saves are untouched", () => {
    it("G1. a second key for the same provider is a real fallback and is added", async () => {
      const box = makeSandbox({
        key: K2,
        provider: "deepseek",
        apiKeys: [{ provider: "deepseek", key: K1, model: "deepseek-flash" }],
      });
      await box.sandbox.addApiKey();
      expect(box.sandbox.apiKeys).toHaveLength(2);
      expect(box.sandbox.apiKeys[1]).toMatchObject({ provider: "deepseek", key: K2 });
      expect(box.toasts.some((t) => t.msg === "API key added!")).toBe(true);
    });

    it("G2. the same key string under a different provider is a different entry", async () => {
      const box = makeSandbox({
        key: K1,
        provider: "deepseek-cn",
        apiKeys: [{ provider: "deepseek", key: K1, model: "deepseek-flash" }],
      });
      await box.sandbox.addApiKey();
      expect(box.sandbox.apiKeys).toHaveLength(2);
    });

    it("G3. a plain edit still replaces in place and reports 'API key updated!'", async () => {
      const box = makeSandbox({
        key: K2,
        provider: "deepseek",
        apiKeys: [{ provider: "deepseek", key: K1, model: "deepseek-flash" }],
        editing: 0,
      });
      await box.sandbox.addApiKey();
      expect(box.sandbox.apiKeys).toHaveLength(1);
      expect(box.sandbox.apiKeys[0]).toMatchObject({ key: K2 });
      expect(box.toasts.some((t) => t.msg === "API key updated!")).toBe(true);
      expect(box.sandbox.editingApiKeyIndex).toBe(-1);
    });
  });
});
