import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

/*
 * A2 settings:api#140 — the unreachable-verdict branch (Charles, 22:02).
 *
 * "rejected" and "unreachable" are DIFFERENT answers. David's gate test
 * (api-keys-save-validation.test.js) covers probe-throws (warn+save) and a
 * definitive {valid:false} rejection (refuse). This test pins the third
 * branch: the probe RAN and answered {valid:false, kind:"unknown"} — an
 * unreachable endpoint (offline / timeout), NOT a bad key. The gate must
 * warn and STILL PERSIST; a refusal here locks a valid key out of the app
 * whenever the machine is offline.
 *
 * Regression it guards: someone later "simplifies" the refusal condition to
 * `_verdict.valid === false` and silently bricks offline key entry.
 *
 * This test FAILS on dac5b0d95^ (no gate at all: key saves but no warning)
 * and PASSES on main. Measured red-first before landing.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
// [2026-12-13 #5111] re-anchored: api-keys-mgmt.js touched by the save/dedupe fix — geometry + validator seams re-verified green against the new bytes; assertions unchanged.
const src = readFileSync(path.join(here, "../../renderer/js/api-keys-mgmt.js"), "utf8");

function el(id, value = "") {
  return { id, value, checked: false, style: {}, options: [] };
}

function makeSandbox({ key, provider, verdict }) {
  const toasts = [];
  const savedPayloads = [];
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
      validateApiKey: async () => verdict,
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(src + "\nthis.addApiKey = addApiKey;", sandbox);
  return { sandbox, toasts, savedPayloads };
}

describe("A2 #140 — unreachable probe verdict warns and persists (kind unknown)", () => {
  it("a {valid:false, kind:'unknown'} verdict NEVER refuses: key is saved + warning toast fires", async () => {
    const { sandbox, toasts, savedPayloads } = makeSandbox({
      key: "sk-live-offline-but-valid",
      provider: "openai",
      verdict: { valid: false, kind: "unknown", error: "probe unreachable (offline)" },
    });
    await sandbox.addApiKey();

    // 1. The key MUST persist — unreachable probe must not lock the user out.
    expect(savedPayloads.length, "saveApiKeys must be called exactly once").toBe(1);
    expect(savedPayloads[0].some((k) => k.key === "sk-live-offline-but-valid")).toBe(true);

    // 2. And it must not be a silent pass — a warning toast is required.
    const warns = toasts.filter((t) => t.type === "warning");
    expect(warns.length, "expected a warning-class toast").toBeGreaterThanOrEqual(1);
    expect(warns.some((t) => /saved anyway/i.test(t.msg))).toBe(true);

    // 3. No error-class toast — unreachable is not a rejection.
    expect(toasts.filter((t) => t.type === "error").length, "unreachable must never surface as an error").toBe(0);
  });

  it("a DEFINITIVE rejection ({valid:false, kind:'real'}) still refuses — the branches stay separate", async () => {
    const { sandbox, toasts, savedPayloads } = makeSandbox({
      key: "corr=sk-invalid",
      provider: "openai",
      verdict: { valid: false, kind: "real", error: "Invalid API key" },
    });
    await sandbox.addApiKey();

    expect(savedPayloads.length, "definitive rejection must refuse to persist").toBe(0);
    expect(sandbox.apiKeys.length, "nothing pushed to apiKeys").toBe(0);
    expect(toasts.some((t) => t.type === "error")).toBe(true);
  });
});
