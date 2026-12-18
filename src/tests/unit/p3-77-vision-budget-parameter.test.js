/**
 * P3-77 — the vision call must survive a provider that renames `max_tokens`.
 *
 * REAL FAILURE (fleet audit 2026-10-29, Brian 04:20:34Z):
 *   perceive → "Vision analysis failed: HTTP 400: Unsupported parameter:
 *   'max_tokens' is not supported with this model. Use
 *   'max_completion_tokens' instead."
 *
 * The body was hardcoded with `max_tokens`, so the newest wire model could not
 * read a screenshot AT ALL — every perception turn died on a parameter name and
 * the agent had no way to act on the 400.
 *
 * Contract under test:
 *   1. a 400 that names both spellings is repaired and retried once;
 *   2. the repair is remembered per client (no doomed first attempt next time);
 *   3. temperature rejection is repaired too (same class of body-shape 400);
 *   4. everything else is NOT swallowed — it still throws on the first try.
 *
 * Fail-first: on the pre-fix code, case 1 throws and cases 1/2 observe a single
 * request body carrying `max_tokens`.
 */
const { VisionClient } = require("../../tools/vision-client.js");

const BUDGET_400 =
  'HTTP 400: {\n  "error": {\n    "message": "Unsupported parameter: \'max_tokens\' is not supported with this model. Use \'max_completion_tokens\' instead.",\n    "type": "invalid_request_error",\n    "param": "max_tokens"\n  }\n}';
const TEMP_400 =
  'HTTP 400: {"error":{"message":"Unsupported value: \'temperature\' does not support 0.1 with this model.","type":"invalid_request_error"}}';

/** Client whose transport is a scripted list of outcomes (Error = reject). */
function scriptedClient(outcomes) {
  const client = new VisionClient({ apiKey: "sk-test", model: "gpt-5-mini" });
  client.calls = [];
  client._httpsRequest = async (url, opts) => {
    client.calls.push(JSON.parse(opts.body));
    const next = outcomes[client.calls.length - 1];
    if (next instanceof Error) throw next;
    return { choices: [{ message: { content: next } }] };
  };
  return client;
}

describe("P3-77 — vision payload parameter repair", () => {
  it("retries a max_tokens 400 with max_completion_tokens and returns the content", async () => {
    const client = scriptedClient([new Error(BUDGET_400), "a login form"]);
    const out = await client._callOpenAIVision("describe", "AAAA", "image/png");

    expect(out).toBe("a login form");
    expect(client.calls).toHaveLength(2);
    expect(client.calls[0].max_tokens).toBe(client._maxTokens);
    expect(client.calls[1].max_completion_tokens).toBe(client._maxTokens);
    expect(client.calls[1].max_tokens).toBeUndefined();
    // the image must survive the repair untouched
    expect(client.calls[1].messages[0].content[1].image_url.url).toBe("data:image/png;base64,AAAA");
  });

  it("remembers the learned spelling — the next call does not pay the 400 again", async () => {
    const client = scriptedClient([new Error(BUDGET_400), "first", "second"]);
    await client._callOpenAIVision("one", "AAAA");
    await client._callOpenAIVision("two", "BBBB");

    expect(client.calls).toHaveLength(3);
    expect(client.calls[2].max_completion_tokens).toBe(client._maxTokens);
    expect(client.calls[2].max_tokens).toBeUndefined();
  });

  it("drops temperature when the model only accepts the default", async () => {
    const client = scriptedClient([new Error(TEMP_400), "ok"]);
    const out = await client._callOpenAIVision("describe", "AAAA");

    expect(out).toBe("ok");
    expect(client.calls).toHaveLength(2);
    expect(client.calls[0].temperature).toBe(0.1);
    expect(client.calls[1].temperature).toBeUndefined();
    expect(client.calls[1].max_tokens).toBe(client._maxTokens);
  });

  it("still throws on an unrelated provider error — no silent retry, no swallow", async () => {
    const client = scriptedClient([new Error('HTTP 500: {"error":{"message":"boom"}}')]);
    await expect(client._callOpenAIVision("describe", "AAAA")).rejects.toThrow(/HTTP 500/);
    expect(client.calls).toHaveLength(1);
  });

  it("gives up after the retry budget instead of looping when both spellings fail", async () => {
    const flip400 =
      'HTTP 400: {"error":{"message":"Unsupported parameter: \'max_completion_tokens\' is not supported with this model. Use \'max_tokens\' instead."}}';
    const client = scriptedClient([new Error(BUDGET_400), new Error(flip400), new Error(flip400)]);
    await expect(client._callOpenAIVision("describe", "AAAA")).rejects.toThrow(/HTTP 400/);
    expect(client.calls.length).toBeLessThanOrEqual(3);
  });
});
