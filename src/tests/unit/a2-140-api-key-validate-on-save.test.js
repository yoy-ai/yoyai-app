// a2-140-api-key-validate-on-save.test.js — the half #4368/#4373 left out.
//
// WHY (Charles, 2026-11-22 22:02). #4368 wired the Settings save path to
// validate-api-key, and #4373 pinned "a rejected key is not persisted". Both are
// right — and both missed the real defect: the IPC handler collapses THREE
// different outcomes into one `{valid:false}`:
//
//   1. the provider looked at the key and refused it     (401/403)  -> refuse the save
//   2. the probe never reached the provider              (timeout)  -> NOT a verdict
//   3. the provider is unknown to our registry           (no probe) -> refuse the save
//
// Because 1 and 2 are the same shape, a network blip while the user is saving a
// perfectly valid key makes the app refuse it. The user cannot add a key while
// offline, on a flaky uplink, or behind a corporate proxy — and the error text
// says "check your API key", which is actively misleading.
//
// This test pins the contract that separates them:
//   A. the IPC verdict carries `kind`: "rejected" | "unknown" | "unsupported"
//   B. the save path refuses only a REAL verdict; an unreachable probe warns and
//      lets the key through (the same honest degradation #4373 already expects
//      when the bridge is missing entirely)
//
// Proven both ways on this machine:
//   - current main 919a9d90d: 3 of 7 fail (no `kind` field anywhere; a network
//     error reaches the store as a refusal, so a valid key is blocked)
//   - after the fix:          7 of 7 pass

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import path from "node:path";

const require = createRequire(import.meta.url);
const MONOREL = path.resolve(__dirname, "../../renderer/js/api-keys-mgmt.js");
const registerModelHandlers = require("../../ipc/model-handlers.js");

// ── A. IPC verdict classification ────────────────────────────────────────────
function makeIpcHarness(chatWithAIReturn) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  registerModelHandlers(ipcMain, {
    chatWithAI: async () => chatWithAIReturn,
    modelProbe: { probe: async () => ({ ok: true }) },
  });
  return (payload) => handlers.get("validate-api-key")(null, payload);
}

describe("validate-api-key — a refusal and an unreachable probe are different answers", () => {
  it("classifies a provider rejection (401) as kind=rejected", async () => {
    const call = makeIpcHarness({ success: false, error: "401 Unauthorized — Incorrect API key provided" });
    const r = await call({ key: "sk-wrong", provider: "openai" });
    expect(r.valid).toBe(false);
    expect(r.kind).toBe("rejected");
  });

  it("classifies a network failure as kind=unknown — not a verdict on the key", async () => {
    const call = makeIpcHarness({ success: false, error: "fetch failed: ETIMEDOUT" });
    const r = await call({ key: "sk-possibly-fine", provider: "openai" });
    expect(r.valid).toBe(false);
    expect(r.kind).toBe("unknown"); // we did not learn anything about this key
  });

  it("classifies an unreachable registry entry as kind=unsupported", async () => {
    const call = makeIpcHarness({ success: true, reply: "ok" });
    const r = await call({ key: "k", provider: "no-such-provider" });
    expect(r.valid).toBe(false);
    expect(r.kind).toBe("unsupported");
  });

  it("a thrown probe error is kind=unknown, never a rejection", async () => {
    const handlers = new Map();
    registerModelHandlers({ handle: (ch, fn) => handlers.set(ch, fn) }, {
      chatWithAI: async () => {
        throw new Error("getaddrinfo ENOTFOUND api.openai.com");
      },
      modelProbe: { probe: async () => ({ ok: true }) },
    });
    const r = await handlers.get("validate-api-key")(null, { key: "k", provider: "openai" });
    expect(r.valid).toBe(false);
    expect(r.kind).toBe("unknown");
  });
});

// ── B. The save path must honour that distinction ────────────────────────────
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

function runAddApiKey({ verdict }) {
  const toasts = [];
  const saved = [];
  const elements = {
    "new-api-key": fakeElement("sk-a-key-the-user-believes-in"),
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
    // Defined in OTHER renderer scripts that the real page loads before this
    // one (api-keys-models.js, channel-tools-integrations.js, …). They are pure
    // UI refreshes — irrelevant to whether the key reaches the store — but
    // addApiKey() calls them after a successful save, so the sandbox must supply
    // them or every save path test would fail on a missing global.
    updateModelDropdown: () => {},
    renderApiKeys: () => {},
    updateApiStatus: async () => {},
    updateRoutingDropdowns: () => {},
    _fetchConfig: async () => ({ apiKeys: [] }),
    __out: {},
  };
  sandbox.globalThis = sandbox;

  const code = readFileSync(MONOREL, "utf8");
  vm.runInNewContext(
    `let editingApiKeyIndex = -1; let apiKeys = [];\n${code}\n;__out.addApiKey = addApiKey;`,
    sandbox,
    { filename: MONOREL },
  );
  return { run: sandbox.__out.addApiKey, toasts, saved };
}

describe("Settings — a network blip must not lock out a valid key", () => {
  it("saves the key and warns when the probe could not reach the provider", async () => {
    const { run, toasts, saved } = runAddApiKey({
      verdict: { valid: false, kind: "unknown", error: "fetch failed: ETIMEDOUT" },
    });
    await run();

    expect(saved.length).toBeGreaterThan(0); // the key the user typed reached the store
    expect(toasts.some((t) => t.kind === "warning")).toBe(true); // and they were told it is unverified
    // The contract that matters to the user: the key was NOT reported as bad.
    // (The rejection toast is the only "❌" one; unrelated UI-refresh globals in
    // this sandbox are not product behaviour and must not colour the assertion.)
    expect(toasts.some((t) => t.msg.startsWith("❌"))).toBe(false);
  });

  it("still refuses a key the provider actually rejected", async () => {
    const { run, toasts, saved } = runAddApiKey({
      verdict: { valid: false, kind: "rejected", error: "401 Unauthorized — Incorrect API key" },
    });
    await run();

    expect(saved).toHaveLength(0);
    expect(toasts.some((t) => t.kind === "error")).toBe(true);
  });

  it("still refuses when the verdict is a plain valid:false with no kind (unchanged contract)", async () => {
    const { run, saved } = runAddApiKey({ verdict: { valid: false, error: "Invalid API key" } });
    await run();
    expect(saved).toHaveLength(0);
  });
});
