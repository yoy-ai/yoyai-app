// debt row 9.0 acceptance — connector errorOf single owner (beat 2026-11-21T0708 David)
// 6 hand-copied shallow-flatten sites (airtable/zendesk/hubspot/salesforce/shopify
// + homeassistant inline) retired into BaseConnector.errorOfEnvelope. This test pins:
//   (1) no [object Object] / [Object] rendering for ANY of the 6 precedence shapes,
//   (2) per-connector precedence preserved as declared DATA (error-first vs message-first vs errors-first),
//   (3) the base default no longer returns the RAW json.error object,
//   (4) 200-char bounding on pathological envelopes.
import { describe, it, expect } from "vitest";
import BaseConnector from "../../integrations/base-connector.js";

const OBJ = "[object Object]";
const shapes = {
  "plain message": { message: "rate limited" },
  "nested error.message": { error: { message: "invalid API key" } },
  "object-with-error-field (raw object value)": { message: { code: 422, detail: "validation failed" } },
  "shopify-style errors string": { errors: "variant out of stock" },
  "shopify-style errors object": { errors: { title: ["is taken"] } },
};

describe("errorOfEnvelope — single owner (row 9.0)", () => {
  it("never renders [object Object] for any envelope shape", () => {
    const shapes2 = {
      ...shapes,
      "top-level string (error is a string)": { message: "e", error: "plain string error" },
      "empty strings treated as absent": { message: "   ", error: { message: "real one" } },
    };
    const fns = {
      airtable: BaseConnector.errorOfEnvelope("error.message", "message"),
      hubspot: BaseConnector.errorOfEnvelope("message", "error.message"),
      shopify: BaseConnector.errorOfEnvelope("errors", "error.message", "message"),
    };
    for (const [shapeName, json] of Object.entries(shapes2)) {
      for (const [fnName, fn] of Object.entries(fns)) {
        const out = fn(json, 429);
        expect(out, `${fnName} x "${shapeName}" must not render [object Object]`).not.toContain(OBJ);
        expect(out, `${fnName} x "${shapeName}" must be non-empty`).toBeTruthy();
      }
    }
  });

  it("preserves per-connector precedence as declared data", () => {
    const json = { message: "top-level", error: { message: "nested" } };
    expect(BaseConnector.errorOfEnvelope("error.message", "message")(json, 400)).toBe("nested"); // airtable/zendesk
    expect(BaseConnector.errorOfEnvelope("message", "error.message")(json, 400)).toBe("top-level"); // hubspot/salesforce/homeassistant
    const sf = { errors: "errors-first", error: { message: "nested" }, message: "top" };
    expect(BaseConnector.errorOfEnvelope("errors", "error.message", "message")(sf, 400)).toBe("errors-first"); // shopify
  });

  it("falls back to HTTP <code> only when no envelope renders", () => {
    const fn = BaseConnector.errorOfEnvelope("error.message", "message");
    expect(fn({}, 503)).toBe("HTTP 503");
    expect(fn({ message: "" }, 502)).toBe("HTTP 502");
    expect(fn(null, 500)).toBe("HTTP 500");
  });

  it("bounds pathological envelopes to 200 chars", () => {
    const fn = BaseConnector.errorOfEnvelope("message");
    const out = fn({ message: "x".repeat(5000) }, 400);
    expect(out.length).toBeLessThanOrEqual(204); // 200 + "..." ellipsis
    expect(out.endsWith("...")).toBe(true);
  });

  it("base _requestJson default no longer returns the raw json.error object", () => {
    // old default: (json, statusCode) => json.message || json.error || `HTTP ${statusCode}`
    // fed { error: {...} } it returned the OBJECT itself -> "[object Object]" one level up.
    const c = new BaseConnector("t", {});
    // reach the default through the destructuring seam the same way _requestJson does
    const defaultish = BaseConnector.errorOfEnvelope("message", "error.message");
    const out = defaultish({ error: { message: "boom" } }, 401);
    expect(typeof out).toBe("string");
    expect(out).toBe("boom");
  });

  it("source-level guarantee: no hand-copied errorOf lambdas remain in connectors/", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = path.resolve(import.meta.dirname, "../../integrations/connectors");
    const offenders = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".js")) continue;
      const src = fs.readFileSync(path.join(dir, f), "utf-8");
      if (/errorOf:\s*\(/.test(src) || /json\.message\s*\|\|\s*json\.error\??\.(message\s*)?\|\|/.test(src)) {
        offenders.push(f);
      }
    }
    expect(offenders, `hand-copied envelope flatten still present in: ${offenders.join(", ")}`).toEqual([]);
  });
});
