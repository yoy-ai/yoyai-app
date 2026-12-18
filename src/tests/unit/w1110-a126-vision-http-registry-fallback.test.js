/**
 * [W1110 A126] Pin tests — vision-client-http registry wire-id fallback trail.
 *
 * Before this batch the wire-id lookup (`registry-loader.findModel`) could fail
 * two ways with ZERO trace:
 *   (a) `require("../ai/registry-loader")` threw (stripped build, cycle), or
 *   (b) the finder returned an entry with no string `apiName`.
 * Both fell back to the UI model id, so a provider expecting `deepseek-flash`
 * answered HTTP 400 on every perception turn and nothing connected the 400 to
 * the lookup. The fail-open contract is INTENTIONAL and must not change — only
 * the observability was missing. These tests pin:
 *
 *   1. loader throws → payload still sends the client model id (fail-open
 *      unchanged) + counter counts + console.warn fires EXACTLY once.
 *   2. second failure → counter increments again, warn does NOT repeat.
 *   3. finder entry without apiName → same trail, tagged `no_apiName`.
 *   4. happy path (apiName present) → wire id mapped, counter untouched,
 *      no warning — the good path pays no visibility tax.
 *
 * The REAL `_callOpenAIVision` runs in every case; only the two true I/O
 * boundaries are stubbed (require cache entry + `_httpsRequest`).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const vchProto = require2("../../tools/vision-client-http.js");
const REGISTRY = require2.resolve("../../ai/registry-loader.js");

const realCachedRegistry = require2.cache[REGISTRY];
let warnLines;
let realWarn;
let seen; // { url, body } captured at the HTTP boundary

function poisonRegistry(exportsObj) {
  require2.cache[REGISTRY] = {
    id: REGISTRY,
    filename: REGISTRY,
    loaded: true,
    exports: exportsObj,
  };
}

function makeClient() {
  const c = Object.create(vchProto);
  c._model = "deepseek-v4.1-flash";
  c._baseUrl = "https://api.example.test/v1";
  c._apiKey = "test-key";
  c._maxTokens = 16;
  c._tokenParamKey = () => "max_tokens";
  // Lives on the host VisionClient class (this module is the extracted method
  // block) — null means "not repairable", so the retry loop rethrows at once.
  c._repairPayloadFromError = () => null;
  c._httpsRequest = async (url, opts) => {
    seen.push({ url: String(url), body: JSON.parse(opts.body) });
    throw new Error("boom"); // non-repairable -> rethrown by the retry loop
  };
  return c;
}

const counters = () => vchProto.__getLaneBCountersForTest();

beforeEach(() => {
  delete globalThis.__yoyVisionRegistryFbWarned;
  vchProto.__setLaneBCountersForTest({
    nonJson2xxBody: 0,
    unparseableJsonish: 0,
    registryModelFallback: 0,
  });
  seen = [];
  warnLines = [];
  realWarn = console.warn;
  console.warn = (...a) => warnLines.push(a.map(String).join(" "));
});

afterEach(() => {
  console.warn = realWarn;
  if (realCachedRegistry) require2.cache[REGISTRY] = realCachedRegistry;
  else delete require2.cache[REGISTRY];
  delete globalThis.__yoyVisionRegistryFbWarned;
});

describe("A126 registry wire-id fallback leaves a bounded trail", () => {
  it("A126-1 loader throw: fail-open model id + counter + warn-once", async () => {
    poisonRegistry({
      findModel() {
        throw new Error("registry offline");
      },
    });

    await expect(makeClient()._callOpenAIVision("p", "b64")).rejects.toThrow("boom");

    // fail-open contract unchanged: the client id still goes out on the wire
    expect(seen).toHaveLength(1);
    expect(seen[0].body.model).toBe("deepseek-v4.1-flash");
    expect(counters().registryModelFallback).toBe(1);
    expect(warnLines).toHaveLength(1);
    expect(warnLines[0]).toContain("loader_threw");
    expect(warnLines[0]).toContain("registry offline");
  });

  it("A126-2 second failure counts again but does not re-warn", async () => {
    poisonRegistry({
      findModel() {
        throw new Error("registry offline");
      },
    });
    const client = makeClient();

    await expect(client._callOpenAIVision("p", "b64")).rejects.toThrow("boom");
    await expect(client._callOpenAIVision("p", "b64")).rejects.toThrow("boom");

    expect(counters().registryModelFallback).toBe(2);
    expect(warnLines).toHaveLength(1); // once per process, not per call
    expect(seen).toHaveLength(2);
    expect(seen.every((s) => s.body.model === "deepseek-v4.1-flash")).toBe(true);
  });

  it("A126-3 entry without apiName is tagged no_apiName, still fail-open", async () => {
    poisonRegistry({ findModel: () => ({ id: "deepseek-v4.1-flash" }) });

    await expect(makeClient()._callOpenAIVision("p", "b64")).rejects.toThrow("boom");

    expect(seen[0].body.model).toBe("deepseek-v4.1-flash");
    expect(counters().registryModelFallback).toBe(1);
    expect(warnLines).toHaveLength(1);
    expect(warnLines[0]).toContain("no_apiName");
  });

  it("A126-4 happy path maps the wire id and pays no visibility tax", async () => {
    poisonRegistry({ findModel: () => ({ apiName: "deepseek-flash" }) });

    await expect(makeClient()._callOpenAIVision("p", "b64")).rejects.toThrow("boom");

    expect(seen[0].body.model).toBe("deepseek-flash");
    expect(counters().registryModelFallback).toBe(0);
    expect(warnLines).toHaveLength(0);
  });
});
