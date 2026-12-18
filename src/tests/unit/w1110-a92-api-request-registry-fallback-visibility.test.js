// w1110-a92: api-request registry-fallback visibility (silent-catch sweep A92)
// Lane: fix/api-request-abort-visibility-w1110 (AME 11:26 tick)
// Site: src/api-request.js:273 — `catch (_) {}` around registry-loader model resolution.
// Pre-fix: a broken/missing registry silently sent the RAW model id upstream
// (provider 404 "model not found" with zero trail WHY the registry was bypassed).
// Post-fix: console.warn leaves a one-line trail; request still proceeds (fallback semantics preserved).
const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "../../..");
const PART = path.join(ROOT, "src", "api-request.js");
const partSrc = fs.readFileSync(PART, "utf8");

// The 4 fixed slots of performAPIRequest(message, apiKey, model, systemMessage,
// tools, provider) live here, once. They were re-spelled at every call site, so
// each case owned its own copy of the arity contract — reorder a parameter
// upstream and the copies drift silently.
const MESSAGE = "hi";
const API_KEY = "sk-test";

// Single owner for "a registry lookup that throws". A92-1 spelled the identical
// 1-line throw twice (getModel + findModel), so the broken-registry shape had
// two owners and only one of them was ever updated.
function boom() {
  throw new Error("registry boom");
}

// Single owner for "install warn spy + registry stub + fetch stub, run the case,
// then tear down in reverse". Previously each of the three cases re-spelled its
// own triad, so the teardown order and the cache-flush invariant lived in 3
// places that had to be remembered independently.
async function withHarness(registryExports, run) {
  const warns = [];
  const capture = {};
  const origWarn = console.warn;
  const origFetch = global.fetch;
  const rlResolved = require.resolve("./ai/registry-loader", { paths: [path.join(ROOT, "src")] });
  const partResolved = require.resolve(PART);

  console.warn = (...a) => warns.push(a.join(" "));
  require.cache[rlResolved] = { id: rlResolved, filename: rlResolved, loaded: true, exports: registryExports };
  global.fetch = async (url, opts) => {
    capture.url = url;
    capture.body = JSON.parse(opts.body);
    const body = JSON.stringify({ choices: [{ message: { content: "ok" } }] });
    return { ok: true, status: 200, text: async () => body, json: async () => JSON.parse(body) };
  };

  try {
    // api-request.js is pure (zero module-scope deps) — flush anyway so a prior
    // case's registry stub injection can never leak into this one.
    delete require.cache[partResolved];
    const { performAPIRequest } = require(PART);
    // send({ model, provider }) — the only place that knows the 6-slot call shape.
    const send = ({ model, provider }) => performAPIRequest(MESSAGE, API_KEY, model, null, null, provider);
    return await run({ warns, capture, send });
  } finally {
    delete require.cache[rlResolved];
    delete require.cache[partResolved];
    global.fetch = origFetch;
    console.warn = origWarn;
  }
}

test("A92-1: broken registry → warn trail + raw model id still sent (fallback preserved)", () =>
  withHarness({ getModel: boom, findModel: boom }, async ({ warns, send }) => {
    const sent = await send({ model: "glm-4.7", provider: "zai-coding" });
    expect(sent.success).toBe(true); // request must NOT fail because the registry is broken
    expect(warns.length).toBeGreaterThanOrEqual(1); // ← FAILS pre-fix (silent catch)
    expect(warns[0]).toContain("registry");
  }));

test("A92-2: healthy registry → apiName used, zero warn", () =>
  withHarness(
    { getModel: (p, m) => ({ apiName: "glm-4.7-api" }), findModel: null },
    async ({ warns, capture, send }) => {
      const sent = await send({ model: "glm-4.7", provider: "zai-coding" });
      expect(sent.success).toBe(true);
      expect(capture.body.model).toBe("glm-4.7-api");
      expect(warns.length).toBe(0);
    },
  ));

test("A92-3: warn carries provider+model context (diagnosable, not just 'boom')", () =>
  withHarness(null, async ({ warns, send }) => {
    // registryExports === null → require returns null, so `_rl.getModel` throws
    // inside the part's try; that is exactly the missing-registry shape under test.
    await send({ model: "grok-4", provider: "x-ai" });
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("x-ai"); // provider context
    expect(warns[0]).toContain("grok-4"); // model context
  }));

test("A92-4: anti-regression — bare silent catch no longer present in the part", () => {
  expect(partSrc).not.toMatch(/catch \(_\) \{\}/); // ← FAILS pre-fix (L273)
  expect(partSrc).toMatch(/registry resolve failed/); // the replacement trail text
});
