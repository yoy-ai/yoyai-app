/**
 * [2026-12-23 Boss E2E] ai_edit failed on every request:
 *   "The model 'gpt-image-2' does not support the 'input_fidelity' parameter"
 *
 * Root cause (src/tool-handlers/creative-image-operations.js):
 *   - input_fidelity was appended to the multipart body UNCONDITIONALLY, and
 *   - the model-chain breaker only recognised does-not-exist / invalid-model /
 *     model_not_found / decommissioned errors — an unsupported-parameter 400
 *     fell through to `if (!_isModelGone) break;` and killed the WHOLE chain
 *     on the first model, so the gpt-image-1.5 fallback was never tried.
 *
 * Behaviour locks:
 *  1. an "unsupported input_fidelity" 400 retries the SAME model WITHOUT the param
 *  2. the retry success returns done:true
 *  3. a model-gone error still falls through to the next model in the chain
 *  4. an auth/quota error still stops the chain (no model hopping)
 */
const path = require("path");
const ROOT = path.resolve(__dirname, "../../..");
const { ToolExecutor } = require(path.join(ROOT, "src/tool-executor"));

function resp(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

const ENTRY = { key: "test-key", source: "test", provider: "openai" };
const ARGS = { edit_prompt: "swap subject", size: "1024x1024", ext: "png", mimeType: "image/png" };

describe("image edit — input_fidelity self-heal", () => {
  let origFetch;
  beforeAll(() => {
    origFetch = global.fetch;
  });
  afterEach(() => {
    global.fetch = origFetch;
  });

  it("retries the SAME model without input_fidelity when the model rejects the param", async () => {
    const calls = [];
    global.fetch = async (_url, opts) => {
      calls.push({
        model: opts.body.get("model"),
        fidelity: opts.body.get("input_fidelity"),
      });
      if (calls.length === 1) {
        return resp(400, {
          error: {
            message: "The model 'gpt-image-2' does not support the 'input_fidelity' parameter",
          },
        });
      }
      return resp(200, { data: [{ b64_json: "AAAA" }] });
    };

    const ex = new ToolExecutor();
    const out = await ex._editImageOpenAI(ENTRY, Buffer.from("x"), ARGS);

    expect(out.done).toBe(true);
    expect(calls.length).toBe(2);
    expect(calls[0].fidelity).toBe("high");
    expect(calls[1].fidelity).toBe(null);
    expect(calls[1].model).toBe(calls[0].model);
  });

  it("falls through to the next model when the model is gone", async () => {
    const models = [];
    global.fetch = async (_url, opts) => {
      models.push(opts.body.get("model"));
      return resp(404, { error: { message: "The model 'gpt-image-2' does not exist" } });
    };

    const ex = new ToolExecutor();
    const out = await ex._editImageOpenAI(ENTRY, Buffer.from("x"), ARGS);

    expect(out.done).toBe(false);
    expect(models).toEqual(["gpt-image-2", "gpt-image-1.5"]);
  });

  it("stops the chain on an auth/quota error (no model hopping)", async () => {
    const models = [];
    global.fetch = async (_url, opts) => {
      models.push(opts.body.get("model"));
      return resp(401, { error: { message: "Incorrect API key provided" } });
    };

    const ex = new ToolExecutor();
    const out = await ex._editImageOpenAI(ENTRY, Buffer.from("x"), ARGS);

    expect(out.done).toBe(false);
    expect(models).toEqual(["gpt-image-2"]);
  });
});
