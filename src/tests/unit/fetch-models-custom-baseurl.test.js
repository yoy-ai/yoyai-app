/**
 * fetch-models-custom-baseurl — pins the authority order for model discovery (launch-backlog row 59).
 *
 * DEFECT IT PINS (reproduced 2026-11-21 04:03 on a live instance via launch-smoke.js):
 *   registry.models FAIL with the raw string {"success":false,"error":"Unsupported provider: custom"}
 * A user who had configured a custom OpenAI-compatible endpoint — baseURL plus key in Settings — could not list a
 * single model, and was told their provider did not exist. The dropdown stayed empty with no explanation.
 *
 * ROOT CAUSE: the discovery endpoint table is derived from the static COMPAT_PROVIDERS registry, and the lookup used
 * that table as the DEFINITION of which providers exist. An explicit baseURL from the caller was ignored entirely, so
 * a provider id outside the registry had nowhere to go. An explicit baseURL is authoritative by definition — the
 * registry is a convenience for the ids we ship, not a gate on the ones the user configures.
 *
 * RED-BEFORE: before the fix, a custom provider with a baseURL produced the "Unsupported provider" envelope above.
 * The tests below therefore assert the resolver returns a usable URL for the user's endpoint, and that the only case
 * that may return null is a provider we do not know AND no baseURL — i.e. the error path still exists, it just stops
 * swallowing configured endpoints.
 */
import { describe, it, expect } from "vitest";
import path from "path";

const SRC = path.resolve(__dirname, "../../");
const register = require(path.join(SRC, "ipc/model-handlers.js"));
const resolveEndpoint = register._modelsEndpointFor;

describe("fetch-models endpoint resolution (row 59)", () => {
  const registry = { openai: "https://api.openai.com/v1/models" };

  it("uses the user's baseURL for a custom provider that ends in /v1", () => {
    expect(resolveEndpoint("custom", "http://127.0.0.1:11434/v1", registry)).toBe("http://127.0.0.1:11434/v1/models");
  });

  it("appends /v1/models when the baseURL has no version segment", () => {
    expect(resolveEndpoint("custom", "https://example.test/openai", registry)).toBe(
      "https://example.test/openai/v1/models",
    );
  });

  it("tolerates a trailing slash on the baseURL", () => {
    expect(resolveEndpoint("custom", "https://example.test/v1/", registry)).toBe("https://example.test/v1/models");
  });

  it("still resolves a registry provider when no baseURL is given", () => {
    expect(resolveEndpoint("openai", undefined, registry)).toBe("https://api.openai.com/v1/models");
  });

  it("returns null only when the provider is unknown AND no baseURL was supplied", () => {
    expect(resolveEndpoint("totally-unknown", "", registry)).toBeNull();
  });

  it("ignores a malformed baseURL rather than building a nonsense URL", () => {
    // 'not-a-url' is not http(s), so it must fall through to the registry path (null here) instead of being prefixed
    expect(resolveEndpoint("custom", "not-a-url", registry)).toBeNull();
  });
});
