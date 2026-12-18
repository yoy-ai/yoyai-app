// apikeys-save-refuses-invalid.test.js — the red-first test #4368 never had.
//
// WHY (Charles, 2026-11-22 21:50). #4368 wired the Settings save path to the validator so that a key the validator rejects
// is not persisted. The fix is right; the audit's objection is also right: nothing proved it. chat:regenerate was exactly
// this shape earlier tonight (root cause, no named test) and the scan silently regressed once already.
//
// This test loads the real renderer script in a sandbox and drives addApiKey() with a validator that says "invalid".
// It asserts the two facts that matter to a user:
//   1. saveApiKeys() is NEVER called — the bad key does not reach the store
//   2. an error toast is shown — the user is told why
// On parent dac5b0d95^ (the save path before #4368) fact 1 fails, because nothing consulted the validator.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import path from "node:path";

const require = createRequire(import.meta.url);
const SRC = path.resolve(__dirname, "../../renderer/js/api-keys-mgmt.js");

function fakeElement(value = "", extra = {}) {
  return {
    value,
    checked: false,
    textContent: "",
    innerHTML: "",
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    addEventListener() {},
    appendChild() {},
    insertBefore() {},
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    ...extra,
  };
}

function runAddApiKey({ verdict, provideModelDropdown = true }) {
  const toasts = [];
  const saved = [];
  const elements = {
    "new-api-key": fakeElement("sk-definitely-not-a-real-key"),
    "new-key-provider": fakeElement("openai"),
    "new-key-model": fakeElement("gpt-4o-mini"),
    "smart-route-toggle": fakeElement(),
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    document: {
      getElementById: (id) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => fakeElement(),
      body: fakeElement(),
      addEventListener() {},
    },
    window: {
      YOY: {
        validateApiKey: async () => verdict,
        saveApiKeys: async (keys) => {
          saved.push(keys);
        },
        saveRouting: async () => ({}),
        invoke: async () => ({}),
      },
    },
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    _fetchConfig: async () => ({ apiKeys: [] }),
    // Functions other renderer scripts supply in the real page. addApiKey refreshes
    // the UI through them after a successful save, so the sandbox must have them or it
    // would fail for reasons unrelated to the bug under test.
    renderApiKeys: () => {},
    updateApiStatus: () => {},
    updateRoutingDropdowns: () => {},
    __out: {},
  };
  if (provideModelDropdown) sandbox.updateModelDropdown = () => {};
  sandbox.globalThis = sandbox;

  const code = readFileSync(SRC, "utf8");
  // api-keys.js declares `let editingApiKeyIndex = -1` and is loaded before this file in the real page.
  // The sandbox has to reproduce that load order, or addApiKey() throws on a variable the app always has.
  vm.runInNewContext(
    `let editingApiKeyIndex = -1; let apiKeys = [];\n${code}\n;__out.addApiKey = addApiKey;`,
    sandbox,
    { filename: SRC },
  );
  return { run: sandbox.__out.addApiKey, toasts, saved };
}

describe("Settings — saving an API key the validator rejects", () => {
  it("does not persist the key and tells the user", async () => {
    const { run, toasts, saved } = runAddApiKey({
      verdict: { valid: false, error: "Invalid API key" },
    });

    await run();

    expect(saved).toHaveLength(0); // nothing reached the store
    expect(toasts.some((t) => t.kind === "error")).toBe(true); // the user was told
  });

  it("still saves a key the validator accepts", async () => {
    const { run, saved } = runAddApiKey({ verdict: { valid: true } });
    await run();
    expect(saved.length).toBeGreaterThan(0);
  });

  it("a missing updateModelDropdown must not report a successful save as an error", async () => {
    // RED-FIRST (A2 settings:api). api-keys-models.js owns updateModelDropdown and
    // loads AFTER api-keys-mgmt.js. On the pre-fix code a bare call threw a
    // ReferenceError *after* saveApiKeys() had already persisted the key, landing in
    // the catch and showing "Error adding API key" — a false failure that made the
    // user retry and create a duplicate. With the module absent the save must still
    // succeed and must still report success.
    const { run, toasts, saved } = runAddApiKey({
      verdict: { valid: true },
      provideModelDropdown: false,
    });
    await run();
    expect(saved.length).toBeGreaterThan(0); // the key DID persist
    expect(toasts.some((t) => t.kind === "error")).toBe(false); // no false failure
    expect(toasts.some((t) => t.kind === "success")).toBe(true); // user told it worked
  });

  it("degrades honestly when the probe is unreachable — warns, then saves", async () => {
    // A broken probe must not lock out a valid key; but it must not be silent either.
    const { run, toasts, saved } = runAddApiKey({ verdict: null });
    await run();
    expect(saved.length).toBeGreaterThan(0);
    expect(toasts.some((t) => t.kind === "warning")).toBe(true);
  });
});
